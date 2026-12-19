import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import {spawnSync} from 'node:child_process';
import {handleEmail,sendGmail} from './gateway.js';

class Storage{
  data=new Map();tail=Promise.resolve();
  async get(key){return structuredClone(this.data.get(key));}
  async put(key,value){this.data.set(key,structuredClone(value));}
  async transaction(action){
    const previous=this.tail;let release;this.tail=new Promise(resolve=>release=resolve);await previous;
    const snapshot=structuredClone(this.data);
    try{return await action(this);}catch(error){this.data=snapshot;throw error;}finally{release();}
  }
}
const environment=()=>({APP_ORIGIN:'https://carillon-web.github.io',GATEWAY_KEY:'test-key-'.repeat(8),
  SMTP_PASSWORD:'test-placeholder-never-used',SMTP_HOST:'smtp.gmail.com',SMTP_PORT:'465',
  SMTP_USER:'sender@example.com',SENDER_NAME:'Westminster Chimes',ALLOWED_RECIPIENTS:'recipient@example.org;other@example.org'});
const payload=(overrides={})=>({id:crypto.randomUUID(),kind:'report',createdAt:Date.now(),to:['recipient@example.org'],subject:'Westminster Chimes and Carillon Bells report',text:'The full report belongs in the email body.',...overrides});
function request(value,env,overrides={}){
  return new Request('https://gateway.example/send',{method:'POST',headers:{Origin:env.APP_ORIGIN,
    Authorization:'Bearer '+env.GATEWAY_KEY,'Content-Type':'application/json',...overrides.headers},body:JSON.stringify(value),...overrides});
}
async function check(value,{env=environment(),storage=new Storage(),send=async()=>{},...options}={}){
  const response=await handleEmail(request(value,env,options),env,storage,send);
  return {response,body:await response.json(),storage};
}

test('sends plain report text and acknowledges only after the SMTP operation resolves',async()=>{
  const value=payload();let calls=0;
  const {response,body}=await check(value,{send:async actual=>{calls++;assert.deepEqual(actual,value);assert.ok(!('attachments' in actual));}});
  assert.equal(calls,1);assert.equal(response.status,200);assert.deepEqual(body,{id:value.id,status:'sent'});
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),'https://carillon-web.github.io');
});
test('lost responses and repeated requests do not send the same message again',async()=>{
  const storage=new Storage(),env=environment(),value=payload();let calls=0;
  const send=async()=>{calls++;};
  await check(value,{storage,env,send});const again=await check(value,{storage,env,send});
  assert.equal(calls,1);assert.equal(again.response.status,200);assert.equal(again.body.status,'sent');
});
test('a concurrently repeated request receives retry without a second SMTP attempt',async()=>{
  const storage=new Storage(),env=environment(),value=payload();let calls=0,release,started;
  const hasStarted=new Promise(resolve=>started=resolve),gate=new Promise(resolve=>release=resolve);
  const send=async()=>{calls++;started();await gate;};
  const first=check(value,{storage,env,send});await hasStarted;
  const second=await check(value,{storage,env,send});assert.equal(second.response.status,425);assert.equal(calls,1);
  release();assert.equal((await first).body.status,'sent');
});
test('reuse of an ID for different text is rejected',async()=>{
  const storage=new Storage(),env=environment(),value=payload();let calls=0;const send=async()=>{calls++;};
  await check(value,{storage,env,send});const result=await check({...value,text:'changed'},{storage,env,send});
  assert.equal(result.response.status,409);assert.equal(result.body.status,'failed');assert.equal(calls,1);
});
test('ambiguous SMTP outcomes are persisted and never automatically retried',async()=>{
  const storage=new Storage(),env=environment(),value=payload();let calls=0;
  const send=async()=>{calls++;throw Error('Lost server acknowledgment, includes no safe outcome');};
  assert.equal((await check(value,{storage,env,send})).body.status,'unknown');
  const again=await check(value,{storage,env,send});assert.equal(again.response.status,409);assert.equal(again.body.status,'unknown');assert.equal(calls,1);
});
test('a known connection failure is safe to retry under the same ID',async()=>{
  const storage=new Storage(),env=environment(),value=payload();let calls=0;
  const send=async()=>{calls++;if(calls===1){const failure=Error('Authentication unavailable');failure.deliveryStatus='retry';throw failure;}};
  assert.equal((await check(value,{storage,env,send})).response.status,503);
  assert.equal((await check(value,{storage,env,send})).body.status,'sent');assert.equal(calls,2);
});
test('a persisted interrupted send becomes uncertain, never a fresh attempt',async()=>{
  const storage=new Storage(),env=environment(),value=payload();let calls=0;
  await check(value,{storage,env,send:async()=>{calls++;}});
  const record=await storage.get('message:'+value.id);record.status='sending';record.startedAt=Date.now()-121000;await storage.put('message:'+value.id,record);
  assert.equal((await check(value,{storage,env,send:async()=>{calls++;}})).body.status,'unknown');assert.equal(calls,1);
});
test('authentication and website origin are required before any SMTP attempt',async()=>{
  const env=environment();let calls=0;const send=async()=>{calls++;};
  const missing=await handleEmail(new Request('https://gateway.example/send',{method:'POST'}),env,new Storage(),send);
  assert.equal(missing.status,401);
  const wrong=await check(payload(),{env,send,headers:{Origin:'https://other.example',Authorization:'Bearer '+env.GATEWAY_KEY,'Content-Type':'application/json'}});
  assert.equal(wrong.response.status,403);assert.equal(wrong.response.headers.get('Access-Control-Allow-Origin'),null);assert.equal(calls,0);
});
test('the health check is authenticated, does not send, and rejects missing configuration',async()=>{
  const env=environment();let calls=0;
  const health=()=>new Request('https://gateway.example/health',{headers:{Authorization:'Bearer '+env.GATEWAY_KEY}});
  const result=await handleEmail(health(),env,new Storage(),async()=>{calls++;});assert.equal(result.status,200);assert.deepEqual(await result.json(),{status:'ready'});
  delete env.SMTP_PASSWORD;assert.equal((await handleEmail(health(),env,new Storage())).status,503);assert.equal(calls,0);
});
test('grouped app-password configuration is accepted while whitespace-only passwords are rejected',async()=>{
  const env=environment();env.SMTP_PASSWORD='abcd efgh ijkl mnop';
  const health=()=>new Request('https://gateway.example/health',{headers:{Authorization:'Bearer '+env.GATEWAY_KEY}});
  assert.equal((await handleEmail(health(),env,new Storage())).status,200);
  env.SMTP_PASSWORD=' \t\r\n ';
  assert.equal((await handleEmail(health(),env,new Storage())).status,503);
});
test('CORS preflight allows only documented origins, headers and methods',async()=>{
  const env=environment();
  const preflight=method=>new Request('https://gateway.example/send',{method:'OPTIONS',headers:{Origin:env.APP_ORIGIN,'Access-Control-Request-Method':method,'Access-Control-Request-Headers':'authorization, content-type'}});
  const good=await handleEmail(preflight('POST'),env,new Storage());assert.equal(good.status,204);assert.equal(good.headers.get('Access-Control-Allow-Headers'),'Authorization, Content-Type');
  assert.equal((await handleEmail(preflight('DELETE'),env,new Storage())).status,403);
});
test('unapproved recipients, injected headers, arbitrary SMTP settings, and attachments are rejected',async()=>{
  let calls=0;const send=async()=>{calls++;};
  for(const value of [payload({to:['stranger@example.org']}),payload({to:['recipient@example.org\r\nBcc: stranger@example.org']}),
    payload({subject:'Report\r\nBcc: stranger@example.org'}),payload({attachments:[]}),payload({smtp_host:'attacker.example'}),payload({kind:'unknown'})]){
    assert.equal((await check(value,{send})).response.status,400);
  }
  assert.equal(calls,0);
});
test('recipient allowlisting is case-insensitive and duplicate addresses are collapsed',async()=>{
  const value=payload({to:['RECIPIENT@example.org','recipient@example.org']});let actual;
  const result=await check(value,{send:async message=>actual=message});assert.equal(result.response.status,200);assert.deepEqual(actual.to,['recipient@example.org']);
});

test('authenticated operator-managed delivery accepts edited recipients without a server allowlist',async()=>{
  const env={...environment(),RECIPIENT_POLICY:'operator-managed'};delete env.ALLOWED_RECIPIENTS;
  const value=payload({to:['new.person@example.net','NEW.PERSON@example.net','second@example.com']});
  const storage=new Storage();let calls=0,actual;
  const send=async message=>{calls++;actual=message;};
  const first=await check(value,{env,storage,send});
  assert.equal(first.response.status,200);assert.deepEqual(actual.to,['new.person@example.net','second@example.com']);
  assert.equal((await check(value,{env,storage,send})).body.status,'sent');assert.equal(calls,1);
});

test('operator-managed recipients do not bypass access keys, origin checks or recipient validation',async()=>{
  const env={...environment(),RECIPIENT_POLICY:'operator-managed'};delete env.ALLOWED_RECIPIENTS;
  let calls=0;const send=async()=>{calls++;};
  const wrongKey=await check(payload({to:['new@example.net']}),{env,send,headers:{Origin:env.APP_ORIGIN,Authorization:'Bearer incorrect-key','Content-Type':'application/json'}});
  assert.equal(wrongKey.response.status,401);
  const wrongOrigin=await check(payload({to:['new@example.net']}),{env,send,headers:{Origin:'https://other.example',Authorization:'Bearer '+env.GATEWAY_KEY,'Content-Type':'application/json'}});
  assert.equal(wrongOrigin.response.status,403);
  for(const value of [payload({to:['not-an-address']}),payload({to:['new@example.net\r\nBcc:other@example.net']}),
    payload({to:Array(21).fill('new@example.net')}),payload({subject:'Report\r\nBcc:other@example.net'}),payload({attachments:[]})])
    assert.equal((await check(value,{env,send})).response.status,400);
  assert.equal(calls,0);
});

test('operator-managed delivery preserves the UTC-day attempt cap',async()=>{
  const env={...environment(),RECIPIENT_POLICY:'operator-managed'};delete env.ALLOWED_RECIPIENTS;
  const storage=new Storage();let calls=0;
  await storage.put('rate:day:'+new Date().toISOString().slice(0,10),100);
  const result=await check(payload({to:['new@example.net']}),{env,storage,send:async()=>{calls++;}});
  assert.equal(result.response.status,429);assert.equal(result.body.status,'retry');assert.equal(calls,0);
});

test('legacy allowlist mode remains explicit and unknown policies fail closed',async()=>{
  const value=payload({to:['new@example.net']});let calls=0;const send=async()=>{calls++;};
  assert.equal((await check(value,{env:{...environment(),RECIPIENT_POLICY:'allowlist'},send})).response.status,400);
  assert.equal((await check(value,{env:{...environment(),RECIPIENT_POLICY:'unrecognized'},send})).response.status,503);
  assert.equal(calls,0);
});
test('malformed JSON, oversized requests and oversized UTF-8 report bodies are rejected',async()=>{
  const env=environment(),headers={Authorization:'Bearer '+env.GATEWAY_KEY,'Content-Type':'application/json'};
  const invalid=await handleEmail(new Request('https://gateway.example/send',{method:'POST',headers,body:'{'}),env,new Storage());assert.equal(invalid.status,400);
  const large=await handleEmail(new Request('https://gateway.example/send',{method:'POST',headers,body:'x'.repeat(3*1024*1024+1)}),env,new Storage());assert.equal(large.status,413);
  assert.equal((await check(payload({text:'é'.repeat(1024*1024+1)}))).response.status,400);
});
test('old and future-dated messages and recipient lists over twenty are rejected',async()=>{
  for(const value of [payload({createdAt:Date.now()-8*86400000}),payload({createdAt:Date.now()+600000}),payload({to:Array(21).fill('recipient@example.org')})])
    assert.equal((await check(value)).response.status,400);
});
test('the per-minute sending cap rejects new messages and preserves safe retry status',async()=>{
  const storage=new Storage(),env=environment();let calls=0;
  // Seed the current bucket so the test never depends on crossing a clock minute.
  await storage.put('rate:minute:'+Math.floor(Date.now()/60000),10);
  const result=await check(payload(),{storage,env,send:async()=>{calls++;}});
  assert.equal(result.response.status,429);assert.equal(result.body.status,'retry');assert.equal(calls,0);
});

test('SMTP composition sends a formatted daily report with the exact plain-text fallback and no attachment MIME parts',async()=>{
  // Exercise the pinned package's real MIME generator; replace only its socket API.
  const require=createRequire(import.meta.url),entry=require.resolve('@workermailer/smtp'),directory=dirname(entry);
  const core=join(directory,readdirSync(directory).find(name=>/^mailer-.+\.js$/.test(name)));
  const coreExports={},packageExports={};
  runInNewContext(readFileSync(core,'utf8'),{exports:coreExports,require:specifier=>{
    assert.equal(specifier,'cloudflare:sockets');return {connect(){throw Error('A MIME test must never connect to SMTP.');}};
  },TextEncoder,TextDecoder,crypto,btoa,atob,setTimeout,clearTimeout,console});
  runInNewContext(readFileSync(entry,'utf8'),{exports:packageExports,require:specifier=>{
    assert.match(specifier,/^\.\/mailer-.+\.js$/);return coreExports;
  }});
  const env=environment();env.SMTP_PASSWORD='abcd efgh ijkl mnop';
  const value=payload({text:['CARILLON BELLS — DAILY REPORT','O\'Brien & Example Church','12/8/2026, 8:45:00 AM','',"── Today's schedule ──",
    '07:00:00 | Café & bells <img src=x onerror="send()"> | Daily | ×2','',
    '── Administration — last 10 entries ──','12/8/2026 · Admin: O\'Brien changed "time".','',
    '── Activity log — last 20 entries ──','12/8/2026 · Started Café & bells','.Literal &amp; remains literal.'].join('\n')});
  let options,connection,wire,closed=false;
  await sendGmail(value,env,{LogLevel:{NONE:4},WorkerMailer:{connect:async settings=>{
    connection=settings;return {send:async message=>{options=message;wire=new packageExports.Email(message).getEmailData();},
      close:async()=>{closed=true;throw Error('A failed QUIT after acceptance must not cause another send.');}};
  }}});
  assert.equal(options.text,value.text);assert.ok(!('attachments' in options));assert.equal(closed,true);
  assert.equal(connection.secure,true);assert.equal(connection.startTls,false);assert.equal(connection.port,465);
  assert.equal(connection.credentials.password,'abcdefghijklmnop');assert.equal(connection.logLevel,4);
  assert.match(options.html,/font-family:Arial,Helvetica,sans-serif/);assert.match(options.html,/font-size:18px/);
  assert.doesNotMatch(options.html,/font-weight:bold/);
  for(const tag of options.html.match(/<(?:h1|h2|th|td|li)\b[^>]*>/g)||[])assert.match(tag,/font-weight:normal/);
  assert.match(options.html,/line-height:1\.5/);assert.match(options.html,/&lt;img src=x onerror=&quot;send\(\)&quot;&gt;/);
  assert.match(options.html,/<h1[^>]*>Westminster Chimes and Carillon Bells — Daily Report<\/h1>/);
  assert.match(options.html,/<table\b/);assert.equal((options.html.match(/<th scope="col"/g)||[]).length,4);
  for(const label of ['Time','Song','Playlist','Repeats'])assert.match(options.html,new RegExp('<th[^>]*>'+label+'<\\/th>'));
  assert.match(options.html,/<td[^>]*>07:00:00<\/td>/);assert.match(options.html,/<td[^>]*>×2<\/td>/);
  assert.equal((options.html.match(/<ol\b/g)||[]).length,1);assert.equal((options.html.match(/<ul\b/g)||[]).length,1);
  const activity=options.html.split('>Activity Log — Last 20 Entries</h2>')[1];
  assert.match(activity,/^<ul style="[^"]*list-style:none;padding:0;/);assert.doesNotMatch(activity,/<ol\b/);
  assert.equal((options.html.match(/<li\b/g)||[]).length,3);
  assert.match(options.html,/O&#39;Brien/);assert.match(options.html,/Literal &amp;amp; remains literal/);
  assert.doesNotMatch(options.html,/<img\b|<script\b/i);
  const parsed=spawnSync('C:\\Users\\marti\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe',['-c',
    "import sys,json,re\nfrom email.parser import BytesParser\nfrom email import policy\nraw=sys.stdin.buffer.read().removesuffix(b'\\r\\n.\\r\\n')\nraw=re.sub(br'(?m)^\\.\\.',b'.',raw)\nmessage=BytesParser(policy=policy.default).parsebytes(raw)\nparts=list(message.walk())\nprint(json.dumps({'plain':message.get_body(preferencelist=('plain',)).get_content(),'html':message.get_body(preferencelist=('html',)).get_content(),'leaf_types':[part.get_content_type() for part in parts if not part.is_multipart()],'filenames':[part.get_filename() for part in parts],'dispositions':[part.get_content_disposition() for part in parts],'attachments':len(list(message.iter_attachments())),'defects':[type(defect).__name__ for part in parts for defect in part.defects]}))"
  ],{input:wire,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'utf-8'}});
  assert.equal(parsed.status,0,parsed.stderr);
  const decoded=JSON.parse(parsed.stdout);
  assert.deepEqual(decoded.leaf_types,['text/plain','text/html']);assert.deepEqual(decoded.defects,[]);
  assert.equal(decoded.attachments,0);assert.ok(decoded.filenames.every(value=>value===null));
  assert.ok(decoded.dispositions.every(value=>value!=='attachment'));
  assert.equal(decoded.plain.replace(/\r\n/g,'\n').trimEnd(),value.text.trimEnd());
  assert.equal(decoded.html.replace(/\r\n/g,'\n').trimEnd(),options.html.trimEnd());
});

test('client-supplied HTML remains rejected even when the gateway emits its own HTML alternative',async()=>{
  const result=await check(payload({html:'<img src=x onerror="attack()">'}));
  assert.equal(result.response.status,400);assert.equal(result.body.status,'failed');
});

test('test and alert bodies use escaped paragraphs without assuming daily-report structure',async()=>{
  const value=payload({kind:'alert',subject:'Alert <unsafe> & details',text:'First line <script>attack()</script>\nNext line\n\nSecond paragraph & details'});
  let options;
  await sendGmail(value,environment(),{LogLevel:{NONE:4},WorkerMailer:{connect:async()=>({send:async message=>{options=message;},close:async()=>{}})}});
  assert.equal(options.text,value.text);assert.match(options.html,/Alert &lt;unsafe&gt; &amp; details/);
  assert.match(options.html,/First line &lt;script&gt;attack\(\)&lt;\/script&gt;<br>Next line/);
  assert.equal((options.html.match(/<p\b/g)||[]).length,2);assert.doesNotMatch(options.html,/<table\b|<script\b/);
  assert.doesNotMatch(options.html,/<br>\s*[\r\n]/);
});

test('ambiguous schedule separators preserve the whole row, while log pipes remain whole entries',async()=>{
  const row='09:00:00 | Bell | Song | Playlist | ×1';
  const text=['CARILLON BELLS — DAILY REPORT','Church <unsafe>','12/8/2026','',"── Today's schedule ──",row,'',
    '── Administration — last 10 entries ──','Admin changed A | B; wrote ── Activity log — last 20 entries ── in a note.','',
    '── Activity log — last 20 entries ──','Started Bell | Song <unsafe>'].join('\n');
  let options;await sendGmail(payload({text}),environment(),{LogLevel:{NONE:4},WorkerMailer:{connect:async()=>({send:async value=>{options=value;},close:async()=>{}})}});
  assert.match(options.html,/<td colspan="4"[^>]*>09:00:00 \| Bell \| Song \| Playlist \| ×1<\/td>/);
  assert.equal((options.html.match(/<li\b/g)||[]).length,2);
  assert.match(options.html,/Started Bell \| Song &lt;unsafe&gt;<\/li>/);
  assert.match(options.html,/<h1[^>]*>Westminster Chimes and Carillon Bells — Daily Report<\/h1>/);
});

test('incomplete or duplicated report markers safely fall back without losing text',async()=>{
  const title='CARILLON BELLS — DAILY REPORT';
  for(const text of [title+'\nChurch\nDate\n\n── Today\'s schedule ──\nNo scheduled songs today.',
    [title,'Church','Date','',"── Today's schedule ──",'No scheduled songs today.','',
      '── Administration — last 10 entries ──','No administration entries recorded yet.','',
      '── Activity log — last 20 entries ──','── Administration — last 10 entries ──'].join('\n')]){
    let options;await sendGmail(payload({text}),environment(),{LogLevel:{NONE:4},WorkerMailer:{connect:async()=>({send:async value=>{options=value;},close:async()=>{}})}});
    assert.equal(options.text,text);assert.doesNotMatch(options.html,/<table\b/);
    assert.match(options.html,/No scheduled songs today\./);
  }
});

const ownerEnvironment=()=>({...environment(),SENDER_OWNER_KEY:'owner-private-key-'.repeat(4),SENDER_STORAGE_KEY:'server-only-storage-key-'.repeat(4)});
async function ownerSettings(env,storage,value,options={}){
  const response=await handleEmail(new Request('https://gateway.example/sender-config',{
    method:value===undefined?'GET':'PATCH',headers:{Origin:env.APP_ORIGIN,Authorization:'Bearer '+env.SENDER_OWNER_KEY,
      ...(value===undefined?{}:{'Content-Type':'application/json'}),...options.headers},
    ...(value===undefined?{}:{body:JSON.stringify(value)}),...options}),env,storage,async()=>{throw Error('Sender settings must never send email.');});
  return {response,body:await response.json()};
}

test('a new installation stays idle and can set its first sender using only the three gateway secrets',async()=>{
  const {vars}=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8'));
  assert.equal(vars.SMTP_PROVIDER,'gmail');
  assert.equal(vars.SMTP_HOST,'smtp.gmail.com');
  assert.equal(vars.SMTP_PORT,'465');
  for(const key of ['GATEWAY_KEY','SENDER_OWNER_KEY','SENDER_STORAGE_KEY','SMTP_USER','SMTP_PASSWORD'])assert.equal(vars[key],undefined);
  const keys=ownerEnvironment();
  const env={...vars,GATEWAY_KEY:keys.GATEWAY_KEY,SENDER_OWNER_KEY:keys.SENDER_OWNER_KEY,SENDER_STORAGE_KEY:keys.SENDER_STORAGE_KEY};
  const storage=new Storage(),message=payload();
  let deliveries=0;
  const send=async(_message,settings)=>{
    deliveries++;
    assert.equal(settings.SMTP_USER,'sender@example.com');
    assert.equal(settings.SMTP_PASSWORD,'abcdefghijklmnop');
  };

  const denied=await check(message,{env:vars,storage,send});
  assert.equal(denied.response.status,503);
  assert.equal((await check(message,{env,storage,send})).response.status,503);
  assert.equal(deliveries,0);

  const original=await ownerSettings(env,storage);
  assert.equal(original.response.status,200);
  assert.equal(original.body.configured,false);
  assert.equal(original.body.passwordSaved,false);

  const updated=await ownerSettings(env,storage,{revision:0,provider:'gmail',host:'smtp.gmail.com',port:465,
    username:'sender@example.com',fromAddress:'sender@example.com',displayName:'Example music office',
    authType:'plain',password:'abcd efgh ijkl mnop'});
  assert.equal(updated.response.status,200);
  assert.equal((await ownerSettings(env,storage)).body.configured,true);
  assert.doesNotMatch(JSON.stringify(await storage.get('sender:configuration')),/abcdefghijklmnop|sender@example.com/);

  for(let attempt=0;attempt<2;attempt++){
    assert.equal((await check(message,{env,storage,send})).response.status,200);
  }
  assert.equal(deliveries,1);
});

test('browser deployment prompts for three values and sends without owner or storage credentials',async()=>{
  const {vars}=JSON.parse(readFileSync(new URL('./wrangler.jsonc',import.meta.url),'utf8'));
  const example=readFileSync(new URL('./.dev.vars.example',import.meta.url),'utf8');
  assert.deepEqual(example.trim().split(/\r?\n/),['SMTP_USER=','SMTP_PASSWORD=','GATEWAY_KEY=']);
  const env={...vars,SMTP_USER:'sender@example.com',SMTP_PASSWORD:'abcdefghijklmnop',GATEWAY_KEY:environment().GATEWAY_KEY};
  const storage=new Storage();
  const headers={Origin:vars.APP_ORIGIN,Authorization:'Bearer '+env.GATEWAY_KEY};
  const health=await handleEmail(new Request('https://gateway.example/health',{headers}),env,storage);
  assert.equal(health.status,200);
  assert.deepEqual(await health.json(),{status:'ready'});
  let deliveries=0;
  const result=await check(payload(),{env,storage,send:async(_message,settings)=>{
    assert.equal(settings.SMTP_USER,'sender@example.com');
    assert.equal(settings.SMTP_PASSWORD,'abcdefghijklmnop');
    deliveries++;
  }});
  assert.equal(result.response.status,200);
  assert.equal(deliveries,1);
  assert.equal(await storage.get('sender:configuration'),undefined);
});

test('owner settings are disabled without new secrets while existing delivery remains unchanged',async()=>{
  const env=environment(),storage=new Storage();let calls=0;
  assert.equal((await ownerSettings(env,storage)).response.status,503);
  assert.equal((await check(payload(),{env,storage,send:async()=>{calls++;}})).response.status,200);
  assert.equal(calls,1);assert.equal(await storage.get('sender:configuration'),undefined);
});

test('reusing a client key for owner or encrypted storage disables management without breaking existing sending',async()=>{
  for(const configure of [env=>env.SENDER_OWNER_KEY=env.GATEWAY_KEY,env=>env.SENDER_STORAGE_KEY=env.GATEWAY_KEY,
    env=>env.SENDER_STORAGE_KEY=env.SENDER_OWNER_KEY]){
    const env=ownerEnvironment(),storage=new Storage();configure(env);let calls=0;
    assert.equal((await ownerSettings(env,storage)).response.status,503);
    assert.equal((await check(payload(),{env,storage,send:async()=>{calls++;}})).response.status,200);
    assert.equal(calls,1);assert.equal(await storage.get('sender:configuration'),undefined);
  }
});

test('only the separate owner key can read or change sender settings',async()=>{
  const env=ownerEnvironment(),storage=new Storage();
  for(const authorization of ['Bearer '+env.GATEWAY_KEY,'Bearer wrong-key',''])
    assert.equal((await ownerSettings(env,storage,undefined,{headers:{Authorization:authorization}})).response.status,401);
  assert.equal((await ownerSettings(env,storage,undefined,{headers:{Origin:'https://other.example'}})).response.status,403);
  assert.equal((await check(payload(),{env,storage,headers:{Authorization:'Bearer '+env.SENDER_OWNER_KEY}})).response.status,401);
  const result=await ownerSettings(env,storage);
  assert.deepEqual(result.body,{revision:0,provider:'gmail',host:'smtp.gmail.com',port:465,username:env.SMTP_USER,fromAddress:env.SMTP_USER,
    authType:'plain',displayName:env.SENDER_NAME,passwordSaved:true,configured:true});
  assert.doesNotMatch(JSON.stringify(result.body),new RegExp(env.SMTP_PASSWORD+'|'+env.SENDER_OWNER_KEY+'|'+env.SENDER_STORAGE_KEY));
});

test('owner PATCH preflight permits only the approved origins and documented headers',async()=>{
  const env=ownerEnvironment(),storage=new Storage();
  const preflight=(method,origin=env.APP_ORIGIN)=>new Request('https://gateway.example/sender-config',{method:'OPTIONS',headers:{Origin:origin,
    'Access-Control-Request-Method':method,'Access-Control-Request-Headers':'authorization,content-type'}});
  const allowed=await handleEmail(preflight('PATCH'),env,storage);assert.equal(allowed.status,204);
  assert.equal(allowed.headers.get('Access-Control-Allow-Methods'),'GET, PATCH, OPTIONS');
  assert.equal((await handleEmail(preflight('POST'),env,storage)).status,403);
  assert.equal((await handleEmail(preflight('PATCH','https://other.example'),env,storage)).status,403);
  assert.equal((await ownerSettings(env,storage,undefined,{method:'DELETE'})).response.status,405);
});

test('the bells website gets CORS headers and still needs the correct key on every endpoint',async()=>{
  const env=ownerEnvironment();
  {
    const origin=env.APP_ORIGIN;
    const storage=new Storage();let calls=0;
    const send=async()=>{calls++;};
    for(const [path,method] of [['health','GET'],['send','POST'],['sender-config','GET'],['sender-config','PATCH']]){
      const url='https://gateway.example/'+path,owner=path==='sender-config';
      const preflight=await handleEmail(new Request(url,{method:'OPTIONS',headers:{Origin:origin,
        'Access-Control-Request-Method':method,'Access-Control-Request-Headers':'authorization, content-type'}}),env,storage,send);
      assert.equal(preflight.status,204);
      assert.ok(preflight.headers.get('Access-Control-Allow-Methods').split(', ').includes(method));
      const headers={Origin:origin,'Content-Type':'application/json'};
      const body=method==='POST'?JSON.stringify(payload()):method==='PATCH'?
        JSON.stringify({revision:0,username:env.SMTP_USER,displayName:'Test sender'}):undefined;
      headers.Authorization='Bearer '+(owner?env.GATEWAY_KEY:env.SENDER_OWNER_KEY);
      const denied=await handleEmail(new Request(url,{method,headers,body}),env,storage,send);
      assert.equal(denied.status,401);
      headers.Authorization='Bearer '+(owner?env.SENDER_OWNER_KEY:env.GATEWAY_KEY);
      const accepted=await handleEmail(new Request(url,{method,headers,body}),env,storage,send);
      assert.equal(accepted.status,200);
      for(const response of [preflight,denied,accepted]){
        assert.equal(response.headers.get('Access-Control-Allow-Origin'),origin);
        assert.equal(response.headers.get('Vary'),'Origin');
      }
    }
    assert.equal(calls,1);
  }
});

test('lookalike origins never receive CORS permission, send mail or access sender settings',async()=>{
  const env=ownerEnvironment(),storage=new Storage();let calls=0;
  for(const origin of ['https://carillon-web.github.io.example.org','https://carillon-web.github.io:8443',
    'http://carillon-web.github.io','https://other.carillon-web.github.io','https://carillon-web.github.io/',
    'https://old-bells.example.org','null','']){
    for(const [path,method] of [['health','GET'],['send','POST'],['sender-config','GET'],['sender-config','PATCH']]){
      const url='https://gateway.example/'+path;
      const preflight=new Request(url,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':method}});
      const direct=new Request(url,{method,headers:{Origin:origin,'Content-Type':'application/json',
        Authorization:'Bearer '+(path==='sender-config'?env.SENDER_OWNER_KEY:env.GATEWAY_KEY)},
        body:method==='POST'?JSON.stringify(payload()):undefined});
      for(const req of [preflight,direct]){
        const result=await handleEmail(req,env,storage,async()=>{calls++;});
        assert.equal(result.status,403);
        assert.equal(result.headers.get('Access-Control-Allow-Origin'),null);
        assert.equal(result.headers.get('Vary'),'Origin');
      }
    }
  }
  assert.equal(calls,0);assert.equal(storage.data.size,0);
});

test('sender overrides are encrypted, public metadata is password-free, and SMTP uses the saved Gmail account',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),original=structuredClone(env),password='abcd efgh ijkl mnop';
  const result=await ownerSettings(env,storage,{revision:0,username:'New.Sender@example.com',displayName:'Westminster Chimes and Carillon Bells',password});
  assert.equal(result.response.status,200);assert.equal(result.body.status,'saved');assert.equal(result.body.revision,1);
  const record=await storage.get('sender:configuration');assert.deepEqual(Object.keys(record).sort(),['ciphertext','iv','revision']);
  assert.equal(record.iv.length,12);assert.doesNotMatch(JSON.stringify(record),/abcdefghijklmnop|abcd efgh|new.sender@example.com/);
  const current=await ownerSettings(env,storage);assert.equal(current.body.username,'new.sender@example.com');assert.equal(current.body.passwordSaved,true);
  assert.ok(!('password'in current.body));assert.ok(!('password'in result.body));
  let used;
  assert.equal((await check(payload(),{env,storage,send:async(_message,settings)=>{used=settings;}})).response.status,200);
  assert.equal(used.SMTP_USER,'new.sender@example.com');assert.equal(used.SMTP_PASSWORD,'abcdefghijklmnop');
  assert.equal(used.SMTP_HOST,'smtp.gmail.com');assert.equal(used.SMTP_PORT,'465');assert.deepEqual(env,original);
});

test('blank replacement passwords retain the same account password but cannot switch accounts',async()=>{
  const env=ownerEnvironment(),storage=new Storage();
  const first=await ownerSettings(env,storage,{revision:0,username:env.SMTP_USER,displayName:'Westminster Chimes and Carillon Bells',password:'  '});
  assert.equal(first.response.status,200);
  assert.equal((await ownerSettings(env,storage,{revision:1,username:'changed@example.com',displayName:'Changed'})).response.status,400);
  assert.equal((await ownerSettings(env,storage)).body.revision,1);
  let password;await check(payload(),{env,storage,send:async(_message,settings)=>password=settings.SMTP_PASSWORD});
  assert.equal(password,env.SMTP_PASSWORD);
});

test('invalid fields, injection, arbitrary SMTP servers and oversized settings cannot change the sender',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),valid={revision:0,username:env.SMTP_USER,displayName:'Westminster Chimes and Carillon Bells'};
  for(const value of [null,[],{...valid,revision:-1},{...valid,revision:'0'},{...valid,username:'bad'},
    {...valid,username:'sender@example.com\r\nBcc:other@example.com'},{...valid,displayName:'Name\r\nBcc:other@example.com'},
    {...valid,displayName:'x'.repeat(101)},{...valid,password:10},{...valid,password:'\u0000'},
    {...valid,host:'attacker.example'},{...valid,port:587},{...valid,passwordSaved:true}])
    assert.equal((await ownerSettings(env,storage,value)).response.status,400);
  assert.equal((await ownerSettings(env,storage,{...valid,password:'x'.repeat(9000)})).response.status,413);
  assert.equal(await storage.get('sender:configuration'),undefined);
});

test('concurrent owner saves use revision comparison and never overwrite another saved revision',async()=>{
  const env=ownerEnvironment(),storage=new Storage();
  const values=['First','Second'].map(displayName=>({revision:0,username:env.SMTP_USER,displayName}));
  const results=await Promise.all(values.map(value=>ownerSettings(env,storage,value)));
  assert.deepEqual(results.map(result=>result.response.status).sort(),[200,409]);
  assert.equal(results.find(result=>result.response.status===409).body.status,'conflict');
  const current=await ownerSettings(env,storage);assert.equal(current.body.revision,1);
  assert.equal(current.body.displayName,results.find(result=>result.response.status===200).body.displayName);
});

test('failed sender storage commits retain the previous configuration',async()=>{
  class FailedStorage extends Storage{rejectSender=false;async put(key,value){if(this.rejectSender&&key==='sender:configuration')throw Error('Quota');return super.put(key,value);}}
  const env=ownerEnvironment(),storage=new FailedStorage();
  assert.equal((await ownerSettings(env,storage,{revision:0,username:env.SMTP_USER,displayName:'Previous'})).response.status,200);
  const before=await storage.get('sender:configuration');storage.rejectSender=true;
  assert.equal((await ownerSettings(env,storage,{revision:1,username:env.SMTP_USER,displayName:'Rejected'})).response.status,503);
  assert.deepEqual(await storage.get('sender:configuration'),before);
  assert.equal((await ownerSettings(env,storage)).body.displayName,'Previous');
});

test('corrupt saved configuration fails closed rather than silently returning to the original sender',async()=>{
  const env=ownerEnvironment(),storage=new Storage();let calls=0;
  await ownerSettings(env,storage,{revision:0,username:env.SMTP_USER,displayName:'Saved'});
  const record=await storage.get('sender:configuration');record.ciphertext[0]^=1;await storage.put('sender:configuration',record);
  assert.equal((await ownerSettings(env,storage)).response.status,503);
  assert.equal((await check(payload(),{env,storage,send:async()=>{calls++;}})).response.status,503);assert.equal(calls,0);
});

test('credential replacement for the same sender safely retries the original message ID',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),value=payload();let calls=0;
  const send=async(message,settings)=>{calls++;assert.equal(message.id,value.id);if(calls===1){const error=Error('Not authenticated');error.deliveryStatus='retry';throw error;}assert.equal(settings.SMTP_PASSWORD,'replacement-password');};
  assert.equal((await check(value,{env,storage,send})).body.status,'retry');
  await ownerSettings(env,storage,{revision:0,username:env.SMTP_USER,displayName:'Westminster Chimes and Carillon Bells',password:'replacement-password'});
  assert.equal((await check(value,{env,storage,send})).body.status,'sent');assert.equal(calls,2);
});

test('a different sender cannot retarget retry records, including legacy records without an identity',async()=>{
  for(const legacy of [false,true]){
    const env=ownerEnvironment(),storage=new Storage(),value=payload();let calls=0;
    const send=async()=>{calls++;const error=Error('Unavailable');error.deliveryStatus='retry';throw error;};
    await check(value,{env,storage,send});
    if(legacy){const record=await storage.get('message:'+value.id);delete record.senderIdentity;await storage.put('message:'+value.id,record);}
    await ownerSettings(env,storage,{revision:0,username:'new@example.com',displayName:'New sender',password:'new-account-password'});
    const held=await check(value,{env,storage,send});assert.equal(held.response.status,409);assert.equal(held.body.status,'failed');
    assert.match(held.body.message,/previous sending account/);assert.equal(calls,1);
    assert.equal((await storage.get('message:'+value.id)).status,'retry');
  }
});

test('changing the sender does not resend accepted or uncertain message IDs',async()=>{
  for(const status of ['sent','unknown']){
    const env=ownerEnvironment(),storage=new Storage(),value=payload();let calls=0;
    const send=async()=>{calls++;if(status==='unknown')throw Error('Unknown acceptance');};
    assert.equal((await check(value,{env,storage,send})).body.status,status);
    await ownerSettings(env,storage,{revision:0,username:'new@example.com',displayName:'New sender',password:'new-account-password'});
    assert.equal((await check(value,{env,storage,send})).body.status,status);assert.equal(calls,1);
  }
});

test('an in-flight send keeps its captured sender while an owner change affects later new messages',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),value=payload();let release,started,firstIdentity;
  const gate=new Promise(resolve=>release=resolve),hasStarted=new Promise(resolve=>started=resolve);
  const pending=check(value,{env,storage,send:async(_message,settings)=>{firstIdentity=settings.SMTP_USER;started();await gate;}});
  await hasStarted;await ownerSettings(env,storage,{revision:0,username:'new@example.com',displayName:'New sender',password:'new-account-password'});
  release();assert.equal((await pending).body.status,'sent');assert.equal(firstIdentity,env.SMTP_USER);
  assert.deepEqual(JSON.parse((await storage.get('message:'+value.id)).senderIdentity),['smtp.gmail.com',465,env.SMTP_USER.toLowerCase(),env.SMTP_USER.toLowerCase()]);
  let laterIdentity;await check(payload(),{env,storage,send:async(_message,settings)=>laterIdentity=settings.SMTP_USER});
  assert.equal(laterIdentity,'new@example.com');
});

test('Other SMTP supports a non-email username, exact password bytes and a separate From address over implicit TLS',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),password='  opaque pass\tword  ';
  const saved=await ownerSettings(env,storage,{revision:0,provider:'smtp',host:'mail.example.com',port:465,username:'ApiKey-CaseSensitive',
    fromAddress:'Sender@example.com',authType:'login',displayName:'Westminster Chimes and Carillon Bells',password});
  assert.equal(saved.response.status,200);assert.equal(saved.body.provider,'smtp');assert.equal(saved.body.fromAddress,'sender@example.com');
  const metadata=await ownerSettings(env,storage);assert.equal(metadata.body.configured,true);assert.equal(metadata.body.authType,'login');
  let settings;await check(payload(),{env,storage,send:async(_message,effective)=>settings=effective});
  let connection,composition;
  await sendGmail(payload(),settings,{LogLevel:{NONE:4},WorkerMailer:{connect:async options=>{
    connection=options;return {send:async options=>composition=options,close:async()=>{}};
  }}});
  assert.equal(connection.host,'mail.example.com');assert.equal(connection.port,465);assert.equal(connection.secure,true);assert.equal(connection.startTls,false);
  assert.equal(connection.authType,'login');assert.equal(connection.credentials.username,'ApiKey-CaseSensitive');assert.equal(connection.credentials.password,password);
  assert.equal(composition.from.email,'sender@example.com');assert.ok(!('password'in metadata.body));
  const retained=await ownerSettings(env,storage,{revision:1,username:'ApiKey-CaseSensitive',displayName:'Retained',password:''});
  assert.equal(retained.response.status,200);assert.equal(retained.body.provider,'smtp');assert.equal(retained.body.host,'mail.example.com');
  await check(payload(),{env,storage,send:async(_message,effective)=>assert.equal(effective.SMTP_PASSWORD,password)});
});

test('Other SMTP rejects private or malformed hosts, all non-465 ports, and OAuth authentication',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),valid={revision:0,provider:'smtp',host:'mail.example.com',port:465,username:'apikey',
    fromAddress:'sender@example.com',authType:'plain',displayName:'Example sender',password:'opaque-password'};
  for(const host of ['localhost','localhost.example.com','127.0.0.1','10.0.0.1','169.254.169.254','[::1]','::1','2130706433','0x7f000001',
    'mail.local','mail.internal','mail.lan','mail.home.arpa','mail.test','mail.invalid','mail.onion','smtp://mail.example.com',
    'mail.example.com:465','user@mail.example.com','mail.example.com/path','mail.example.com\r\nOther','mail..example.com','-bad.example.com'])
    assert.equal((await ownerSettings(env,storage,{...valid,host})).response.status,400,host);
  for(const port of [25,80,443,587,2525,'465',0])assert.equal((await ownerSettings(env,storage,{...valid,port})).response.status,400,String(port));
  for(const fields of [{authType:'xoauth2'},{provider:'outlook'},{username:'apikey\nOther'},{fromAddress:'bad'},
    {fromAddress:'sender@example.com\r\nBcc:other@example.com'},{provider:'gmail',host:'mail.example.com',username:'sender@example.com'}])
    assert.equal((await ownerSettings(env,storage,{...valid,...fields})).response.status,400);
  assert.equal(await storage.get('sender:configuration'),undefined);
});

test('changing the SMTP host or case-sensitive username requires a replacement password',async()=>{
  const env=ownerEnvironment(),storage=new Storage();
  const base={revision:0,provider:'smtp',host:'mail.example.com',username:'Account',fromAddress:'sender@example.com',displayName:'Sender',password:' secret '};
  assert.equal((await ownerSettings(env,storage,base)).response.status,200);
  for(const fields of [{host:'other.example.com'},{username:'account'}])
    assert.equal((await ownerSettings(env,storage,{...base,...fields,revision:1,password:''})).response.status,400);
  assert.equal((await ownerSettings(env,storage)).body.revision,1);
  const gmailEnv=ownerEnvironment(),gmailStorage=new Storage();
  assert.equal((await ownerSettings(gmailEnv,gmailStorage,{...base,password:''})).response.status,400);
  assert.equal(await gmailStorage.get('sender:configuration'),undefined);
});

test('SMTP server or From-address changes hold an existing retry even when the username stays the same',async()=>{
  for(const changed of [{host:'other.example.com',password:'replacement'},{fromAddress:'alias@example.com'}]){
    const env=ownerEnvironment(),storage=new Storage();
    const base={revision:0,provider:'smtp',host:'mail.example.com',username:'Account',fromAddress:'sender@example.com',displayName:'Sender',password:'secret'};
    await ownerSettings(env,storage,base);const value=payload();let calls=0;
    const send=async()=>{calls++;const error=Error('Unavailable');error.deliveryStatus='retry';throw error;};
    await check(value,{env,storage,send});
    assert.equal((await ownerSettings(env,storage,{revision:1,username:'Account',displayName:'Sender',...changed})).response.status,200);
    const held=await check(value,{env,storage,send});assert.equal(held.response.status,409);assert.equal(held.body.status,'failed');assert.equal(calls,1);
  }
});

test('old encrypted Gmail settings and username-only reservation identities remain compatible',async()=>{
  const env=ownerEnvironment(),storage=new Storage(),username='legacy.sender@example.com',iv=crypto.getRandomValues(new Uint8Array(12));
  const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.SENDER_STORAGE_KEY)),{name:'AES-GCM'},false,['encrypt']);
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode('Westminster Chimes and Carillon Bells sender 1')},key,
    new TextEncoder().encode(JSON.stringify({username,displayName:'Previous saved sender',password:'legacy-password'})));
  await storage.put('sender:configuration',{revision:1,iv:Array.from(iv),ciphertext:Array.from(new Uint8Array(ciphertext))});
  const metadata=await ownerSettings(env,storage);assert.equal(metadata.body.provider,'gmail');assert.equal(metadata.body.host,'smtp.gmail.com');
  assert.equal(metadata.body.fromAddress,username);assert.equal(metadata.body.authType,'plain');assert.equal(metadata.body.configured,true);
  const value=payload();let calls=0;
  const send=async()=>{calls++;if(calls===1){const error=Error('Not authenticated');error.deliveryStatus='retry';throw error;}};
  await check(value,{env,storage,send});const record=await storage.get('message:'+value.id);record.senderIdentity=username;await storage.put('message:'+value.id,record);
  await ownerSettings(env,storage,{revision:1,username,displayName:'Updated saved sender',password:'replacement'});
  assert.equal((await check(value,{env,storage,send})).body.status,'sent');assert.equal(calls,2);
});

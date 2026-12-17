const MAX_REQUEST_BYTES=3*1024*1024;
const MAX_TEXT_BYTES=2*1024*1024;
const emailPattern=/^[^\s@<>?,;&:#]+@[^\s@<>?,;&:#]+\.[^\s@<>?,;&:#]+$/;
const allowedKinds=new Set(['test','report','morning-test','morning','alert']);
const appOrigin='https://carillon-web.github.io';
const publicSmtpHost=host=>typeof host==='string'&&host.length<=253&&
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/i.test(host)&&
  !/(?:^|\.)localhost(?:\.|$)|\.(?:local|localdomain|internal|lan|home|corp|intranet|private|test|invalid|example|onion|arpa)$/i.test(host);

function reply(request,env,status,body){
  const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin'};
  const origin=request.headers.get('Origin');
  if(origin===appOrigin)headers['Access-Control-Allow-Origin']=origin;
  return new Response(body===null?null:JSON.stringify(body),{status,headers});
}
async function digest(value){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
  return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
}
function configuration(env){
  const policy=env.RECIPIENT_POLICY||'allowlist',operatorManaged=policy==='operator-managed';
  const provider=env.SMTP_PROVIDER||'gmail',username=String(env.SMTP_USER||''),fromAddress=env.SMTP_FROM_ADDRESS||username;
  const allowed=String(env.ALLOWED_RECIPIENTS||'').split(/[;,]/).map(value=>value.trim().toLowerCase()).filter(Boolean);
  if(env.APP_ORIGIN!==appOrigin||String(env.GATEWAY_KEY||'').length<32||
    !(provider==='gmail'?String(env.SMTP_PASSWORD||'').replace(/\s/g,''):String(env.SMTP_PASSWORD||''))||
    !['gmail','smtp'].includes(provider)||String(env.SMTP_PORT)!=='465'||
    (provider==='gmail'?env.SMTP_HOST!=='smtp.gmail.com'||!emailPattern.test(username):!publicSmtpHost(env.SMTP_HOST))||
    !username||username.length>254||/[\x00-\x1f\x7f]/.test(username)||!emailPattern.test(fromAddress)||
    !['plain','login'].includes(env.SMTP_AUTH_TYPE||'plain')||/[\r\n]/.test(env.SENDER_NAME||'')||
    !['operator-managed','allowlist'].includes(policy)||
    !operatorManaged&&(!allowed.length||allowed.some(value=>!emailPattern.test(value))))return null;
  return {operatorManaged,allowed:new Set(allowed)};
}
async function access(request,env){
  const origin=request.headers.get('Origin'),url=new URL(request.url);
  const management=url.pathname==='/sender-config';
  if(origin!==null&&origin!==appOrigin)return reply(request,env,403,{status:'failed',message:'This website is not allowed to use this gateway.'});
  if(!['/send','/health','/sender-config'].includes(url.pathname))return reply(request,env,404,{status:'failed',message:'Unknown gateway endpoint.'});
  if(request.method==='OPTIONS'){
    const headers=(request.headers.get('Access-Control-Request-Headers')||'').toLowerCase().split(',').map(value=>value.trim()).filter(Boolean);
    const method=request.headers.get('Access-Control-Request-Method');
    if(origin!==appOrigin||!(management?['GET','PATCH']:['GET','POST']).includes(method)||headers.some(value=>!['authorization','content-type'].includes(value)))
      return reply(request,env,403,{status:'failed',message:'Preflight request rejected.'});
    const response=reply(request,env,204,null);
    response.headers.set('Access-Control-Allow-Methods',management?'GET, PATCH, OPTIONS':'GET, POST, OPTIONS');
    response.headers.set('Access-Control-Allow-Headers','Authorization, Content-Type');
    response.headers.set('Access-Control-Max-Age','600');
    return response;
  }
  if((url.pathname==='/health'&&request.method!=='GET')||(url.pathname==='/send'&&request.method!=='POST')||(management&&!['GET','PATCH'].includes(request.method)))
    return reply(request,env,405,{status:'failed',message:'Method not allowed.'});
  const requiredKey=management?env.SENDER_OWNER_KEY:env.GATEWAY_KEY;
  if(env.APP_ORIGIN!==appOrigin||String(requiredKey||'').length<32||management&&
    (String(env.SENDER_STORAGE_KEY||'').length<32||env.SENDER_OWNER_KEY===env.GATEWAY_KEY||
      env.SENDER_STORAGE_KEY===env.SENDER_OWNER_KEY||env.SENDER_STORAGE_KEY===env.GATEWAY_KEY))
    return reply(request,env,503,{status:'retry',message:management?'Owner sender settings are not enabled on this gateway.':'The sending gateway is not configured.'});
  const supplied=request.headers.get('Authorization')||'';
  if(supplied.length>1024)return reply(request,env,401,{status:'failed',message:'Invalid gateway access key.'});
  const actual=await digest(supplied),expected=await digest('Bearer '+requiredKey);
  let different=0;for(let index=0;index<actual.length;index++)different|=actual.charCodeAt(index)^expected.charCodeAt(index);
  if(different)return reply(request,env,401,{status:'failed',message:management?'Invalid sender owner key.':'Invalid gateway access key.'});
  return null;
}
async function body(request,maxBytes=MAX_REQUEST_BYTES){
  if(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!=='application/json')throw Error('Use an application/json request.');
  if(Number(request.headers.get('Content-Length'))>maxBytes)throw RangeError('The request is too large.');
  const reader=request.body?.getReader();if(!reader)throw Error('A message body is required.');
  const chunks=[];let length=0;
  for(;;){
    const result=await reader.read();if(result.done)break;
    length+=result.value.length;
    if(length>maxBytes){await reader.cancel();throw RangeError('The request is too large.');}
    chunks.push(result.value);
  }
  const bytes=new Uint8Array(length);let offset=0;
  for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch{throw Error('The message must contain valid JSON.');}
}
async function senderEnvironment(env,storage){
  const record=await storage.get('sender:configuration');
  if(!record)return {environment:env,revision:0};
  if(String(env.SENDER_STORAGE_KEY||'').length<32||!Number.isSafeInteger(record.revision)||record.revision<1)throw Error('Saved sender settings are unavailable.');
  const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.SENDER_STORAGE_KEY)),{name:'AES-GCM'},false,['decrypt']);
  const bytes=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(record.iv),
    additionalData:new TextEncoder().encode('Westminster Chimes and Carillon Bells sender '+record.revision)},key,new Uint8Array(record.ciphertext));
  const sender=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  return {environment:{...env,SMTP_PROVIDER:sender.provider||'gmail',SMTP_HOST:sender.host||'smtp.gmail.com',SMTP_PORT:String(sender.port||465),
    SMTP_USER:sender.username,SMTP_FROM_ADDRESS:sender.fromAddress||sender.username,SMTP_AUTH_TYPE:sender.authType||'plain',
    SENDER_NAME:sender.displayName,SMTP_PASSWORD:sender.password},revision:record.revision};
}
async function handleSenderConfig(request,env,storage){
  let sender;
  try{sender=await senderEnvironment(env,storage);}
  catch{return reply(request,env,503,{status:'failed',message:'Saved sender settings could not be opened. Ask the gateway owner to restore its storage key.'});}
  if(request.method==='GET')return reply(request,env,200,{revision:sender.revision,provider:sender.environment.SMTP_PROVIDER||'gmail',
    host:sender.environment.SMTP_HOST||'smtp.gmail.com',port:Number(sender.environment.SMTP_PORT)||465,
    username:sender.environment.SMTP_USER||'',fromAddress:sender.environment.SMTP_FROM_ADDRESS||sender.environment.SMTP_USER||'',
    authType:sender.environment.SMTP_AUTH_TYPE||'plain',displayName:sender.environment.SENDER_NAME||'',
    passwordSaved:!!((sender.environment.SMTP_PROVIDER||'gmail')==='gmail'?String(sender.environment.SMTP_PASSWORD||'').replace(/\s/g,''):String(sender.environment.SMTP_PASSWORD||'')),configured:!!configuration(sender.environment)});
  let value;
  try{
    value=await body(request,8192);
    if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).some(key=>!['revision','username','displayName','password','provider','host','port','fromAddress','authType'].includes(key)))throw Error('Use only the documented sender settings.');
    if(!Number.isSafeInteger(value.revision)||value.revision<0)throw Error('Read the current sender settings before saving.');
    if(typeof value.username!=='string'||!value.username.trim()||value.username.length>254||/[\x00-\x1f\x7f]/.test(value.username))throw Error('Enter the mail provider username without line breaks or control characters.');
    if(value.provider!==undefined&&!['gmail','smtp'].includes(value.provider))throw Error('Choose Gmail or Other SMTP with SSL/TLS on port 465.');
    if(value.host!==undefined&&(typeof value.host!=='string'||!publicSmtpHost(value.host.trim())))throw Error('Enter a public mail server DNS name, without a URL, IP address or local network name.');
    if(value.port!==undefined&&value.port!==465)throw Error('Only port 465 with SSL/TLS is supported. STARTTLS on port 587 is not supported.');
    if(value.fromAddress!==undefined&&(typeof value.fromAddress!=='string'||value.fromAddress.length>254||!emailPattern.test(value.fromAddress.trim())))throw Error('Enter a complete From email address.');
    if(value.authType!==undefined&&!['plain','login'].includes(value.authType))throw Error('Choose password authentication PLAIN or LOGIN. OAuth is not supported by this SMTP connection.');
    if(typeof value.displayName!=='string'||!value.displayName.trim()||value.displayName.length>100||/[\r\n\u0000]/.test(value.displayName))throw Error('Enter a sender display name without line breaks (at most 100 characters).');
    if(value.password!==undefined&&(typeof value.password!=='string'||value.password.length>512||/\u0000/.test(value.password)))throw Error('Enter a valid mail provider password or app password.');
  }catch(error){return reply(request,env,error instanceof RangeError?413:400,{status:'failed',message:error.message});}
  try{
    const result=await storage.transaction(async transaction=>{
      const previous=await senderEnvironment(env,transaction);
      if(previous.revision!==value.revision)return {status:409,body:{status:'conflict',message:'Sender settings changed in another window. Read the current settings before trying again.'}};
      const current=previous.environment,provider=value.provider??current.SMTP_PROVIDER??'gmail';
      const host=String((value.host??(provider==='gmail'?'smtp.gmail.com':current.SMTP_HOST))||'').trim().toLowerCase(),port=465;
      const username=provider==='gmail'?value.username.trim().toLowerCase():value.username.trim(),displayName=value.displayName.trim();
      const fromAddress=String((value.fromAddress??(provider==='gmail'?username:current.SMTP_FROM_ADDRESS||current.SMTP_USER))||'').trim().toLowerCase();
      const authType=value.authType??current.SMTP_AUTH_TYPE??'plain';
      if(provider==='gmail'&&(host!=='smtp.gmail.com'||!emailPattern.test(username)))return {status:400,body:{status:'failed',message:'Gmail requires smtp.gmail.com and the complete sending account address.'}};
      if(!publicSmtpHost(host)||!emailPattern.test(fromAddress))return {status:400,body:{status:'failed',message:'Enter a public mail server name and a complete From email address.'}};
      const replacement=provider==='gmail'?String(value.password||'').replace(/\s/g,''):String(value.password||'');
      const currentUsername=(current.SMTP_PROVIDER||'gmail')==='gmail'?String(current.SMTP_USER||'').trim().toLowerCase():String(current.SMTP_USER||'');
      if((host!==String(current.SMTP_HOST||'').toLowerCase()||username!==currentUsername)&&!replacement)
        return {status:400,body:{status:'failed',message:'Enter a replacement password when changing the mail server or username.'}};
      const password=replacement||(provider==='gmail'?String(current.SMTP_PASSWORD||'').replace(/\s/g,''):String(current.SMTP_PASSWORD||''));
      if(!password)return {status:400,body:{status:'failed',message:'Enter the mail provider password or app password before saving the sender.'}};
      const revision=previous.revision+1,iv=crypto.getRandomValues(new Uint8Array(12));
      const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.SENDER_STORAGE_KEY)),{name:'AES-GCM'},false,['encrypt']);
      const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,
        additionalData:new TextEncoder().encode('Westminster Chimes and Carillon Bells sender '+revision)},key,
        new TextEncoder().encode(JSON.stringify({provider,host,port,username,fromAddress,authType,displayName,password})));
      await transaction.put('sender:configuration',{revision,iv:Array.from(iv),ciphertext:Array.from(new Uint8Array(ciphertext))});
      return {status:200,body:{status:'saved',revision,provider,host,port,username,fromAddress,authType,displayName,passwordSaved:true}};
    });
    return reply(request,env,result.status,result.body);
  }catch{return reply(request,env,503,{status:'failed',message:'Sender settings could not be saved. The previous saved settings were retained.'});}
}
function validate(value,recipientPolicy){
  if(!value||Array.isArray(value)||typeof value!=='object')throw Error('A message object is required.');
  const fields=new Set(['id','kind','createdAt','to','subject','text']);
  if(Object.keys(value).some(key=>!fields.has(key)))throw Error('Only message text and the documented message fields are accepted.');
  if(typeof value.id!=='string'||!/^[-a-zA-Z0-9:]{1,160}$/.test(value.id))throw Error('A valid message ID is required.');
  if(!allowedKinds.has(value.kind))throw Error('Unknown message type.');
  const now=Date.now();
  if(!Number.isSafeInteger(value.createdAt)||value.createdAt<now-7*86400000||value.createdAt>now+300000)throw Error('The message timestamp is outside the allowed delivery window.');
  if(!Array.isArray(value.to)||!value.to.length||value.to.length>20||value.to.some(address=>typeof address!=='string'||address.length>254||!emailPattern.test(address)))throw Error('Provide between one and twenty valid recipient addresses.');
  const to=[...new Set(value.to.map(address=>address.toLowerCase()))].sort();
  if(!recipientPolicy.operatorManaged&&to.some(address=>!recipientPolicy.allowed.has(address)))throw Error('A recipient is not approved in the gateway configuration.');
  if(typeof value.subject!=='string'||!value.subject.trim()||value.subject.length>250||/[\r\n\u0000]/.test(value.subject))throw Error('Provide a subject without line breaks.');
  if(typeof value.text!=='string'||!value.text.trim()||new TextEncoder().encode(value.text).length>MAX_TEXT_BYTES)throw Error('Provide a nonempty email text body of at most 2 MiB.');
  return {id:value.id,kind:value.kind,createdAt:value.createdAt,to,subject:value.subject,text:value.text};
}

// This function is injectable in tests; test runs never connect to Gmail or send mail.
export async function sendGmail(message,env,smtpModule){
  const {WorkerMailer,LogLevel}=smtpModule||await import('@workermailer/smtp');
  const escape=value=>String(value).replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const lines=message.text.split(/\r\n|\r|\n/);
  const scheduleMarker="── Today's schedule ──",administrationMarker='── Administration — last 10 entries ──',activityMarker='── Activity log — last 20 entries ──';
  const administrationIndex=lines.indexOf(administrationMarker),activityIndex=lines.indexOf(activityMarker);
  const daily=lines[0]==='CARILLON BELLS — DAILY REPORT'&&lines[3]===''&&lines[4]===scheduleMarker&&
    lines.lastIndexOf(scheduleMarker)===4&&administrationIndex>4&&activityIndex>administrationIndex&&
    lines.lastIndexOf(administrationMarker)===administrationIndex&&lines.lastIndexOf(activityMarker)===activityIndex;
  const textStyle='font-family:Arial,Helvetica,sans-serif;font-size:18px;font-weight:normal;line-height:1.5;overflow-wrap:anywhere';
  let content;
  if(daily){
    const cellStyle='padding:12px 10px;border-bottom:1px solid #dbe3ec;vertical-align:top;'+textStyle;
    const schedule=lines.slice(5,administrationIndex).filter(line=>line!=='');
    const rows=schedule.map((line,index)=>{
      const fields=line.split(' | '),background=index%2?'#f3f7fb':'#ffffff';
      if(fields.length!==4||!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(fields[0])||!/^×[1-9]\d*$/.test(fields[3]))
        return '<tr style="background:'+background+'"><td colspan="4" style="'+cellStyle+'">'+escape(line)+'</td></tr>';
      return '<tr style="background:'+background+'">'+fields.map((field,column)=>
        '<td style="'+cellStyle+(column===0?'white-space:nowrap;':column===3?'text-align:center;':'')+'">'+escape(field)+'</td>').join('')+'</tr>';
    }).join('');
    content='<header style="border-top:6px solid #e87524;padding-top:18px;margin-bottom:24px">'+
      '<h1 style="margin:0 0 12px;color:#173650;font-family:Arial,Helvetica,sans-serif;font-size:26px;font-weight:normal;line-height:1.25">Westminster Chimes and Carillon Bells — Daily Report</h1>'+
      '<p style="margin:0 0 4px;color:#173650;font-weight:normal;font-family:Arial,Helvetica,sans-serif;font-size:20px;line-height:1.5">'+escape(lines[1])+'</p>'+
      '<p style="margin:0;color:#526174;'+textStyle+'">'+escape(lines[2])+'</p></header>'+
      '<h2 style="margin:24px 0 12px;padding:10px 12px;border-left:5px solid #e87524;background:#fff2e7;color:#173650;'+textStyle+'">Today’s Schedule</h2>'+
      '<table aria-label="Today\'s schedule" style="width:100%;border-collapse:collapse;border:1px solid #dbe3ec;'+textStyle+'"><thead><tr>'+
      ['Time','Song','Playlist','Repeats'].map(label=>'<th scope="col" style="padding:12px 10px;background:#173650;color:#ffffff;text-align:left;'+textStyle+'">'+label+'</th>').join('')+
      '</tr></thead><tbody>'+rows+'</tbody></table>';
    for(const [title,entries] of [
      ['Administration — Last 10 Entries',lines.slice(administrationIndex+1,activityIndex).filter(line=>line!=='')],
      ['Activity Log — Last 20 Entries',lines.slice(activityIndex+1).filter(line=>line!=='')]
    ]){
      const activity=title==='Activity Log — Last 20 Entries',tag=activity?'ul':'ol';
      content+='<h2 style="margin:28px 0 12px;padding:10px 12px;border-left:5px solid #e87524;background:#fff2e7;color:#173650;'+textStyle+'">'+title+'</h2>'+
        '<'+tag+' style="margin:0;'+(activity?'list-style:none;padding:0;':'padding-left:30px;')+textStyle+'">'+entries.map(entry=>
          '<li style="padding:10px 6px;border-bottom:1px solid #dbe3ec;'+textStyle+'">'+escape(entry)+'</li>').join('')+'</'+tag+'>';
    }
  }else{
    content='<h1 style="margin:0 0 20px;padding-top:16px;border-top:6px solid #e87524;color:#173650;font-family:Arial,Helvetica,sans-serif;font-size:24px;font-weight:normal;line-height:1.3">'+escape(message.subject)+'</h1>'+
      message.text.split(/(?:\r\n|\r|\n)\s*(?:\r\n|\r|\n)/).map(paragraph=>
        '<p style="margin:0 0 16px;'+textStyle+'">'+escape(paragraph).replace(/\r\n|\r|\n/g,'<br>')+'</p>').join('');
  }
  const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>'+
    '<body style="margin:0;padding:20px;background:#ffffff;color:#173650;'+textStyle+'"><main style="max-width:960px;margin:0 auto">'+content+'</main></body></html>';
  let mailer,attempted=false,accepted=false;
  try{
    mailer=await WorkerMailer.connect({host:env.SMTP_HOST,port:465,secure:true,startTls:false,
      credentials:{username:env.SMTP_USER,password:(env.SMTP_PROVIDER||'gmail')==='gmail'?String(env.SMTP_PASSWORD).replace(/\s/g,''):String(env.SMTP_PASSWORD)},authType:env.SMTP_AUTH_TYPE||'plain',logLevel:LogLevel.NONE,
      socketTimeoutMs:15000,responseTimeoutMs:10000});
    attempted=true;
    await mailer.send({from:{email:env.SMTP_FROM_ADDRESS||env.SMTP_USER,name:env.SENDER_NAME||'Westminster Chimes'},to:message.to,
      subject:message.subject,text:message.text,html});
    accepted=true;
  }catch(error){
    const failure=new Error(attempted?'The mail server did not confirm whether the message was accepted.':'Could not establish the authenticated mail server connection.');
    failure.deliveryStatus=attempted?'unknown':'retry';throw failure;
  }finally{
    // A failed QUIT must never turn a Gmail-accepted message into a retry.
    if(mailer)try{await mailer.close();}catch{}
  }
  if(!accepted)throw Error('The mail server did not accept this message.');
}

export async function handleEmail(request,env,storage,sendSMTP=sendGmail){
  const denied=await access(request,env);if(denied)return denied;
  if(new URL(request.url).pathname==='/sender-config')return handleSenderConfig(request,env,storage);
  const legacySenderIdentity=JSON.stringify([env.SMTP_HOST,Number(env.SMTP_PORT),String(env.SMTP_USER||'').trim().toLowerCase(),String(env.SMTP_USER||'').trim().toLowerCase()]);
  let sender;
  try{sender=await senderEnvironment(env,storage);}
  catch{return reply(request,env,503,{status:'retry',message:'Saved sender settings are unavailable. Ask the gateway owner to restore its storage key.'});}
  env=sender.environment;
  if(!configuration(env))return reply(request,env,503,{status:'retry',message:'The sending gateway is not configured.'});
  if(new URL(request.url).pathname==='/health')return reply(request,env,200,{status:'ready'});
  let message;
  try{message=validate(await body(request),configuration(env));}
  catch(error){return reply(request,env,error instanceof RangeError?413:400,{status:'failed',message:error.message});}
  const fingerprint=await digest(JSON.stringify(message)),key='message:'+message.id,now=Date.now();
  const senderIdentity=JSON.stringify([env.SMTP_HOST,Number(env.SMTP_PORT),(env.SMTP_PROVIDER||'gmail')==='gmail'?env.SMTP_USER.toLowerCase():env.SMTP_USER,
    (env.SMTP_FROM_ADDRESS||env.SMTP_USER).toLowerCase()]);
  const reserved=await storage.transaction(async transaction=>{
    const previous=await transaction.get(key);
    if(previous){
      if(previous.fingerprint!==fingerprint)return {status:409,body:{id:message.id,status:'failed',message:'This message ID was already used for different content.'}};
      if(previous.status==='sent')return {status:200,body:{id:message.id,status:'sent'}};
      if(previous.status==='unknown'||previous.status==='sending'&&now-previous.startedAt>120000){
        await transaction.put(key,{...previous,status:'unknown'});
        return {status:409,body:{id:message.id,status:'unknown',message:'Check the sending account Sent Mail before sending another copy.'}};
      }
      if(previous.status==='sending')return {status:425,body:{id:message.id,status:'retry',message:'This message is already being processed.'}};
      const previousIdentity=previous.senderIdentity?(previous.senderIdentity.startsWith('[')?previous.senderIdentity:
        JSON.stringify(['smtp.gmail.com',465,previous.senderIdentity,previous.senderIdentity])):legacySenderIdentity;
      if(previousIdentity!==senderIdentity)
        return {status:409,body:{id:message.id,status:'failed',message:'This saved message belongs to the previous sending account. Review it before preparing a fresh message.'}};
    }
    const minuteKey='rate:minute:'+Math.floor(now/60000),dayKey='rate:day:'+new Date(now).toISOString().slice(0,10);
    const minute=await transaction.get(minuteKey)||0,day=await transaction.get(dayKey)||0;
    if(minute>=10||day>=100)return {status:429,body:{id:message.id,status:'retry',message:'The gateway sending limit has been reached. Retry later.'}};
    await transaction.put(minuteKey,minute+1);await transaction.put(dayKey,day+1);
    await transaction.put(key,{fingerprint,status:'sending',startedAt:now,senderIdentity});
    return null;
  });
  if(reserved)return reply(request,env,reserved.status,reserved.body);
  try{
    await sendSMTP(message,env);
    await storage.put(key,{fingerprint,status:'sent',startedAt:now,acceptedAt:Date.now(),senderIdentity});
    return reply(request,env,200,{id:message.id,status:'sent'});
  }catch(error){
    const status=error.deliveryStatus==='retry'?'retry':'unknown';
    await storage.put(key,{fingerprint,status,startedAt:now,senderIdentity});
    return reply(request,env,status==='retry'?503:409,{id:message.id,status,
      message:status==='retry'?'Could not connect to the mail server. The message can be retried.':'Mail acceptance is uncertain. Check Sent Mail before sending another copy.'});
  }
}

export class EmailMailbox{
  constructor(context,env){this.storage=context.storage;this.env=env;}
  fetch(request){return handleEmail(request,this.env,this.storage);}
}
export default {
  async fetch(request,env){
    const denied=await access(request,env);if(denied)return denied;
    return env.MAILBOX.get(env.MAILBOX.idFromName('westminster-bells-email')).fetch(request);
  }
};

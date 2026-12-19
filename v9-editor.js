'use strict';
const V9Editor=(()=>{
  const $=id=>document.getElementById(id);
  const grids={groupsPanel:'groupRows',randomPanel:'randomRows'};
  const weekdays=['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
  const dates=['ash_wed_begin','holy_thu_begin','holy_sat_end','all_souls_day','other_silence_begin_date','other_silence_end_date','other_silence_begin_time','other_silence_end_time'];
  const mailKeys=['smtp_host','smtp_port','email_user','from_address','email_recipients','test_recipient','morning_report_recipients','gateway_url','gateway_key','morning_time'];
  const editable=['systemPanel','reportsPanel','handsPanel','silencePanel',...Object.keys(grids)];
  const logNames={systemPanel:'System',reportsPanel:'Email / reports',handsPanel:'Clock hand styles',silencePanel:'Silence periods',groupsPanel:'Playlist groups',randomPanel:'Random music'};
  function cell(row,child){const td=row.insertCell();if(typeof child==='string')td.textContent=child;else td.append(child);}
  function field(row,key,label,type,value){
    const input=document.createElement('input');
    input.type=type;input.dataset.key=key;input.dataset.caption=label;
    input.setAttribute('aria-label',Language.text(label)+(key==='folder'?' '+row.dataset.slot:''));
    if(type==='checkbox')input.checked=!!value;
    else{if(type==='time')input.step=1;input.value=value??'';}
    cell(row,input);return input;
  }
  function val(row,key){const e=row.querySelector('[data-key="'+key+'"]');return e.type==='checkbox'?e.checked:e.value.trim();}
  function addressList(raw){
    return String(raw||'').trim()?CarillonEmail.recipients(raw):[];
  }
  function monthDay(date){
    if(!date)return '';
    const short=/^(\d{1,2})[\/-](\d{1,2})$/.exec(String(date).trim());
    return ChurchDatabase.dateValue(short?'2000-'+short[1]+'-'+short[2]:date).slice(5).replace('-','/');
  }
  function annual(raw){
    if(!raw)return null;
    const match=/^(\d{1,2})[\/-](\d{1,2})$/.exec(raw);
    if(!match)throw Error('Enter seasonal dates as month/day, such as 12/25 or 12-25.');
    return ChurchDatabase.dateValue('2000-'+match[1]+'-'+match[2]);
  }
  function init(api,refreshReport){
    const dirty=new Set(),loaded=new Set(),pendingFiles=new Map(),selection=new Map();
    let active='',style=0,locked=false,browseRow=null,emailPage='home',senderDirty=false,senderConfig=null,senderBusy=false;
    let silenceRules=[],silenceIndex=0,saving=false;
    const message=(text,attention=false)=>{
      const notice=$('toolsMessage');notice.textContent=Language.text(text);notice.hidden=!text;
      notice.setAttribute('role',attention?'alert':'status');
      if(attention){notice.focus();notice.scrollIntoView({block:'nearest'});}
    };
    function mark(panel){dirty.add(panel);$('pendingChanges').textContent=Language.text('Changes remain pending until Save.');}
    const emailWizard=CarillonEmailSetup.init(api,finished=>{
      if(finished){
        loaded.delete('reportsPanel');
        load('reportsPanel');
        loaded.add('reportsPanel');
        api.email.show().catch(error=>message(error.message,true));
      }
      showEmailPage('home');
      message(finished?'Email settings saved.':'');
    });
    let storageRequest=0;
    async function showPoolStorage(){
      const request=++storageRequest;
      const size=bytes=>{
        const n=bytes>=1e9?3:bytes>=1e6?2:bytes>=1e3?1:0;
        return new Intl.NumberFormat(document.documentElement.lang,{style:'unit',unit:['byte','kilobyte','megabyte','gigabyte'][n],maximumFractionDigits:2}).format(bytes/1000**n);
      };
      let selected=0;
      for(const files of pendingFiles.values())for(const file of files)selected+=file.size;
      $('poolSelected').textContent=selected?size(selected)+' '+Language.text('selected for Save'):'';
      $('poolStorage').classList.remove('tight');
      // Estimates can be unavailable or delayed. Only the storage transaction determines whether a save fits.
      let estimate;
      try{estimate=await navigator.storage?.estimate?.();}catch{}
      if(request!==storageRequest)return;
      const {usage,quota}=estimate||{};
      if(!Number.isFinite(usage)||!Number.isFinite(quota)){
        $('poolEstimate').textContent=Language.text('Storage estimate unavailable.');return;
      }
      const free=Math.max(0,quota-usage);
      $('poolEstimate').textContent=Language.text('Estimated browser storage · {used} / {quota} · {free} available',{used:size(usage),quota:size(quota),free:size(free)});
      $('poolStorage').classList.toggle('tight',selected>free);
    }
    function begin(){
      emailWizard.clear();
      dirty.clear();loaded.clear();selection.clear();pendingFiles.clear();browseRow=null;$('pendingChanges').textContent='';
      silenceRules=[];
      $('pendingClose').hidden=true;$('adminFooter').hidden=false;$('composeInfo').textContent='';$('reportPreview').open=false;
      senderDirty=false;senderConfig=null;
      if($('sender_owner_key')){$('sender_owner_key').value='';$('sender_password').value='';}
      showEmailPage('home');
    }
    function pick(row){
      const body=row.parentElement;
      for(const r of body.rows)r.classList.toggle('selected',r===row);
      selection.set(body.id,row);
      if(body.id==='randomRows'){
        const count=api.poolKeys(val(row,'folder')).length,files=pendingFiles.get(row);
        row.querySelector('.poolReady').textContent=count;
        $('poolCount').textContent=Language.text('Slot')+' '+row.dataset.slot+' · '+count+' '+Language.text('linked MP3s')+(files?' · '+files.length+' '+Language.text('selected for Save'):'');
      }
    }
    function addRow(body){const row=body.insertRow();row.onclick=row.onfocusin=()=>pick(row);return row;}
    function groupRow(g={}){
      const row=addRow($('groupRows'));row.originalName=g.name||'';
      field(row,'name','Group','text',g.name);field(row,'start','Group start date','date',ChurchDatabase.dateValue(g.start));
      field(row,'end','Group end date','date',ChurchDatabase.dateValue(g.end));field(row,'time','Group play time','time',BellSchedule.timeValue(g.time));
      return row;
    }
    function randomRow(i,r){
      const row=addRow($('randomRows'));row.dataset.slot=i;cell(row,String(i));
      field(row,'folder','Music directory','text',r.folder).maxLength=150;
      const ready=row.insertCell();ready.className='poolReady';ready.textContent=api.poolKeys(r.folder).length;
      const controls=$('poolControls').content.firstElementChild.cloneNode(true);
      for(const label of controls.querySelectorAll('[data-caption]'))label.textContent=Language.text(label.dataset.caption);
      controls.querySelector('.poolAdd').onclick=()=>{browseRow=row;$('poolFiles').click();};
      const choose=controls.querySelector('.poolChoose');
      choose.hidden=!('webkitdirectory' in $('poolFolder'));
      choose.onclick=()=>{browseRow=row;$('poolFolder').click();};
      cell(row,controls);
      if(i===1){const fallback=row.insertCell();fallback.colSpan=2;fallback.dataset.caption='(system fallback)';fallback.textContent=Language.text(fallback.dataset.caption);}
      else{field(row,'start','From month/day','text',monthDay(r.start));field(row,'end','Until month/day','text',monthDay(r.end));}
    }
    function captureSilence(){
      const rule=silenceRules[silenceIndex];if(!rule)return;
      Object.assign(rule,{label:$('silencePurpose').value,enabled:$('silenceEnabled').checked,
        start:$('silenceStart').value,end:$('silenceEnd').value,
        days:Array.from($('silenceEditor').querySelectorAll('[data-silence-day]'),button=>button.getAttribute('aria-pressed')==='true')});
      $('silenceWindow').options[silenceIndex].textContent=Language.text('Silence period')+' '+rule.id+' — '+(rule.label.trim()||Language.text('Not in use'));
      const days=weekdays.filter((day,index)=>rule.days[index]).map(day=>Language.text(day));
      $('silenceSummary').textContent=!rule.enabled?Language.text('This silence period is disabled.'):
        !rule.start||!rule.end?Language.text('Choose a start and end time.'):
        rule.start===rule.end?Language.text('Equal Start and End times leave this window inactive.'):
        !days.length?Language.text('Choose at least one silence day to make this window active.'):
        Language.text(rule.end<rule.start?'{days}, {start} to {end} the following day.':'{days}, {start} to {end}.',
          {days:days.length===7?Language.text('Every day'):days.join(', '),start:rule.start,end:rule.end});
    }
    function showSilence(){
      const rule=silenceRules[silenceIndex];if(!rule)return;
      $('silenceWindow').value=String(rule.id);
      $('silencePurpose').value=rule.label;$('silenceEnabled').checked=rule.enabled;
      $('silenceStart').value=rule.start;$('silenceEnd').value=rule.end;
      for(const button of $('silenceEditor').querySelectorAll('[data-silence-day]'))button.setAttribute('aria-pressed',String(rule.days[Number(button.dataset.silenceDay)]));
      captureSilence();
    }
    function load(panel){
      const plan=api.plan();
      if(panel==='systemPanel'){
        $('orgName').value=plan.name;
        $('fallbackFolder').value=loaded.has('randomPanel')?val($('randomRows').rows[0],'folder'):plan.rotation?.find(r=>Number(r.slot)===1)?.folder||plan.fallbackFolder||'';
        $('logPlayback').checked=plan.logging!==false;
        const s=plan.special||{};$('specialOn').checked=!!Number(s.silence_enabled);
        for(const id of dates)$(id).value=id.endsWith('time')?BellSchedule.timeValue(s[id]):ChurchDatabase.dateValue(s[id]);
      }
      if(panel==='reportsPanel'){
        const mail=plan.mail||{};for(const k of mailKeys)$(k).value=mail[k]??(k==='smtp_port'?'587':k==='morning_time'?$(k).defaultValue:'');
        $('emailImportedSettings').hidden=!(mail.smtp_host||mail.email_user||mail.from_address);
        $('email_enabled').checked=!!Number(mail.email_enabled);
        if($('emailCurrentAlerts'))$('emailCurrentAlerts').textContent=mail.email_recipients||Language.text('No alert recipients.');
        if($('emailCurrentMorning'))$('emailCurrentMorning').textContent=mail.morning_report_recipients||Language.text('No morning report recipients.');
      }
      if(panel==='handsPanel'){style=plan.handStyle||0;drawHands();}
      if(panel==='silencePanel'){
        const rules=new Map(plan.rules.map((rule,index)=>[Number(rule.id)||index+1,rule]));
        const ids=new Set([...Array.from({length:12},(_,index)=>index+1),...rules.keys()]);
        silenceRules=[...ids].sort((a,b)=>a-b).map(id=>{
          const rule=rules.get(id)||{};
          return {...rule,id,label:rule.label??'Silence Window '+id,enabled:rule.enabled??!!rule.start,
            start:BellSchedule.timeValue(rule.start),end:BellSchedule.timeValue(rule.end),days:weekdays.map((day,index)=>!!rule.days?.[index])};
        });
        silenceIndex=Math.min(silenceIndex,silenceRules.length-1);
        $('silenceWindow').replaceChildren(...silenceRules.map(rule=>new Option(Language.text('Silence period')+' '+rule.id+' — '+(rule.label.trim()||Language.text('Not in use')),String(rule.id))));
        showSilence();return;
      }
      const body=$(grids[panel]);if(!body)return;
      body.replaceChildren();
      if(panel==='groupsPanel')for(const g of plan.groups||[])groupRow(g);
      if(panel==='randomPanel'){
        for(let i=1;i<=7;i++){
          const slot=plan.rotation?.find(r=>Number(r.slot)===i)||{};
          randomRow(i,i===1?{folder:loaded.has('systemPanel')?$('fallbackFolder').value:slot.folder||plan.fallbackFolder||''}:slot);
        }
        const current=body.rows[Number(api.randomCollection(new Date()).row.slot)-1]||body.rows[0];
        current.classList.add('currentPool');pick(current);return;
      }
      if(body.rows.length)pick(body.rows[0]);
    }
    function collect(changes=dirty){
      const plan=api.plan(),next={...plan};
      if(changes.has('systemPanel')){
        next.name=$('orgName').value.trim();if(!next.name)throw Error('Enter an organization name.');
        next.logging=$('logPlayback').checked;next.fallbackFolder=$('fallbackFolder').value.trim();
        if(plan.rotation?.some(r=>Number(r.slot)===1))next.rotation=plan.rotation.map(r=>Number(r.slot)===1?{...r,folder:next.fallbackFolder}:r);
        const s={...plan.special,silence_enabled:Number($('specialOn').checked)};
        for(const k of dates)s[k]=$(k).value;
        if(s.holy_thu_begin&&s.holy_sat_end&&s.holy_thu_begin>s.holy_sat_end)throw Error('Holy Thursday must precede Holy Saturday.');
        const funeral=dates.filter(k=>k.startsWith('other_')).map(k=>s[k]);
        if(funeral.some(Boolean)&&(!funeral.every(Boolean)||funeral[0]+'T'+funeral[2]>=funeral[1]+'T'+funeral[3]))throw Error('Enter a complete funeral period with the end after its start.');
        s.ash_wed_end=s.ash_wed_begin;next.special=s;next.windows=ChurchDatabase.specialWindows(s);
      }
      if(changes.has('reportsPanel')){
        const m={email_enabled:Number($('email_enabled').checked)};
        for(const k of mailKeys)m[k]=$(k).value.trim();
        for(const k of ['email_recipients','test_recipient','morning_report_recipients'])addressList(m[k]);
        if(m.email_enabled)CarillonEmail.settings(m);
        next.mail=m;
      }
      if(changes.has('groupsPanel')){
        const groups=[],names=new Set(),renamed=new Map();
        for(const row of $('groupRows').rows){
          const name=val(row,'name'),start=val(row,'start'),end=val(row,'end'),time=BellSchedule.timeValue(val(row,'time'));
          if(!name||names.has(name.toLowerCase()))throw Error('Each group needs a unique name.');
          if(start&&end&&end<start)throw Error('Group end date must follow its start.');
          names.add(name.toLowerCase());groups.push({name,start,end,time});
          if(row.originalName&&row.originalName!==name)renamed.set(row.originalName.toLowerCase(),name);
        }
        next.groups=groups;next.songs=plan.songs.map(s=>renamed.has(s.group.toLowerCase())?{...s,group:renamed.get(s.group.toLowerCase())}:s);
        next.songs=ChurchCalendar.sync(next).songs;
      }
      if(changes.has('randomPanel'))next.rotation=Array.from($('randomRows').rows,row=>{
        const folder=val(row,'folder');
        if(pendingFiles.has(row)&&!folder)throw Error('Enter a collection name for the selected MP3s.');
        if(row.dataset.slot==='1'){
          next.fallbackFolder=folder;
          return {...plan.rotation?.find(r=>Number(r.slot)===1),slot:1,folder};
        }
        const start=annual(val(row,'start')),end=annual(val(row,'end'));
        if(Boolean(start)!==Boolean(end))throw Error('Enter both From and Until for a seasonal override.');
        if(folder&&(!start||!end))throw Error(Language.text('Enter From and Until dates for {folder} so its season can be selected.',{folder}));
        if((start||end)&&!folder)throw Error('Enter a collection name for the seasonal dates.');
        return {slot:Number(row.dataset.slot),folder,start,end};
      });
      if(changes.has('silencePanel')){
        captureSilence();
        next.rules=silenceRules.map((rule,index)=>{
          const start=BellSchedule.timeValue(rule.start),end=BellSchedule.timeValue(rule.end);
          if(rule.enabled&&(!start||!end)){silenceIndex=index;$('tab-silencePanel').click();showSilence();throw Error(Language.text('Silence period {id} needs both Start and End times while enabled.',{id:rule.id}));}
          return {...rule,label:rule.label.trim()||'Silence Window '+rule.id,start,end,days:rule.days.slice()};
        });
      }
      if(changes.has('handsPanel'))next.handStyle=style;
      return next;
    }
    async function commit(onlyPanel){
      if(saving||emailWizard.busy())return false;
      if(senderBusy){message('Wait for the sending-account request to finish before saving other settings.',true);return false;}
      if(senderDirty&&(!onlyPanel||onlyPanel==='reportsPanel'))return saveSender();
      const changes=onlyPanel?new Set(dirty.has(onlyPanel)?[onlyPanel]:[]):new Set(dirty);
      if(!changes.size){if(active==='randomPanel')message('No changes to save.');return true;}
      const savedEmailPage=emailPage,slot=selection.get('randomRows')?.dataset.slot;
      try{
        const next=collect(changes),pools=[];
        if(changes.has('randomPanel'))for(const [row,files] of pendingFiles){
          const folder=val(row,'folder'),replace=row.querySelector('.poolReplace input').checked;
          if(replace&&!confirm(Language.text('Replace the recordings in {folder} when you save?',{folder})))return false;
          pools.push({slot:Number(row.dataset.slot),folder,files,replace});
        }
        saving=true;message('Saving…');
        const saved=await api.edit(async()=>{
          const count=await api.save(next,false,'Administration settings saved: '+[...changes].map(panel=>logNames[panel]||panel).join(', ')+'.',pools);
          await api.email.show().catch(error=>{$('emailDeliveryStatus').textContent=Language.text(error.message);});
          if(onlyPanel){
            for(const panel of changes){dirty.delete(panel);loaded.delete(panel);}
            $('pendingChanges').textContent=dirty.size?Language.text('Changes remain pending until Save.'):'';
            $('pendingClose').hidden=true;$('adminFooter').hidden=false;open(active);
          }else{begin();open(active);if(active==='reportsPanel')showEmailPage(savedEmailPage);}
          if(active==='randomPanel'&&slot){
            const row=$('randomRows').rows[Number(slot)-1];pick(row);row.scrollIntoView({block:'nearest'});
          }
          message(Language.text('Administration settings saved.')+(count?' '+Language.text('{count} recordings kept.',{count}):''));return true;
        });
        if(!saved){message('Settings were not saved. Finish or cancel the unsaved song edits, then try again.',true);return false;}
        return true;
      }catch(error){
        if(pendingFiles.size&&(error.name==='QuotaExceededError'||error.message==='Browser storage is full')){
          showPoolStorage();
          message(Language.text('Browser storage is full')+' — '+$('poolSelected').textContent+'. '+Language.text('No recordings changed. Select fewer files or free up space.'),true);
        }else message(error.message,true);
        return false;
      }
      finally{saving=false;}
    }
    $('saveAndClose').onclick=async()=>{if(await commit())$('closePanel').click();};
    $('discardAndClose').onclick=()=>{if(senderBusy||saving)return;begin();$('closePanel').click();};
    $('keepEditing').onclick=()=>{$('pendingClose').hidden=true;$('adminFooter').hidden=false;$('saveAdmin').focus();};
    function canClose(){
      if(saving||emailWizard.busy())return false;
      if(emailPage==='wizard')emailWizard.clear();
      if(senderBusy){message('Wait for the sending-account request to finish before leaving this page.',true);return false;}
      if(!dirty.size&&!senderDirty){clearSender();return true;}
      $('pendingClose').hidden=false;$('adminFooter').hidden=true;$('keepEditing').focus();return false;
    }
    function clearSender(){
      senderConfig=null;senderDirty=false;
      for(const id of ['sender_owner_key','sender_password'])if($(id))$(id).value='';
      if($('sender_replace_password'))$('sender_replace_password').checked=false;
    }
    function canNavigate(panel){
      if(saving||emailWizard.busy())return false;
      if(active==='reportsPanel'&&emailPage==='wizard'&&panel!=='reportsPanel'){
        emailWizard.clear();
        showEmailPage('home');
      }
      if(senderBusy){message('Wait for the sending-account request to finish before leaving this page.',true);return false;}
      if(active==='reportsPanel'&&emailPage==='sender'&&panel!=='reportsPanel'){
        if(senderDirty&&!confirm(Language.text('Discard the unsaved sending-account changes and open the other Administration tab?')))return false;
        clearSender();
      }
      return true;
    }
    function showEmailPage(page){
      emailPage=page;
      $('emailOpenWizard').hidden=!!api.plan()?.mail?.gateway_url;
      for(const section of $('reportsPanel').querySelectorAll('[data-email-page]'))section.hidden=section.dataset.emailPage!==page;
      if(active==='reportsPanel'){
        $('saveAdmin').hidden=$('cancelAdmin').hidden=page==='wizard';
      }
      if(page==='test')showTestDestination();
      if(page==='sender'&&!senderConfig)$('sender_config_status').textContent='';
    }
    function leaveEmailPage(page='home'){
      if(senderBusy||emailWizard.busy()){message('Wait for the sending-account request to finish.',true);return false;}
      if((dirty.has('reportsPanel')||senderDirty)&&!confirm(Language.text('Discard the unsaved email changes and return to Email / reports?')))return false;
      if(dirty.has('reportsPanel')){dirty.delete('reportsPanel');load('reportsPanel');}
      clearSender();$('pendingChanges').textContent=dirty.size?Language.text('Changes remain pending until Save.'):'';
      showEmailPage(page);return true;
    }
    function showTestDestination(){
      const mail=api.plan().mail||{},source=$('emailTestSource').value;
      $('emailTestDestination').value=source==='alerts'?mail.email_recipients||'':source==='morning'?mail.morning_report_recipients||'':source==='custom'?$('test_recipient').value:
        $('emailTestKind').value==='morning'?mail.morning_report_recipients||'':mail.test_recipient||mail.email_recipients||mail.morning_report_recipients||'';
      $('test_recipient').readOnly=source!=='custom'&&source!=='saved';
    }
    async function senderRequest(method,payload){
      const key=$('sender_owner_key').value.trim();
      if(key.length<32)throw Error('Enter the SENDER_OWNER_KEY you created during setup. This code is not saved in the browser.');
      const transport=CarillonEmail.settings(api.plan().mail||{}),revision=api.emailRevision();
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),25000);
      try{
        const response=await fetch(transport.url.replace(/\/send$/,'/sender-config'),{method,mode:'cors',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
          headers:{Authorization:'Bearer '+key,...(payload?{'Content-Type':'application/json'}:{})},signal:controller.signal,...(payload?{body:JSON.stringify(payload)}:{})});
        let result;try{result=await response.json();}catch(error){throw Error('The email service did not return valid sending-account settings. The current sender was not changed.');}
        if(!response.ok)throw Error(result.message||(response.status===404?'This service does not support in-app sending-account changes yet.':Language.text('Sending-account request failed (HTTP {status}).',{status:response.status})));
        if(revision!==api.emailRevision())throw Error('The database or email connection changed while the request was running. Reload the sending account before continuing.');
        if(!Number.isInteger(result.revision)||result.revision<0||typeof result.username!=='string'||typeof result.displayName!=='string'||typeof result.host!=='string'||Number(result.port)!==465||
          result.provider!==undefined&&!['gmail','smtp'].includes(result.provider)||result.authType!==undefined&&!['plain','login'].includes(result.authType)||
          result.fromAddress!==undefined&&typeof result.fromAddress!=='string')
          throw Error('The service returned unsupported sending-account settings. The form was not updated.');
        return result;
      }catch(error){
        if(error.name==='AbortError')throw Error('The sending-account request timed out. Reload the current account before retrying; the service may already have saved a submitted change.');
        if(error instanceof TypeError)throw Error('The email service could not be reached. Check the internet connection, then read the current sending account before retrying; a submitted change may already have been saved.');
        throw error;
      }
      finally{clearTimeout(timeout);}
    }
    $('loadSenderConfig').onclick=async()=>{
      if(locked||senderBusy)return;
      if(senderDirty&&!confirm(Language.text('Discard the pending sending-account edits and load the saved account?')))return;
      senderBusy=true;$('sender_config_status').textContent=Language.text('Loading current sending account…');
      lock(locked);
      try{
        const config=await senderRequest('GET');senderConfig=config;senderDirty=false;
        $('sender_provider').value=config.provider||'gmail';$('sender_from').value=config.fromAddress||config.username;$('sender_auth').value=config.authType||'plain';
        $('sender_user').value=config.username;$('sender_name').value=config.displayName;
        $('sender_host').value=config.host;$('sender_port').value=String(config.port);
        $('sender_password').value='';$('sender_replace_password').checked=false;
        $('sender_host').readOnly=$('sender_provider').value==='gmail';
        $('sender_from').readOnly=$('sender_provider').value==='gmail';
        $('sender_config_status').textContent=Language.text('Ready');
        message('');
      }catch(error){message(error.message,true);$('sender_config_status').textContent=Language.text(error.message);}
      finally{senderBusy=false;lock(locked);}
    };
    async function saveSender(){
      if(locked||senderBusy)return false;
      try{
        if(!senderConfig)throw Error('Read the settings even the first time. Saving changes affects every device using this service.');
        const username=$('sender_user').value.trim(),displayName=$('sender_name').value.trim(),provider=$('sender_provider').value;
        const host=$('sender_host').value.trim().toLowerCase(),fromAddress=provider==='gmail'?username:$('sender_from').value.trim(),authType=$('sender_auth').value;
        if(!username||username.length>254||/[\r\n\u0000]/.test(username))throw Error('Enter the mail account username without line breaks.');
        if(CarillonEmail.recipients(fromAddress).length!==1||CarillonEmail.recipients(fromAddress)[0]!==fromAddress)throw Error('Enter one complete sending email address without a display name.');
        if(provider==='gmail'&&(host!=='smtp.gmail.com'||username!==fromAddress))throw Error('Gmail uses smtp.gmail.com and the same account and sending email address.');
        if(!host||host.length>253||!host.includes('.')||/[\s:/@\[\]\\]/.test(host))throw Error('Enter the public SMTP server name without a URL, port or IP address.');
        if(!displayName||displayName.length>100||/[\r\n]/.test(displayName))throw Error('Enter a sender name of at most 100 characters on one line.');
        const replace=$('sender_replace_password').checked,password=$('sender_password').value;
        if(replace&&!password.trim())throw Error('Enter the app password or the credential from your email provider.');
        if((username!==senderConfig.username||host!==senderConfig.host.toLowerCase())&&!replace)throw Error(senderConfig.passwordSaved===false?Language.text('Replace the saved password')+' — '+Language.text('Enter the app password or the credential from your email provider.'):'A different sending account or mail server requires its matching new password.');
        if(!confirm(Language.text('Save the sending account {name} for every device using this email service? Finish pending messages on the other devices first. No test email will be sent automatically.',{name:username})))return false;
        const payload={revision:senderConfig.revision,username,displayName,provider,host,port:465,fromAddress,authType,...(replace?{password}:{})};
        senderBusy=true;
        const saved=await api.edit(async()=>{
          await senderRequest('PATCH',payload);api.emailNotice?.('Email sending account settings updated.');return true;
        });
        if(!saved)throw Error('Sending-account changes were not saved. Finish or cancel the unsaved song edits first.');
        clearSender();showEmailPage('home');message('Sending account saved in the email service. Its password and the owner code were cleared from this form.');return true;
      }catch(error){message(error.message,true);$('sender_config_status').textContent=Language.text(error.message);return false;}
      finally{senderBusy=false;lock(locked);}
    }
    $('saveSenderConfig').onclick=saveSender;
    $('sender_provider').onchange=()=>{
      const gmail=$('sender_provider').value==='gmail';$('sender_host').readOnly=gmail;$('sender_from').readOnly=gmail;
      if(gmail){$('sender_host').value='smtp.gmail.com';$('sender_from').value=$('sender_user').value;$('sender_auth').value='plain';}
      senderDirty=true;
    };
    $('sender_user').addEventListener('input',()=>{if($('sender_provider').value==='gmail')$('sender_from').value=$('sender_user').value;});
    $('sender_replace_password').onchange=()=>{$('sender_password').disabled=locked||!$('sender_replace_password').checked;if(!$('sender_replace_password').checked)$('sender_password').value='';senderDirty=true;};
    for(const button of $('reportsPanel').querySelectorAll('[data-email-open]'))button.onclick=()=>{
      if(button.dataset.emailOpen==='wizard'&&(locked||api.plan()?.mail?.gateway_url))return;
      if(emailPage!==button.dataset.emailOpen&&!leaveEmailPage(button.dataset.emailOpen))return;
      showEmailPage(button.dataset.emailOpen);
      if(emailPage==='wizard')emailWizard.start();
    };
    for(const button of $('reportsPanel').querySelectorAll('[data-email-back]'))button.onclick=()=>leaveEmailPage();
    for(const button of $('reportsPanel').querySelectorAll('[data-email-save]'))button.onclick=async()=>{
      if(await commit('reportsPanel')){clearSender();showEmailPage('home');}
    };
    $('emailTestSource').onchange=showTestDestination;
    $('emailTestKind').onchange=showTestDestination;
    $('test_recipient').addEventListener('input',showTestDestination);
    function drawHands(){
      const time=new Date(2000,0,1,10,10);
      for(const button of $('handGallery').children)button.setAttribute('aria-pressed',String(Number(button.value)===style));
      $('handName').textContent=Language.text(BellClock.names[style]);BellClock.draw($('handPreview'),style,time);
    }
    BellClock.names.forEach((name,i)=>{
      const b=document.createElement('button'),canvas=document.createElement('canvas'),span=document.createElement('span');
      canvas.width=96;canvas.height=96;const c=canvas.getContext('2d');c.fillStyle='#eef3f6';c.beginPath();c.arc(48,48,46,0,2*Math.PI);c.fill();c.fillStyle='black';
      const buffer=document.createElement('canvas');buffer.width=1680;buffer.height=864;BellClock.draw(buffer,i,new Date(2000,0,1,10,10));
      c.drawImage(buffer,610,200,460,460,2,2,92,92);buffer.width=buffer.height=0;
      b.value=i;span.textContent=Language.text(name);b.append(canvas,span);b.onclick=()=>{style=i;mark('handsPanel');drawHands();};$('handGallery').append(b);
    });
    document.addEventListener('app-language',()=>{
      for(const b of $('handGallery').children)b.querySelector('span').textContent=Language.text(BellClock.names[b.value]);
      if(loaded.has('handsPanel'))$('handName').textContent=Language.text(BellClock.names[style]);
      for(const input of document.querySelectorAll('#groupRows input[data-caption],#randomRows input[data-caption]')){
        const slot=input.dataset.key==='folder'?' '+input.closest('tr').dataset.slot:'';
        input.setAttribute('aria-label',Language.text(input.dataset.caption)+slot);
      }
      for(const label of $('randomRows').querySelectorAll('[data-caption]:not(input)'))label.textContent=Language.text(label.dataset.caption);
      if(selection.has('randomRows'))pick(selection.get('randomRows'));
      if(active==='randomPanel')showPoolStorage();
      if(dirty.size)$('pendingChanges').textContent=Language.text('Changes remain pending until Save.');
      if(silenceRules.length){
        silenceRules.forEach((rule,i)=>$('silenceWindow').options[i].textContent=Language.text('Silence period')+' '+rule.id+' — '+(rule.label.trim()||Language.text('Not in use')));
        captureSilence();
      }
    });
    for(const panel of editable){
      $(panel).addEventListener('input',e=>{
        if(e.target.closest('#reportPreview')||e.target.id==='silenceWindow'||e.target.type==='file')return;
        if(panel==='randomPanel'){
          message('');
          if(e.target.dataset.key==='folder'){
            const row=e.target.closest('tr');pick(row);
            if(row.dataset.slot==='1')$('fallbackFolder').value=e.target.value;
          }
        }
        if(e.target.id==='fallbackFolder'&&loaded.has('randomPanel')){
          const row=$('randomRows').rows[0];row.querySelector('[data-key=folder]').value=e.target.value;
          row.querySelector('.poolReady').textContent=api.poolKeys(e.target.value.trim()).length;
        }
        if(panel==='reportsPanel'){
          if(e.target.closest('#emailSenderPage')){if(e.target.id!=='sender_owner_key')senderDirty=true;return;}
          if(['emailTestSource','emailTestKind'].includes(e.target.id))return;
        }
        if(panel==='silencePanel')captureSilence();
        mark(panel);
      });
    }
    $('silenceWindow').onchange=()=>{const id=Number($('silenceWindow').value);captureSilence();silenceIndex=silenceRules.findIndex(rule=>rule.id===id);showSilence();};
    for(const button of $('silenceEditor').querySelectorAll('[data-silence-day]'))button.onclick=()=>{
      button.setAttribute('aria-pressed',String(button.getAttribute('aria-pressed')!=='true'));captureSilence();mark('silencePanel');
    };
    $('poolFolder').onchange=$('poolFiles').onchange=e=>{
      const files=Array.from(e.target.files);e.target.value='';if(!files.length||!browseRow||locked)return;
      if(e.target.id==='poolFolder'&&!files.some(file=>file.webkitRelativePath)){
        message('The browser returned individual files instead of a folder. No recordings were changed.',true);return;
      }
      const mp3s=files.filter(file=>/\.mp3$/i.test(file.name));
      if(!mp3s.length){message('No MP3 files were found in that selection.',true);return;}
      const empty=mp3s.find(file=>!file.size);
      if(empty){message(empty.name+' — '+Language.text('Choose an MP3 recording.'),true);return;}
      const pending=pendingFiles.get(browseRow)||[];
      const combined=new Map([...pending,...mp3s].map(file=>[JSON.stringify([file.webkitRelativePath||file.name,file.size,file.lastModified]),file]));
      pendingFiles.set(browseRow,[...combined.values()]);
      const name=browseRow.querySelector('[data-key=folder]');
      if(!name.value.trim())name.value=mp3s[0].webkitRelativePath?.split('/')[0]||Language.text('Slot')+' '+browseRow.dataset.slot;
      if(browseRow.dataset.slot==='1')$('fallbackFolder').value=name.value;
      browseRow.querySelector('.poolReplace').hidden=false;
      message('');
      pick(browseRow);mark('randomPanel');showPoolStorage();
    };
    $('addGenerator').addEventListener('click',event=>{
      if(!dirty.has('randomPanel'))return;
      event.stopImmediatePropagation();message('Changes remain pending until Save.',true);$('saveAdmin').focus();
    },true);
    $('addGroup').onclick=()=>{const r=groupRow();r.querySelector('input').focus();pick(r);mark('groupsPanel');};
    $('deleteGroup').onclick=()=>{
      const r=selection.get('groupRows');if(!r||!confirm(Language.text('Delete the selected group? Playlist songs are retained.')))return;
      r.remove();selection.delete('groupRows');if($('groupRows').rows.length)pick($('groupRows').rows[0]);mark('groupsPanel');
    };
    $('clearRule').onclick=()=>{
      const rule=silenceRules[silenceIndex];if(!rule)return;
      Object.assign(rule,{label:'Silence Window '+rule.id,enabled:false,start:'',end:'',days:weekdays.map(()=>false)});showSilence();
      mark('silencePanel');
    };
    for(const b of $('gridNav').querySelectorAll('[data-move]'))b.onclick=()=>{
      const body=$(grids[active]),rows=Array.from(body.rows),i=rows.indexOf(selection.get(body.id));
      const at={first:0,previous:Math.max(0,i-1),next:Math.min(rows.length-1,i+1),last:rows.length-1}[b.dataset.move];
      if(rows[at]){pick(rows[at]);rows[at].scrollIntoView({block:'nearest'});}
    };
    $('calcGroups').onclick=()=>{
      const shell={groups:Array.from($('groupRows').rows,r=>({name:val(r,'name')})),songs:[]};
      ChurchCalendar.recalculateGroups(shell,new Date()).groups.forEach((g,i)=>{
        if(g.start){const row=$('groupRows').rows[i];row.querySelector('[data-key=start]').value=g.start;row.querySelector('[data-key=end]').value=g.end;}
      });mark('groupsPanel');
    };
    $('clearFuneral').onclick=()=>{for(const k of dates.filter(d=>d.startsWith('other_')))$(k).value='';mark('systemPanel');};
    $('calcHoly').onclick=()=>{const s=ChurchCalendar.holyDates({},new Date());for(const k of dates)if(s[k])$(k).value=s[k];mark('systemPanel');};
    $('saveAdmin').onclick=()=>commit();
    $('cancelAdmin').onclick=()=>{if(senderBusy)return;begin();open(active);if(active==='reportsPanel')showEmailPage('home');message('Changes cancelled.');};
    function openReport(){ $('reportPreview').open=true;refreshReport(); }
    $('previewReport').onclick=openReport;
    $('reportPreview').ontoggle=()=>{if($('reportPreview').open)refreshReport();};
    $('openReportTab').addEventListener('click',()=>setTimeout(openReport,0));
    async function sendTest(morning){
      const source=$('emailTestSource').value;
      if(!await commit())return;
      try{
        const m=api.plan().mail||{};
        if(!Number(m.email_enabled))throw Error('Enable email before sending a test.');
        const destination=source==='alerts'?m.email_recipients:source==='morning'?m.morning_report_recipients:source==='custom'?m.test_recipient:
          morning?m.morning_report_recipients:m.test_recipient||m.email_recipients||m.morning_report_recipients;
        const addresses=addressList(destination);
        if(!addresses.length)throw Error('Enter the recipient for this test.');
        if(!confirm(Language.text(morning?'Send the morning report as email text to {recipients}?':'Send a test message to {recipients}?',{recipients:addresses.join(', ')})))return;
        if(morning)await api.email.report(true,destination);else await api.email.test(destination);
      }catch(error){message(error.message);}
    }
    $('emailFields').oninput=()=>{$('composeInfo').textContent='';};
    $('testEmail').onclick=()=>sendTest($('emailTestKind').value==='morning');$('testMorning').onclick=()=>sendTest(true);
    $('mailReport').onclick=async()=>{
      if(!await commit())return;
      try{
        const mail=api.plan().mail||{},to=CarillonEmail.recipients(mail.morning_report_recipients||mail.test_recipient);
        if(!confirm(Language.text('Send the daily report as email text to {recipients}?',{recipients:to.join(', ')})))return;
        await api.email.report();
      }catch(error){message(error.message);}
    };
    $('retryEmail').onclick=()=>api.email.retry().catch(error=>message(error.message));
    function lock(value){
      locked=value;
      for(const id of ['systemFields','emailFields','groupRows','randomRows','silenceEditor','handGallery','gridNav']){
        for(const e of $(id).querySelectorAll('input,button,select,textarea'))if(!e.closest('#reportPreview'))e.disabled=locked||senderBusy&&!!e.closest('#emailSenderPage');
      }
      for(const e of $('reportsPanel').querySelectorAll('[data-email-open],[data-email-back]'))e.disabled=false;
      $('previewReport').disabled=false;
      $('sender_password').disabled=locked||senderBusy||!$('sender_replace_password').checked;
      emailWizard.lock(locked);
      for(const id of ['saveAdmin','cancelAdmin','calcGroups','addGenerator'])$(id).disabled=locked;
    }
    function prepareFontCheck(){
      for(const panel of editable)if(!loaded.has(panel)){load(panel);loaded.add(panel);}
    }
    function open(panel){
      if(panel!=='reportsPanel'){$('sender_owner_key').value='';$('sender_password').value='';}
      active=panel;const isAdmin=!!$('tab-'+panel);
      $('saveAdmin').hidden=$('cancelAdmin').hidden=!isAdmin;
      $('gridNav').hidden=!grids[panel];$('addGroup').hidden=$('deleteGroup').hidden=panel!=='groupsPanel';$('clearRule').hidden=panel!=='silencePanel';
      if(editable.includes(panel)&&!loaded.has(panel)){load(panel);loaded.add(panel);}
      if(panel==='randomPanel'){
        showPoolStorage();
        const row=selection.get('randomRows');pick(row);row.scrollIntoView({block:'nearest'});
      }
      if(panel==='reportsPanel')showEmailPage(emailPage);
      lock(locked);
    }
    return {open,begin,lock,prepareFontCheck,pending:()=>dirty.size>0||senderDirty||senderBusy||emailWizard.busy(),emailBusy:()=>senderBusy||emailWizard.busy(),canNavigate,canClose};
  }
  return {init};
})();

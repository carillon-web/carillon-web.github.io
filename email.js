'use strict';
const CarillonEmail=(()=>{
  const unchanged=Symbol('unchanged');
  const jobLabels={test:'Test message',report:'Daily report','morning-test':'Morning report test',morning:'Morning report',alert:'System alert'};
  const addresses=value=>{
    const result=[],seen=new Set();
    for(const part of String(value||'').split(';').map(v=>v.trim()).filter(Boolean)){
      const named=part.includes('<')||part.includes('>');
      const match=named?/^(?:"[^"\r\n]*"|[^<>\r\n]*)<([^<>\r\n]+)>$/.exec(part):null;
      if(named&&!match)throw Error('Use Name <email@example.com> with a semicolon between people, or complete email addresses separated by commas.');
      for(const address of (named?[match[1]]:part.split(',')).map(v=>v.trim()).filter(Boolean)){
        const key=address.toLowerCase();
        if(!seen.has(key)){seen.add(key);result.push(address);}
      }
    }
    return result;
  };
  function settings(mail){
    let url;try{url=new URL(mail.gateway_url||'');}catch(error){throw Error('Enter the HTTPS sending gateway URL before enabling email.');}
    if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw Error('Enter the HTTPS sending gateway URL without a password or query string.');
    if(String(mail.gateway_key||'').length<32)throw Error('Paste the gateway access key from your private email setup record (at least 32 characters). The sending account is configured in the email service.');
    return {url:url.href.replace(/\/$/,'')+'/send',key:mail.gateway_key};
  }
  function recipients(value){
    const list=addresses(value);
    if(!list.length||list.length>20||list.some(v=>!/^([^\s@<>?,;&:#]+)@([^\s@<>?,;&:#]+)\.[^\s@<>?,;&:#]+$/.test(v)))throw Error('Enter complete recipient email addresses, separated by commas or semicolons.');
    return list;
  }
  function init(api){
    let working=false,checkingEmail=false,lastTick=-Infinity;
    let lastDeliveryMessage,lastConnection,lastSetupConnected,lastRecentRows;
    const message=text=>{if(text!==lastDeliveryMessage){document.getElementById('emailDeliveryStatus').textContent=text;lastDeliveryMessage=text;}};
    document.addEventListener('app-language',()=>{
      lastSetupConnected=undefined;
      if(api.emailDatabase()&&api.plan())show().catch(error=>message(Language.text(error.message)));
    });
    function update(change,write=true,expectedRevision=null){
      return new Promise((resolve,reject)=>{
        const database=api.emailDatabase();
        if(!database){reject(Error('Open a database before sending email.'));return;}
        const transaction=database.transaction('profile',write?'readwrite':'readonly'),store=transaction.objectStore('profile');
        let conflict;
        if(expectedRevision!==null){
          const current=store.get('current');
          current.onsuccess=()=>{
            if((current.result?.revision||0)!==expectedRevision){
              conflict=Error('The schedule changed in another window. Reopen this page before sending email.');
              transaction.abort();
            }
          };
        }
        const request=store.get('emailDelivery');let result;
        request.onsuccess=()=>{
          try{
            const state=request.result||{installation:crypto.randomUUID(),jobs:[],notice:'No email has been sent from this database.'};
            let labelsChanged=false;
            for(const job of state.jobs)if(!job.label){
              job.label=job.kind==='alert'&&/(?:^|\r?\n)Silence started: /.test(job.text||'')?'Silence started':
                job.kind==='alert'&&/(?:^|\r?\n)Silence ended; previous manual mute restored(?:\r?\n|$)/.test(job.text||'')?'Silence ended':
                jobLabels[job.kind]||'Email message';
              labelsChanged=true;
            }
            let coalesced=false;
            if(write&&!state.alertQueueCoalesced){
              // Keep the first pending alert for each unresolved problem when upgrading.
              // Already-sent and uncertain outcomes are never changed by this migration.
              const now=Date.now(),active=Array.isArray(state.activeAlerts)?state.activeAlerts:[];
              const pending=state.jobs.filter(job=>job.kind==='alert'&&!job.silenceTransition&&job.status==='queued'&&typeof job.text==='string'&&now-job.createdAt<=7*86400000)
                .sort((a,b)=>Number((b.leaseUntil||0)>now)-Number((a.leaseUntil||0)>now)||Number(b.attempts>0)-Number(a.attempts>0)||a.createdAt-b.createdAt);
              let suppressed=0;
              for(const job of pending){
                const body=job.text.replace(/^[^\r\n]*(?:\r\n|\r|\n)(?:\r\n|\r|\n)/,'');
                const key=job.alertKey||(/Add MP3s to the active Random music collection\./i.test(body)?'random-music':body);
                if(!key||key.length>512)continue;
                job.alertKey=key;
                const previous=active.find(condition=>condition.key===key);
                if((previous&&previous.messageId!==job.id)||(!previous&&active.length>=100)){
                  if((job.leaseUntil||0)>now)job.suppressAfterLease=true;
                  else job.status='suppressed';
                  suppressed++;
                }else if(!previous)active.push({key,at:job.createdAt,messageId:job.id});
              }
              state.activeAlerts=active;state.alertQueueCoalesced=true;coalesced=true;
              if(suppressed)state.notice='Suppressed '+suppressed+' duplicate pending alert emails. The first alert for each problem is kept.';
            }
            result=change(state);
            if(write&&(result!==unchanged||coalesced||labelsChanged))store.put(state,'emailDelivery');
            if(result===unchanged)result=undefined;
          }catch(error){transaction.abort();reject(error);}
        };
        transaction.oncomplete=()=>resolve(result);
        transaction.onabort=()=>reject(conflict||transaction.error||Error('Unable to save pending email on this Windows computer.'));
      });
    }
    async function show(){
      const mail=api.plan()?.mail||{};
      let connection,transport;
      try{transport=settings(mail);connection=Language.text('Email connection saved.')+(Number(mail.email_enabled)?'':' '+Language.text('Email is off.'));}
      catch(error){connection=Language.text('Setup required. Choose Set up email to connect this Windows computer.');}
      const connectionStatus=document.getElementById('emailConnectionStatus');
      if(connectionStatus&&connection!==lastConnection){connectionStatus.textContent=connection;lastConnection=connection;}
      const setupButton=document.getElementById('emailOpenSetup');
      if(setupButton&&!!transport!==lastSetupConnected){
        (setupButton.querySelector('strong')||setupButton).textContent=Language.text(transport?'Email connected':'Set up email');
        const hint=setupButton.querySelector('span');if(hint)hint.textContent=Language.text(transport?'View or change this Windows computer’s saved service connection.':'Connect this Windows computer to the sending service.');
        lastSetupConnected=!!transport;
      }
      const state=await update(state=>({notice:state.notice,pending:state.jobs.filter(job=>job.status==='queued').length,
        uncertain:state.jobs.filter(job=>job.status==='unknown').length,failed:state.jobs.filter(job=>job.status==='failed').length,
        suppressed:state.jobs.filter(job=>job.status==='suppressed').length,
        recent:[...state.jobs].reverse().sort((a,b)=>b.createdAt-a.createdAt).slice(0,5),
        morning:state.morningStatus?.date===BellSchedule.dateKey(new Date())?state.morningStatus.detail:''}),false).catch(error=>{lastDeliveryMessage=undefined;throw error;});
      // Keep the original delivery records intact when switching languages.
      const notice=state.notice||'',morning=state.morning||'';
      const accepted=/^The mail server accepted the email at (.+)\.$/.exec(notice);
      const suppressed=/^Suppressed (\d+) duplicate pending alert emails\. The first alert for each problem is kept\.$/.exec(notice);
      const setup=/^(Silence email is waiting for valid Alert recipients\.|Silence notice saved; email settings need attention:) (.+)$/.exec(notice);
      const retry=/^(.+) Email remains saved for retry\.$/.exec(notice);
      const scheduled=/^Morning report is scheduled for (\d\d:\d\d) local time\.$/.exec(morning);
      const rejected=/^Morning report was rejected \(HTTP (\d+)\)\. Check email delivery settings\.$/.exec(morning);
      const issue=/^Morning report needs attention: (.+)$/.exec(morning);
      message([
        accepted?Language.text('The mail server accepted the email at {time}.',{time:accepted[1]}):
          suppressed?Language.text('Suppressed {count} duplicate pending alert emails. The first alert for each problem is kept.',{count:suppressed[1]}):
          setup?Language.text(setup[1])+' '+Language.text(setup[2]):
          retry?Language.text(retry[1])+' '+Language.text('Email remains saved for retry.'):Language.text(notice),
        state.pending&&Language.text('{count} pending.',{count:state.pending}),
        state.failed&&Language.text('{count} failed.',{count:state.failed}),
        state.uncertain&&Language.text('{count} uncertain; check the sender’s Sent Mail before resending.',{count:state.uncertain}),
        state.suppressed&&Language.text('{count} duplicate alerts suppressed.',{count:state.suppressed}),
        scheduled?Language.text('Morning report is scheduled for {time} local time.',{time:scheduled[1]}):
          rejected?Language.text('Morning report was rejected (HTTP {code}). Check email delivery settings.',{code:rejected[1]}):
          issue?Language.text('Morning report needs attention:')+' '+Language.text(issue[1]):Language.text(morning)
      ].filter(Boolean).join(' '));
      const list=document.getElementById('emailDeliveryList');
      if(list){
        const rows=[];
        for(const job of state.recent){
          let status=job.status==='sent'?'Accepted by mail server':job.status==='unknown'?'Uncertain; check Sent Mail before sending another copy':
            job.status==='failed'?'Failed':job.status==='suppressed'?'Duplicate suppressed':'Pending';
          if(job.status==='queued')status=!Number(mail.email_enabled)?'Pending; email is off':!navigator.onLine?'Pending; Windows computer is offline':
            !transport||job.awaitingSilenceSettings?'Pending; check email setup':job.endpoint!==transport.url?'Pending; saved for the previous connection':
            job.leaseUntil>Date.now()?'Sending':job.attempts>0?'Waiting to retry':'Pending';
          rows.push(Language.text(job.label)+' — '+new Date(job.createdAt).toLocaleString(Language.snapshot().locale)+' — '+Language.text(status));
        }
        if(!rows.length)rows.push(Language.text('No email messages are recorded for this database yet.'));
        const signature=JSON.stringify(rows);
        if(signature!==lastRecentRows){
          list.replaceChildren();
          for(const text of rows){const row=document.createElement('li');row.textContent=text;list.append(row);}
          lastRecentRows=signature;
        }
      }
    }
    async function enqueue(kind,to,subject,text,morningDate,expectedRevision=api.emailRevision(),conditionKey=''){
      if(expectedRevision!==api.emailRevision())throw Error('Email settings changed while the report was being prepared. Send a fresh report.');
      const mail=api.plan().mail||{};
      if(!Number(mail.email_enabled))throw Error('Enable email before sending.');
      const transport=settings(mail),destinations=recipients(to);
      if(new TextEncoder().encode(text).length>2*1024*1024)throw Error('The report exceeds the 2 MiB email-body limit. Nothing was sent.');
      const now=Date.now();
      const queued=await update(state=>{
        const activeAlerts=Array.isArray(state.activeAlerts)?state.activeAlerts:[];
        if(conditionKey&&activeAlerts.some(condition=>condition.key===conditionKey))return unchanged;
        if(conditionKey&&activeAlerts.length>=100)throw Error('There are too many unresolved alert conditions. Check the activity log and resolve the failures before adding more alert email.');
        const id=morningDate?state.installation+':morning:'+morningDate:crypto.randomUUID();
        if(state.jobs.some(job=>job.id===id)||morningDate&&state.lastMorning===morningDate)return unchanged;
        state.jobs=state.jobs.filter(job=>job.status==='queued'||now-job.createdAt<7*86400000);
        if(state.jobs.filter(job=>job.status==='queued').length>=30)throw Error('The email queue is full. Check delivery before adding more reports.');
        state.jobs.push({id,kind,label:jobLabels[kind]||'Email message',to:destinations,subject,text,endpoint:transport.url,createdAt:now,status:'queued',attempts:0,nextAttempt:0});
        if(conditionKey)state.jobs[state.jobs.length-1].alertKey=conditionKey;
        if(conditionKey)state.activeAlerts=[...activeAlerts,{key:conditionKey,at:now,messageId:id}];
        if(morningDate){
          state.lastMorning=morningDate;
          state.jobs[state.jobs.length-1].morningDate=morningDate;
          const detail='Morning report queued for automatic delivery.';
          state.jobs[state.jobs.length-1].morningDetail=detail;
          const previous=state.morningStatus,notices=previous?.date===morningDate?previous.notices||[previous.detail]:[];
          state.morningStatus={date:morningDate,status:'queued',detail,notices:[...new Set([...notices,detail])].slice(-30)};
        }
        state.notice='Email saved for automatic delivery.';
        return true;
      },true,expectedRevision);
      if(queued){if(morningDate)api.emailNotice?.('Morning report queued for automatic delivery.');await show();await flush();}
      return queued===true;
    }
    async function flush(){
      if(working||!navigator.onLine||!api.plan())return;
      const revision=api.emailRevision(),mail=api.plan().mail||{};
      if(!Number(mail.email_enabled))return;
      let transport;try{transport=settings(mail);}catch(error){message(Language.text(error.message));return;}
      working=true;
      try{
        const now=Date.now(),expiredNotices=[];
        const job=await update(state=>{
          let changed=false;
          for(const item of state.jobs){
            if(item.status==='queued'&&item.suppressAfterLease&&(!item.leaseUntil||item.leaseUntil<=now)){item.status='suppressed';state.notice='Duplicate pending alert emails were suppressed.';changed=true;}
            if(item.status==='queued'&&now-item.createdAt>7*86400000){
              item.status='failed';item.deliveryNotice={status:'failed',detail:'Expired after seven days.'};
              expiredNotices.push('Email failed: '+item.subject+' ['+item.label+'; created '+new Date(item.createdAt).toLocaleString(Language.snapshot().locale)+'] (expired after seven days).');
              state.notice='An unsent email expired after seven days. Generate a fresh report.';changed=true;
            }
            if(item.status==='queued'&&item.silenceTransition&&item.awaitingSilenceSettings&&!item.endpoint){
              try{item.to=recipients(mail.email_recipients);item.endpoint=transport.url;delete item.awaitingSilenceSettings;changed=true;}
              catch(error){
                const notice='Silence email is waiting for valid Alert recipients. '+error.message;
                if(state.notice!==notice){state.notice=notice;changed=true;}
              }
            }
          }
          const item=state.jobs.find(item=>item.status==='queued'&&item.endpoint===transport.url&&item.nextAttempt<=now&&(!item.leaseUntil||item.leaseUntil<=now));
          if(!item){
            if(state.jobs.some(item=>item.status==='queued'&&!item.awaitingSilenceSettings&&item.endpoint&&item.endpoint!==transport.url)){
              const notice='Pending email for a previous gateway is held. New email uses the current gateway.';
              if(state.notice!==notice){state.notice=notice;changed=true;}
            }
            return changed?null:unchanged;
          }
          item.leaseUntil=now+90000;item.attempts++;return {...item};
        },true,revision);
        for(const expiredNotice of expiredNotices)api.emailNotice?.(expiredNotice);
        if(!job){await show();return;}
        let outcome='queued',notice='Gateway unavailable; email remains saved for retry.',authRejected=false,responseCode=0;
        const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),45000);
        try{
          const response=await fetch(transport.url,{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',
            headers:{'Content-Type':'application/json',Authorization:'Bearer '+transport.key},signal:controller.signal,
            body:JSON.stringify({id:job.id,kind:job.kind,createdAt:job.createdAt,to:job.to,subject:job.subject,text:job.text})});
          responseCode=response.status;
          const result=await response.json();
          if(response.ok&&result.id===job.id&&result.status==='sent'){
            outcome='sent';notice='The mail server accepted the email at '+new Date().toLocaleString(Language.snapshot().locale)+'.';
          }else if(result.id===job.id&&result.status==='unknown'){
            outcome='unknown';notice='Mail-server acceptance is uncertain. Check Sent Mail before sending another copy; automatic retry is stopped for this message.';
          }else if(response.status>=400&&response.status<500&&![408,425,429].includes(response.status)){
            outcome='failed';notice=result.message||'Gateway rejected this email. Check email settings.';
            authRejected=job.kind==='morning'&&[401,403].includes(response.status);
          }else if(result.status==='retry'&&result.message){
            notice=result.message+' Email remains saved for retry.';
          }
        }catch(error){/* Keep the same message ID when a reply is lost; the gateway checks for duplicates. */}
        finally{clearTimeout(timeout);}
        const deliveryNotices=await update(state=>{
          const noticesToLog=[];
          const item=state.jobs.find(item=>item.id===job.id);
          if(item){
            if(item.deliveryNotice?.status!==outcome||item.deliveryNotice?.detail!==notice){
              const label=outcome==='sent'?'Email sent: ':outcome==='unknown'?'Email acceptance uncertain: ':outcome==='failed'?'Email failed: ':'Email waiting to retry: ';
              noticesToLog.push(label+job.subject+' ['+job.label+'; created '+new Date(job.createdAt).toLocaleString(Language.snapshot().locale)+']'+
                (outcome==='sent'?'':responseCode?' (HTTP '+responseCode+').':'. Gateway unavailable.'));
              item.deliveryNotice={status:outcome,detail:notice};
            }
            item.status=outcome;if(job.kind==='morning')item.authRejected=authRejected;
            item.leaseUntil=0;item.nextAttempt=Date.now()+Math.min(3600000,30000*2**Math.min(item.attempts-1,7));if(outcome==='sent'||outcome==='unknown')delete item.text;
          }
          state.notice=notice;
          if(job.kind==='morning'){
            const date=job.morningDate||/:(\d{4}-\d{2}-\d{2})$/.exec(job.id)?.[1];
            if(date){
              if(outcome==='sent')state.lastMorningSent=date;
              const detail=outcome==='sent'?'Morning report accepted by mail server.':outcome==='unknown'?
                'Morning report acceptance is uncertain. Check Sent Mail; automatic retry is stopped.':
                outcome==='failed'?'Morning report was rejected (HTTP '+responseCode+'). Check email delivery settings.':'Morning report is waiting to retry. Check its delivery status.';
              if(item)item.morningDetail=detail;
              const previous=state.morningStatus,notices=previous?.date===date?previous.notices||[previous.detail]:[];
              state.morningStatus={date,status:outcome,detail,notices:[...new Set([...notices,detail])].slice(-30)};
              if(!notices.includes(detail))noticesToLog.push(detail);
            }
          }
          return noticesToLog;
        });
        for(const deliveryNotice of deliveryNotices||[])api.emailNotice?.(deliveryNotice);
        await show();
      }finally{working=false;}
    }
    async function report(morning=false,destination){
      const revision=api.emailRevision(),mail=api.plan().mail||{},language=Language.snapshot();
      await enqueue(morning?'morning-test':'report',destination??(mail.morning_report_recipients||mail.test_recipient),
        api.plan().name+' — Westminster Chimes and Carillon Bells — '+language.text(morning?'Morning Health Report':'Daily Report'),
        await SystemReport.text(api,api.reportState(),language),undefined,revision);
    }
    async function test(destination){
      const mail=api.plan().mail||{},language=Language.snapshot();
      await enqueue('test',destination??(mail.test_recipient||mail.email_recipients||mail.morning_report_recipients),
        api.plan().name+' — Westminster Chimes and Carillon Bells — '+language.text('Test Message'),
        language.text('The {app} email sending connection is working.',{app:'Westminster Chimes and Carillon Bells'}));
    }
    async function alert(text,key=text){
      const mail=api.plan()?.mail||{};
      if(!Number(mail.email_enabled)||!mail.email_recipients)return;
      try{
        settings(mail);
        const conditionKey=String(key||text);
        if(conditionKey.length>512)throw Error('The alert condition identifier is too long.');
        const language=Language.snapshot();
        await enqueue('alert',mail.email_recipients,api.plan().name+' — Westminster Chimes and Carillon Bells — '+language.text('System Alert'),
          new Date().toLocaleString(language.locale)+'\n\n'+language.message(text),
          undefined,api.emailRevision(),conditionKey);
      }catch(error){message(Language.text('Alert email could not be queued:')+' '+Language.text(error.message));}
    }
    async function clearAlert(key){
      try{
        await update(state=>{
          if(!Array.isArray(state.activeAlerts)||!state.activeAlerts.some(condition=>condition.key===String(key)))return unchanged;
          state.activeAlerts=state.activeAlerts.filter(condition=>condition.key!==String(key));
        },true,api.emailRevision());
      }catch(error){message(Language.text('Alert recovery state could not be saved:')+' '+Language.text(error.message));}
    }
    async function silenceTransition({reasons,key,until,at}){
      if(!api.emailEnabled()||!api.plan())return null;
      const labels=[...new Set(reasons.map(reason=>String(reason).trim()).filter(Boolean))];
      const current={reasons:labels.join('; '),key:String(key||''),until:Number(until)||0,at:Number(at)};
      if(!Number.isFinite(current.at))throw Error('The silence observation time is invalid.');
      const revision=api.emailRevision(),mail=api.plan().mail||{},language=Language.snapshot();
      const notice=await update(state=>{
        const previous=state.silenceObservation;
        if(previous&&previous.reasons===current.reasons&&previous.key===current.key&&previous.until===current.until)return unchanged;
        let text=null;
        if(current.reasons){
          if(!previous||previous.reasons!==current.reasons||previous.key!==current.key&&previous.until<=current.at)
            text='Silence started: '+current.reasons;
        }else if(previous?.reasons)text='Silence ended; previous manual mute restored';
        if(text&&Number(mail.email_enabled)&&mail.email_recipients){
          let transport,to,configurationError;
          try{transport=settings(mail);to=recipients(mail.email_recipients);}
          catch(error){configurationError=error.message;}
          const now=Date.now();
          state.jobs=state.jobs.filter(job=>job.status==='queued'||now-job.createdAt<7*86400000);
          if(state.jobs.filter(job=>job.status==='queued').length>=30)throw Error('The email queue is full. Check delivery before adding more reports.');
          const body='Westminster Chimes and Carillon Bells\n'+api.plan().name+'\n'+new Date(current.at).toLocaleString(language.locale)+'\n\n'+language.message(text);
          if(new TextEncoder().encode(body).length>2*1024*1024)throw Error('The silence notice exceeds the email-body limit. Nothing was sent.');
          state.jobs.push({id:crypto.randomUUID(),kind:'alert',label:current.reasons?'Silence started':'Silence ended',silenceTransition:true,to:configurationError?[]:to,
            subject:'Westminster Chimes and Carillon Bells - '+language.text('System Alert'),text:body,endpoint:configurationError?'':transport.url,
            createdAt:current.at,status:'queued',attempts:0,nextAttempt:0});
          if(configurationError)state.jobs[state.jobs.length-1].awaitingSilenceSettings=true;
          state.notice=configurationError?'Silence notice saved; email settings need attention: '+configurationError:'Silence notice saved for automatic delivery.';
        }
        state.silenceObservation=current;
        return text;
      },true,revision);
      if(notice)show().then(flush).catch(error=>message(Language.text('Silence email delivery needs attention:')+' '+Language.text(error.message)));
      return notice||null;
    }
    async function tick(now=new Date()){
      const elapsed=performance.now();
      if(checkingEmail||!api.emailEnabled()||!api.plan()||elapsed-lastTick<15000)return;
      lastTick=elapsed;
      // A slow database or delivery can outlast the polling interval.
      checkingEmail=true;
      try{
        const date=BellSchedule.dateKey(now);
        let status='waiting',detail='',diagnosticNotice;
        try{
          const revision=api.emailRevision(),mail=api.plan().mail||{},rawTime=String(mail.morning_time??'05:00').trim();
          const validTime=/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(rawTime),time=validTime?validTime[1]+':'+validTime[2]:'';
          if(!Number(mail.email_enabled)){status='disabled';detail='Morning report is disabled because email is off.';}
          else if(!rawTime){status='disabled';detail='Automatic morning reports are disabled because the morning time is blank.';}
          else if(!validTime){status='invalid-time';detail='Morning report was not queued: enter a valid morning time.';}
          else{
            const current=String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');
            if(current<time)detail='Morning report is scheduled for '+time+' local time.';
            else{
              const saved=await update(state=>({job:state.jobs.find(job=>job.id===state.installation+':morning:'+date),
                queued:state.lastMorning===date,sent:state.lastMorningSent===date}),false);
              if(saved.job){
                status=saved.job.status;
                detail=saved.job.morningDetail||(status==='sent'?'Morning report accepted by mail server.':status==='unknown'?
                  'Morning report acceptance is uncertain. Check Sent Mail; automatic retry is stopped.':
                  status==='failed'?'Morning report failed. Check its delivery status and correct the problem before retrying.':'Morning report queued for automatic delivery.');
                if(status==='queued'&&saved.job.endpoint&&saved.job.endpoint!==settings(mail).url){
                  status='held';detail='Morning report is held for its original gateway. It will not be redirected automatically.';
                }
                if(saved.job.status==='failed'&&saved.job.authRejected&&saved.job.nextAttempt<=Date.now()&&Date.now()-saved.job.createdAt<=7*86400000&&saved.job.endpoint===settings(mail).url){
                  await update(state=>{
                    const job=state.jobs.find(item=>item.id===saved.job.id);
                    if(job?.status==='failed'&&job.authRejected){job.status='queued';job.authRejected=false;}
                  },true,revision);
                  status='queued';detail='Morning report is retrying its original message after authentication was rejected.';
                }
              }else if(saved.sent){status='sent';detail='Morning report accepted by mail server.';}
              else if(saved.queued){status='orphaned';detail='A morning report was recorded as queued, but its message record is unavailable. Check Sent Mail before preparing another copy.';}
              else if(!String(mail.morning_report_recipients||'').trim()){status='missing-recipients';detail='Morning report was not queued: enter Morning report recipients and save.';}
              else{
                settings(mail);recipients(mail.morning_report_recipients);
                const language=Language.snapshot();
                await enqueue('morning',mail.morning_report_recipients,api.plan().name+' — Westminster Chimes and Carillon Bells — '+language.text('Morning Health Report'),
                  await SystemReport.text(api,api.reportState(),language),date,revision);
              }
            }
          }
        }catch(error){status='needs-attention';detail='Morning report needs attention: '+error.message;}
        try{
          if(detail){
            diagnosticNotice=await update(state=>{
              const previous=state.morningStatus,notices=previous?.date===date?previous.notices||[previous.detail]:[];
              if(previous?.date===date&&previous.status===status&&previous.detail===detail&&notices.includes(detail))return unchanged;
              state.morningStatus={date,status,detail,notices:[...new Set([...notices,detail])].slice(-30)};
              return notices.includes(detail)?null:detail;
            },true,api.emailRevision());
            if(diagnosticNotice)api.emailNotice?.(diagnosticNotice);
          }
        }catch(error){message(Language.text('Morning report status could not be saved:')+' '+Language.text(error.message));}
        try{await flush();await show();}
        catch(error){message(Language.text('Email delivery needs attention:')+' '+Language.text(error.message));}
      }finally{checkingEmail=false;}
    }
    async function retry(){
      await update(state=>{for(const job of state.jobs)if(['failed','queued'].includes(job.status)&&(!job.leaseUntil||job.leaseUntil<=Date.now())){job.status='queued';job.nextAttempt=0;job.leaseUntil=0;}state.notice='Retry requested. Uncertain messages will not be resent automatically.';});
      await flush();await show();
    }
    return {test,report,alert,clearAlert,silenceTransition,tick,show,retry};
  }
  return {init,settings,recipients};
})();

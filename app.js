'use strict';
(async () => {
  await Language.ready;
  const $ = id => document.getElementById(id);
  const S = BellSchedule, player=$('player'), starter='@starter';
  let db, plan, revision=0, media=new Map(), ambiguous=new Set(), activeUrl='';
  let conflictingPaths=new Set();
  let armed=false, busy=false, generation=0, repeats=0, activeSong='', day='', events=[], cursor=0, todayEventCount=0;
  let silencePeriods=[],appliedSilence='',silenceSignature=null,silenceNoticePending=false,silenceRetryAfter=0;
  let previous=Date.now(), previousTick=performance.now(), lastSecond='',initializing=true;
  let clockLanguage,clockDate,clockTime,clockOffset,uptimeUnits,uptimeDay,uptimePrefix;
  let lastSilenceSource=null,lastNextSource=null,lastLibraryCountSource=null;
  let backgroundSinceTick=document.hidden;
  let scheduleAlarm=null,screenLock=null,requestingLock=false;
  let scheduleViewRows=[],scheduleRenderedView=null,scheduleRenderedRows=null;
  const checkMode = new URLSearchParams(location.search).get('check')==='overnight';
  // Safari can identify an iPad as a Mac when requesting desktop sites.
  const ipadLayout=!checkMode && (/\biPad\b/.test(navigator.userAgent)||navigator.platform==='iPad'||
    (navigator.maxTouchPoints>1 && (navigator.platform==='MacIntel'||/Macintosh/.test(navigator.userAgent))));
  if(ipadLayout)document.documentElement.classList.add('ipad-layout');
  const observations = new Map();
  let activeEvent=null, startingCheck=false, checkReady=false, gapCount=0;
  function showResults(){
    if(!checkMode||!plan||!plan.checkpoints)return;
    const result=Overnight.describe(plan,observations,armed);
    $('checkSummary').textContent=result.summary+' '+Language.text('{number} timer interruptions detected.',{number:gapCount});
    $('runCheck').textContent=Language.text('Start a new check and replace these results');
    $('checkResults').replaceChildren(...result.messages.map(text=>item(text)));
  }
  function noteEvent(event,patch){
    if(!event || !checkMode)return;
    const tx=db.transaction('played','readwrite'),store=tx.objectStore('played');
    const request=store.get(event.id);
    let updated;
    request.onsuccess=()=>{
      if(!request.result || request.result.revision!==revision)return;
      updated={...request.result,...patch};
      store.put(updated,event.id);
    };
    tx.oncomplete=()=>{if(updated){observations.set(event.at,updated);showResults();}};
    tx.onabort=()=>{stop('Unable to save test results. Check stopped.');};
  }
  const fresh = name=>({name,songs:[],rules:[],windows:[]});
  const title = path=>path===starter?'Starter chime':S.title(path);
  const filename = path=>path.replace(/\\/g,'/').split('/').pop().toLowerCase();
  let lastStatus='Ready',statusValues,offlineLabel='Preparing offline access…';
  function status(s,values){
    lastStatus=s;statusValues=values;
    $('state').textContent=values?Language.text(s,values):Language.snapshot().message(s);
    if(checkMode)$('checkState').textContent=$('state').textContent;
  }
  function report(s){status(s);}
  function item(text,at){
    const li=document.createElement('li');
    if(at!==undefined){
      li.dataset.at=String(at);
      li.originalEntry=text;
      li.textContent=Language.snapshot().entry(text,at);
    }else li.textContent=text;
    return li;
  }

  let catalog,dbId=ChurchStore.original,importPreview=null,lastPlayback=null,emailConnection;
  const savedAudio=new Map(),loadingAudio=new WeakMap();
  const maxCachedBytes=32*1024*1024;
  function read(store,key){
    return new Promise((ok,no)=>{
      const req=db.transaction(store).objectStore(store).get(key);
      req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);
    });
  }
  async function save(next,replace=false,administrationEntry='',pools=[],locked=false){
    // Serialize folder imports across tabs. Regular playback and edits still
    // use the existing revision check.
    if(pools.length&&!locked&&navigator.locks){
      return navigator.locks.request('random-music:'+db.name,()=>save(next,replace,administrationEntry,pools,true));
    }
    const imports=new Map(),removals=new Set(),staged=new Set(),obsolete=new Set();
    const connection=!checkMode&&next.mail?{gateway_url:String(next.mail.gateway_url||'').trim(),gateway_key:String(next.mail.gateway_key||'').trim()}:null;
    const connectionChanged=connection&&JSON.stringify(connection)!==JSON.stringify(emailConnection||{gateway_url:'',gateway_key:''});
    const pendingConnection=connectionChanged?{value:connection,previous:emailConnection??null}:null;
    try{
      if(pools.length){
        const previous=await ChurchStore.info(db);
        if(((await read('profile','current'))?.revision||0)!==revision)
          throw Error('This schedule changed in another window. Reopen this page before editing.');
        const existing=await new Promise((resolve,reject)=>{
          const range=IDBKeyRange.bound(['pool-audio',''],['pool-audio',[]]);
          const request=db.transaction('profile').objectStore('profile').getAllKeys(range);
          request.onsuccess=()=>resolve(new Set(request.result.map(key=>key[1])));
          request.onerror=()=>reject(request.error);
        });
        const byHash=new Map();
        for(const {contentId} of previous)if(contentId&&existing.has(contentId)){
          byHash.set(contentId.split(':')[0],contentId);
          existing.delete(contentId);
        }
        // A crash may have left unlinked recordings. Only the sole writer
        // can safely reclaim these, and only in this database.
        if(locked&&existing.size)await ChurchStore.write(db,['profile'],tx=>{
          for(const id of existing)tx.objectStore('profile').delete(['pool-audio',id]);
        });
        const total=pools.reduce((n,pool)=>n+pool.files.length,0),batch=new Map();
        let processed=0,batchBytes=0;
        for(const pool of pools){
          const prefix=poolPrefix(pool.folder);
          if(!pool.files.length||!pool.folder.trim())throw Error('Choose an MP3 recording.');
          if(pool.replace)for(const key of poolKeys(pool.folder))if(key.startsWith('pool:'))removals.add(key);
          for(const file of pool.files){
            processed++;
            if(processed===1||processed%5===0||processed===total)
              $('toolsMessage').textContent=Language.text('Saving MP3')+' '+processed+' / '+total;
            const key=prefix+filename(file.name).normalize('NFC');
            if(!file.size||!/\.mp3$/i.test(file.name))throw Error('Choose an MP3 recording.');
            let data;
            try{data=await file.arrayBuffer();}
            catch(error){throw Error(copyFailure(file,error));}
            let bytes=new Uint8Array(data,0,Math.min(8192,data.byteLength));
            if(bytes[0]===73&&bytes[1]===68&&bytes[2]===51){
              const offset=10+bytes.slice(6,10).reduce((n,b)=>128*n+(b&127),0);
              bytes=new Uint8Array(data).subarray(offset,offset+8192);
            }
            const valid=bytes.some((byte,i)=>i+3<bytes.length&&byte===255&&(bytes[i+1]&230)===226&&
              (bytes[i+1]&24)!==8&&(bytes[i+2]&240)!==240&&(bytes[i+2]&12)!==12);
            if(!valid)throw Error(file.name+' — '+Language.text('Choose an MP3 recording.'));
            const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
            let contentId=byHash.get(hash);
            if(!contentId){
              // Without Web Locks give each writer its own staging keys.
              contentId=locked?hash:hash+':'+crypto.getRandomValues(new Uint32Array(4)).join('-');
              byHash.set(hash,contentId);
              batch.set(contentId,new Blob([data],{type:'audio/mpeg'}));
              batchBytes+=data.byteLength;
            }
            if(imports.has(key)&&imports.get(key).contentId!==contentId)
              throw Error(Language.text('More than one recording uses this filename: {file}',{file:file.name}));
            const info={key,name:file.name,size:file.size,modified:file.lastModified,contentId};
            if(pool.replace||savedAudio.get(key)?.exclusive)info.exclusive=true;
            imports.set(key,info);
            if(batch.size&&(batch.size>=16||batchBytes>=4*1024*1024||processed===total)){
              await ChurchStore.write(db,['profile'],tx=>{
                const store=tx.objectStore('profile');
                for(const [id,blob] of batch)store.add(blob,['pool-audio',id]);
              });
              for(const id of batch.keys())staged.add(id);
              batch.clear();batchBytes=0;
            }
          }
        }
        // Replacing one collection must preserve music shared with another.
        for(const {contentId} of previous)if(contentId)obsolete.add(contentId);
        for(const {key,contentId} of previous)if(!removals.has(key)&&!imports.has(key))obsolete.delete(contentId);
        for(const {contentId} of imports.values())obsolete.delete(contentId);
      }
      await new Promise((ok,no)=>{
        const tx=db.transaction(replace?['profile','played','history']:['profile'],'readwrite'),store=tx.objectStore('profile');
        const get=store.get('current');let conflict=false;
        get.onsuccess=()=>{
          if((get.result?get.result.revision:0)!==revision){conflict=true;tx.abort();return;}
          if(replace){store.delete('checkGaps');tx.objectStore('history').clear();tx.objectStore('played').clear();}
          // Only switch the links once all the bytes have been written.
          for(const key of removals){
            store.delete(['audio',key]);store.delete(['audio-info',key]);
          }
          for(const [key,info] of imports){
            if(!savedAudio.get(key)?.contentId&&savedAudio.has(key))store.delete(['audio',key]);
            store.put(info,['audio-info',key]);
          }
          for(const id of obsolete)store.delete(['pool-audio',id]);
          store.put({revision:revision+1,plan:next},'current');
          if(pendingConnection)store.put(pendingConnection,'emailConnectionPending');
          if(administrationEntry&&!checkMode){
            const previous=store.get('administrationHistory');
            previous.onsuccess=()=>{
              const at=Date.now(),entry={at,text:new Date(at).toLocaleString()+' · '+administrationEntry};
              store.put([entry,...(Array.isArray(previous.result)?previous.result:[])].slice(0,10),'administrationHistory');
            };
          }
        };
        tx.oncomplete=ok;tx.onabort=()=>no(Error(conflict?'This schedule changed in another window. Reopen this page before editing.':
          tx.error?.name==='QuotaExceededError'?'Browser storage is full':imports.size?'Storage write was interrupted.':'Unable to save the schedule in this Windows browser.'));
      });
    }catch(error){
      if(staged.size)await ChurchStore.write(db,['profile'],tx=>{
        const store=tx.objectStore('profile');
        for(const id of staged)store.delete(['pool-audio',id]);
      }).catch(()=>{}); // A later import reclaims any abandoned bytes.
      throw error;
    }
    for(const key of removals){savedAudio.delete(key);media.delete(key);}
    for(const [key,info] of imports){savedAudio.set(key,info);media.delete(key);}
    if(replace)$('log').replaceChildren();
    revision++;plan=next;
    if(pendingConnection){
      try{
        await ChurchStore.write(catalog,['settings'],tx=>{
          const settings=tx.objectStore('settings'),saved=settings.get('emailConnection');
          saved.onsuccess=()=>{
            if(JSON.stringify(saved.result??null)!==JSON.stringify(pendingConnection.previous)){tx.abort();return;}
            settings.put(connection,'emailConnection');
          };
        });
        emailConnection=connection;
        await ChurchStore.write(db,['profile'],tx=>tx.objectStore('profile').delete('emailConnectionPending'));
      }catch(error){
        render();throw Error('The song settings were saved, but the installation email connection could not be updated. Reopen this page to recover the saved connection change.');
      }
    }
    render();
    return imports.size;
  }
  function showLastPlayback(language){
    if(language===undefined){
      try{
        const requested=document.documentElement.lang||navigator.language,browser=navigator.language||'';
        language=Intl.getCanonicalLocales(!requested.includes('-')&&browser.toLowerCase().startsWith(requested.toLowerCase()+'-')?browser:requested)[0];
      }catch(error){/* Use the browser locale for an invalid language tag. */}
    }
    const name=$('lastPlayed'),when=$('lastPlayedTime'),nameText=lastPlayback?.name||'—';
    if(name.textContent!==nameText)name.textContent=nameText;
    when.hidden=!lastPlayback;
    if(!lastPlayback){when.removeAttribute('datetime');if(when.textContent)when.textContent='';return;}
    const date=new Date(lastPlayback.at),hour12=new Intl.DateTimeFormat(language,{hour:'numeric'}).resolvedOptions().hour12;
    const time=date.toLocaleTimeString(hour12?language:'en-GB',{hour:hour12?'numeric':'2-digit',minute:'2-digit',second:'2-digit',hour12});
    when.dateTime=date.toISOString();
    if(when.textContent!==time)when.textContent=time;
    when.title=date.toLocaleDateString(language)+' '+time;
  }
  function rememberPlayback(name,at=Date.now()){
    if(checkMode)return;
    lastPlayback={name,at};
    showLastPlayback();
    // Saving this display detail must not delay or interrupt playback.
    ChurchStore.saveLastPlayback(db,lastPlayback).catch(()=>{});
  }
  function history(message){
    if(!checkMode&&plan&&plan.logging===false)return Promise.resolve(false);
    const at=Date.now(),text=ChurchStore.activityText(message,at);
    return new Promise(resolve=>{
      const tx=db.transaction(['profile','history'],'readwrite'),profile=tx.objectStore('profile');
      const order=profile.get('historyOrder');
      order.onsuccess=()=>{
        const next=(Number(order.result)||0)+1;profile.put(next,'historyOrder');
        tx.objectStore('history').put(text,at+'-z'+String(next).padStart(20,'0'));
      };
      tx.oncomplete=()=>{
        $('log').prepend(item(text,at));while($('log').children.length>1000)$('log').lastChild.remove();resolve(true);
      };
      tx.onabort=()=>{status('Activity log could not be saved. Check available browser storage.');resolve(false);};
    });
  }
  function rebuild(now=new Date(),earliest=now.getTime(),carry=[]){
    const today=plan?S.dailyEvents(plan,now,true):[];
    day=S.dateKey(now);events=today.filter(event=>event.kind!=='silence');
    todayEventCount=events.length;
    if(carry.length)events=carry.concat(events);
    silencePeriods=today.filter(event=>event.kind==='silence');
    cursor=events.findIndex(e=>e.at>=earliest);if(cursor<0)cursor=events.length;
    if(armed)setNextAlarm();
    rebuildViewOnly(now,today);
    lastSecond='';refresh(now);
  }
  function refresh(now){
    const second=Math.floor(now.getTime()/1000);
    if(second===lastSecond)return;
    lastSecond=second;
    if(!clockTime||clockOffset!==now.getTimezoneOffset()){
      const requested=document.documentElement.lang||navigator.language,browser=navigator.language||'';
      try{
        clockLanguage=Intl.getCanonicalLocales(!requested.includes('-')&&browser.toLowerCase().startsWith(requested.toLowerCase()+'-')?browser:requested)[0];
      }catch(error){clockLanguage=undefined;}
      clockOffset=now.getTimezoneOffset();
      const hour12=new Intl.DateTimeFormat(clockLanguage,{hour:'numeric'}).resolvedOptions().hour12;
      clockTime=new Intl.DateTimeFormat(hour12?clockLanguage:'en-GB',{hour:hour12?'numeric':'2-digit',minute:'2-digit',second:'2-digit',hour12});
      clockDate=new Intl.DateTimeFormat(clockLanguage,{weekday:'long',month:'numeric',day:'numeric',year:'numeric'});
      uptimeUnits=['year','month','day','hour','minute','second'].map((unit,index)=>
        new Intl.NumberFormat(clockLanguage,{style:'unit',unit,unitDisplay:index<3?'long':'short',minimumIntegerDigits:index<3?1:2}));
      uptimeDay=undefined;
      showLastPlayback(clockLanguage);
    }
    $('clock').textContent=clockDate.format(now)+'  '+clockTime.format(now);
    if(!plan)return;
    operatorTools.draw();
    if(!$('overlay').hidden&&!$('schedulePanel').hidden)rebuildViewOnly(now,scheduleViewRows);
    const silenceSource=S.silence(plan,now)||Language.text('No active silence');
    if(silenceSource!==lastSilenceSource){lastSilenceSource=silenceSource;$('silence').textContent=silenceSource;}
    const next=armed?events[cursor]:events.find(e=>e.at>=now.getTime());
    const nextSource=armed?(next?next.time+' · '+(next.song.path===starter?Language.text('Starter chime'):title(next.song.path)):Language.text('No more bells today')):Language.text('Schedule paused');
    if(nextSource!==lastNextSource){lastNextSource=nextSource;$('next').textContent=nextSource;}
    const todayCount=String(todayEventCount),queuedCount=String(armed?Math.max(0,events.length-cursor):0);
    if($('todayCountValue').textContent!==todayCount)$('todayCountValue').textContent=todayCount;
    if($('queuedCountValue').textContent!==queuedCount)$('queuedCountValue').textContent=queuedCount;
    const up=Math.max(0,Math.floor((now-openedAt)/1000)),daysUp=Math.floor(up/86400);
    if(daysUp!==uptimeDay){
      // Count whole 24-hour days from the local start date without daylight-saving jumps.
      const start=Date.UTC(openedAt.getFullYear(),openedAt.getMonth(),openedAt.getDate());
      const today=new Date(start+daysUp*86400000);
      let completed=(today.getUTCFullYear()-openedAt.getFullYear())*12+today.getUTCMonth()-openedAt.getMonth();
      // A start on the 29th, 30th or 31st reaches shorter months on their last day.
      const boundary=new Date(start);
      do{
        boundary.setUTCFullYear(openedAt.getFullYear(),openedAt.getMonth()+completed+1,0);
        boundary.setUTCDate(Math.min(openedAt.getDate(),boundary.getUTCDate()));
        if(boundary<=today)break;
        completed--;
      }while(completed>=0);
      uptimeDay=daysUp;
      uptimePrefix=[Math.floor(completed/12),completed%12,(today-boundary)/86400000]
        .map((value,i)=>uptimeUnits[i].format(value).replaceAll(' ','\u00a0')).join('\u2003');
    }
    $('uptimeValue').textContent=uptimePrefix+'\u2003'+[Math.floor(up/3600)%24,Math.floor(up/60)%60,up%60]
      .map((value,i)=>uptimeUnits[i+3].format(value).replaceAll(' ','\u00a0')).join('\u2003');
  }
  let selected=null, dirty=false, userMuted=false, editingLocked=false, modalTrigger=null;
  const collapsed=new Set(), openedAt=new Date();
  const days=Array.from(document.querySelectorAll('.week input'));
  const slots=Array.from(document.querySelectorAll('.timeGrid input'));
  function starterSong(){
    const from=new Date(),until=new Date(from);
    until.setDate(1);until.setFullYear(from.getFullYear()+1);
    const lastDay=new Date(until.getFullYear(),until.getMonth()+1,0).getDate();
    until.setDate(Math.min(from.getDate(),lastDay));
    return {playlist:'Daily List',group:'Daily List',path:starter,custom:true,
      from:S.dateKey(from),to:S.dateKey(until),days:Array(7).fill(true),times:[],repeats:1};
  }
  function lengthOf(song){return song.seconds??(song.path===starter?1:null);}
  function duration(seconds){
    if(seconds==null)return '—';
    const n=Math.round(seconds);return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
  }
  function readLength(file){
    return new Promise(resolve=>{
      const audio=document.createElement('audio'),url=URL.createObjectURL(file);
      function finish(){
        const n=audio.duration;clearTimeout(timer);audio.onloadedmetadata=audio.onerror=null;
        audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url);resolve(Number.isFinite(n)?n:null);
      }
      const timer=setTimeout(finish,3000);audio.preload='metadata';audio.onloadedmetadata=audio.onerror=finish;audio.src=url;
    });
  }
  function matching(){
    const q=$('search').value.trim().toLowerCase();
    return plan.songs.filter(s=>(title(s.path)+' '+s.group).toLowerCase().includes(q))
      .sort((a,b)=>a.group.localeCompare(b.group)||title(a.path).localeCompare(title(b.path)));
  }
  $('groupPicker').onchange=()=>{
    $('group').value=$('groupPicker').value;
    dirty=true;
  };
  $('group').oninput=()=>{$('groupPicker').value=$('group').value;};
  function fillEditor(){
    dirty=false;$('selectedTitle').textContent=selected?(selected.path===starter?Language.text('Starter chime'):title(selected.path)):Language.text('Select a song');
    prepareManual();
    days.forEach((d,i)=>d.checked=!!(selected&&selected.days[i]));
    slots.forEach((t,i)=>t.value=selected&&selected.times[i]||'');
    $('fromDate').value=selected&&selected.from||'';$('toDate').value=selected&&selected.to||'';
    $('group').value=selected&&selected.group||'';$('repeat').value=selected&&selected.repeats||1;
    const names=new Map([['daily list','Daily List']]);
    for(const value of [...(plan.groups||[]).map(g=>g.name),...plan.songs.map(s=>s.group)]){
      const name=(value||'').trim(),key=name.toLowerCase();
      if(name&&!names.has(key))names.set(key,name);
    }
    $('groupPicker').replaceChildren(...Array.from(names.values(),name=>new Option(name,name)));
    $('groupPicker').value=names.get($('group').value.trim().toLowerCase())||'';
    controls();
  }
  function canLeave(){return !dirty||window.confirm(Language.text('Discard the unsaved changes to this song?'));}
  function choose(song){
    if(selected===song)return true;
    if(!canLeave())return false;
    selected=song;fillEditor();
    for(const row of $('songs').querySelectorAll('.songRow'))row.setAttribute('aria-pressed',String(row.song===song));
    return true;
  }
  function renderSongs(){
    const list=matching(),groups=new Map(),fragment=document.createDocumentFragment();
    for(const song of list){
      if(!groups.has(song.group))groups.set(song.group,[]);
      groups.get(song.group).push(song);
    }
    for(const [name,songs] of groups){
      const box=document.createElement('details'),sum=document.createElement('summary'),count=document.createElement('span');
      box.open=!collapsed.has(name);sum.textContent=name+' ';count.textContent='/ '+Language.text(songs.length===1?'{count} song':'{count} songs',{count:songs.length});
      const lengths=songs.map(lengthOf);if(lengths.every(n=>n!=null))count.textContent+=' · '+duration(lengths.reduce((a,b)=>a+b,0));
      sum.append(count);sum.title=sum.textContent;box.append(sum);
      box.ontoggle=()=>{if(box.isConnected){if(box.open)collapsed.delete(name);else collapsed.add(name);}};
      for(const song of songs){
        const btn=document.createElement('button'),label=document.createElement('span'),length=document.createElement('span');
        btn.song=song;btn.className='songRow';btn.setAttribute('aria-pressed',String(selected===song));
        label.textContent=song.path===starter?Language.text('Starter chime'):title(song.path);label.title=label.textContent;length.textContent=duration(lengthOf(song));btn.append(label,length);
        btn.onclick=()=>choose(song);btn.ondblclick=()=>{if(selected===song&&!busy)playSelected();};
        box.append(btn);
      }
      fragment.append(box);
    }
    if(!list.length)fragment.append(item(Language.text($('search').value?'No matching songs.':'Use Add files to choose songs.')));
    $('songGroups').replaceChildren(fragment);
    const libraryCountSource='('+Language.text(plan.songs.length===1?'{count} song':'{count} songs',{count:plan.songs.length})+')';
    if(libraryCountSource!==lastLibraryCountSource){lastLibraryCountSource=libraryCountSource;$('libraryCount').textContent=libraryCountSource;}
  }
  function render(){
    if(checkMode){
      $('operator').hidden=true;$('overnight').hidden=false;rebuild();showResults();controls();return;
    }
    $('heading').textContent=plan.name;$('sideOrg').textContent=plan.name;
    if(!plan.songs.includes(selected))selected=plan.songs[0]||null;
    const seen=new Map();conflictingPaths=new Set();
    for(const song of plan.songs){
      const path=song.path.replace(/\\/g,'/').toLowerCase(),key=filename(path);
      if(seen.has(key)&&seen.get(key)!==path)conflictingPaths.add(key);
      seen.set(key,path);
    }
    applyTheme(plan.theme);admin.applyFont(plan.font);renderSongs();fillEditor();rebuild();
  }
  function controls(){
    if(checkMode){
      $('runCheck').disabled=!checkReady||armed||startingCheck;$('runCheck').hidden=armed;$('stopCheck').hidden=!armed;return;
    }
    const locked=armed||busy||editingLocked||!db;
    operatorTools.lock(locked);admin.lock(locked);
    $('arm').checked=armed;$('arm').disabled=!db||editingLocked||(!armed&&busy);
    $('fields').disabled=locked||!selected;$('addFiles').disabled=locked;
    for(const id of ['deleteSong','cancelEdit','saveSong'])$(id).disabled=locked||!selected;
    $('theme').disabled=locked;
    $('blackout').disabled=!db;
    $('resumeSchedule').disabled=locked;
    for(const el of $('databasePanel').querySelectorAll('input,button,select'))el.disabled=locked;
    $('linkSelected').disabled=locked||!selected||selected.path===starter||OperatorTools.randomSong(selected);
    $('play').disabled=!db||busy||editingLocked||!selected;$('pause').disabled=!busy||!player.getAttribute('src');
    $('stopAudio').disabled=!busy;$('pause').textContent=Language.text(busy&&player.paused?'Resume playback':'Pause playback');
  }
  function stop(msg,keepSchedule=false,{finished=false,values}={}){
    // A short confirmation chime may finish while arming is still saving.
    if(!finished)generation++;
    if(!keepSchedule)armed=false;
    if(!armed){
      scheduleAlarm?.terminate();scheduleAlarm=null;
      screenLock?.release().catch(()=>{});screenLock=null;
    }
    busy=false;repeats=0;activeEvent=null;player.pause();player.removeAttribute('src');player.load();
    if(activeUrl){URL.revokeObjectURL(activeUrl);activeUrl='';}
    $('progress').value=0;
    status(msg,values);controls();resumeHint();lastSecond='';
  }
  function songUrl(song,key,file){
    if(song.path===starter && song.custom) return 'test-chime.mp3';
    if(OperatorTools.randomSong(song)&&!key){
      const {row}=randomCollection(new Date());
      throw Error('Add MP3s to the active Random music collection. Active random collection: '+(row.folder||'(not configured)')+'.');
    }
    if(ambiguous.has(key)||conflictingPaths.has(key))throw Error('More than one recording uses this filename: '+key);
    if(!file)throw Error('Select the MP3 for '+song.path);
    activeUrl=URL.createObjectURL(file);
    return activeUrl;
  }
  function claim(event){
    return new Promise((ok,no)=>{
      const tx=db.transaction(['played','profile'],'readwrite'),store=tx.objectStore('played');
      let won=false,mismatch=false;
      const current=tx.objectStore('profile').get('current');
      current.onsuccess=()=>{
        if(!current.result||current.result.revision!==revision){mismatch=true;tx.abort();return;}
        const get=store.get(event.id);
        get.onsuccess=()=>{if(!get.result){store.put(checkMode?{claimed:true,at:event.at,revision}:true,event.id);won=true;}};
      };
      tx.oncomplete=()=>ok(won);tx.onabort=()=>no(Error(mismatch?'Schedule changed. Reopen this page.':'Could not record this bell on the device.'));
    });
  }
  function trimPlayed(now){
    const cutoff=new Date(now);cutoff.setDate(cutoff.getDate()-7);
    const tx=db.transaction('played','readwrite'),store=tx.objectStore('played');
    store.delete(IDBKeyRange.upperBound(JSON.stringify([S.dateKey(cutoff)]).slice(0,-2),true));
  }
  async function dispatch(event,gap,backgroundDelay){
    const dispatched=Date.now();
    let claimed,ready;
    function recordDelay(){
      const delay=Date.now()-event.at;
      if(delay<1500||checkMode)return;
      history('Scheduled playback time '+event.time+' · '+delay+' ms after scheduled time');
      console.warn('Scheduled playback delay (ms)',{delay,backgroundDelay,tickGap:Math.round(gap),
        dispatchDelay:dispatched-event.at,playerBusy:!!event.waiting,
        claim:claimed?claimed-dispatched:null,recording:ready?ready-claimed:null});
    }
    const stamp=++generation;busy=true;controls();
    try{
      if(!await claim(event)||stamp!==generation){if(stamp===generation){busy=false;controls();}return;}
      claimed=Date.now();
      if(S.silence(plan,new Date())){busy=false;controls();history('Skipped scheduled song during silence: '+title(event.song.path));return;}
      const cached=event.preload;
      const key=cached&&cached.revision===revision&&cached.day===S.dateKey(new Date())&&savedAudio.has(cached.key)
        ?cached.key:playKey(event.song);
      const file=await restoreFile(key);
      ready=Date.now();
      if(stamp!==generation)return;
      if(S.silence(plan,new Date())){busy=false;controls();history('Skipped scheduled song during silence: '+title(event.song.path));return;}
      activeEvent=event;player.src=songUrl(event.song,key,file);activeSong=recordingTitle(event.song,key);repeats=event.song.repeats;
      await player.play();
      if(stamp===generation){const started=Date.now();recordDelay();noteEvent(event,{start:started});rememberPlayback(activeSong,started);status('Playing {song}',{song:activeSong});history('Played Song: '+activeSong);
        if(!checkMode){operatorApi.email.clearAlert('scheduled-playback');if(OperatorTools.randomSong(event.song))operatorApi.email.clearAlert('random-music');}
      }
    }catch(e){if(stamp===generation){recordDelay();noteEvent(event,{error:e.message});history('ERROR: '+e.message);stop(e.message,true);if(!checkMode){
      const random=OperatorTools.randomSong(event.song),row=random?randomCollection(new Date()).row:null;
      operatorApi.email.alert('Scheduled playback failed: '+e.message+(row&&!e.message.includes('Active random collection:')?' Active random collection: '+(row.folder||'(not configured)')+'.':''),random?'random-music':'scheduled-playback');
    }}}
  }
  player.onended=()=>{
    if(!busy||!player.ended)return;
    if(repeats>1 && !S.silence(plan,new Date())){
      repeats--;player.currentTime=0;const stamp=generation;
      player.play().then(()=>{if(stamp!==generation)return;rememberPlayback(activeSong);history('Played Song: '+activeSong);if(!checkMode)operatorApi.email.clearAlert('repeated-playback');}).catch(e=>{
        if(stamp!==generation)return;
        const message='Repeated playback failed: '+activeSong+' — '+e.message;
        stop(message,!checkMode);history('ERROR: '+message);
        if(!checkMode)operatorApi.email.alert(message,'repeated-playback');
      });return;
    }
    const ended=activeEvent;activeEvent=null;
    if(ended){
      noteEvent(ended,{end:Date.now()});
    }
    if(checkMode && ended && ended.at===plan.checkpoints[plan.checkpoints.length-1]){
      stop('Check finished. Review the recorded results below.');return;
    }
    if(!checkMode&&repeats)operatorApi.email.clearAlert('audio-read');
    const nextRandom=!ended&&repeats&&selected&&OperatorTools.randomSong(selected);
    stop(armed?'Bells are on.':'Bells stopped.',true,{finished:true});
    if(nextRandom)prepareManual();
    if(armed&&events[cursor]?.at<=Date.now())tick();
  };
  player.onerror=()=>{
    if(!busy||!player.error||!player.getAttribute('src'))return;
    // Keep the schedule armed after a song error. A failed startup chime still stops arming.
    const songFailure=!checkMode&&(activeEvent!==null||repeats>0);
    const message=songFailure
      ? (activeEvent?'Scheduled playback failed: ':'Manual playback failed: ')+activeSong+' (MediaError '+player.error.code+')'
      : 'Audio could not be read. Bells stopped.';
    noteEvent(activeEvent,{error:message});stop(message,songFailure);history('ERROR: '+message);
    if(!checkMode)operatorApi.email.alert(message,'audio-read');
  };
  $('arm').onclick=async()=>{
    if(!armed && dirty){
      if(ipadLayout&&$('scheduleEditor').hidden)$('tabletPlaylist').click();
      status('Save or cancel the song edits first.');controls();return;
    }
    if(armed){stop('Bells stopped.');rememberRunning(false);history('Stopped by operator');return;}
    if(!ChurchCalendar.sync(plan).songs.some(s=>s.times.some(Boolean))){status('Save a play time before enabling the schedule.');controls();return;}
    const stamp=++generation;
    try{
      armed=true;busy=true;controls();rebuild();previous=Date.now();previousTick=performance.now();
      // Safari needs the first play call within the tap. Respect silence during the confirmation.
      player.muted=userMuted||!!S.silence(plan,new Date());player.src='test-chime.mp3';repeats=0;
      const startingAudio=player.play();
      holdTabletScreen();
      // Full screen is optional; its outcome must never decide schedule state.
      try{
        if(!fullscreenElement()&&!fullscreenDisplay.matches){
          if(ipadLayout)$('tabletFullscreen').click();
          else document.documentElement.requestFullscreen?.()?.catch(()=>{});
        }
      }catch(error){/* Continue arming if the browser refuses full screen. */}
      await startingAudio;
      if(stamp===generation){const synced=ChurchCalendar.sync(plan);if(synced!==plan)await save(synced);if(stamp!==generation)return;rememberRunning(true);status('Bells are on.');history('Schedule started');if(!checkMode){operatorApi.email.clearAlert('schedule-enable');operatorApi.email.clearAlert('foreground');}}
    }catch(e){if(stamp===generation){stop('Could not start audio. '+e.message);history('ERROR: Could not enable the schedule: '+e.message);if(!checkMode)operatorApi.email.alert('Could not enable the bell schedule: '+e.message,'schedule-enable');}}
  };
  async function playSelected(){
    if(!selected||busy||S.silence(plan,new Date())){status('Playback unavailable during a silence window.');return;}
    const song=selected,key=manualKey(song),stamp=++generation;
    try{
      // A fast double-click can beat the background read started by the first click.
      let file=media.get(key);
      if(!file&&savedAudio.has(key)){
        busy=true;controls();file=await restoreFile(key);
        if(stamp!==generation)return;
        if(song!==selected||S.silence(plan,new Date())){busy=false;controls();return;}
      }
      player.src=songUrl(song,key,file);player.muted=userMuted;repeats=song.repeats||1;activeSong=recordingTitle(song,key);busy=true;controls();
      await player.play();if(stamp===generation){rememberPlayback(activeSong);status('Playing {song}',{song:activeSong});history('Played Song: '+activeSong);controls();if(!checkMode&&OperatorTools.randomSong(song))operatorApi.email.clearAlert('random-music');}
    }catch(e){if(stamp===generation){stop(e.message,true);history('ERROR: Manual playback failed: '+e.message);}}
  }
  $('play').onclick=playSelected;
  $('stopAudio').onclick=()=>stop(armed?'Schedule enabled.':'Playback stopped.',true);
  $('pause').onclick=async()=>{
    if(!busy)return;
    if(player.paused){
      const stamp=generation;
      try{await player.play();}catch(e){
        if(stamp!==generation)return;
        const message='Could not resume playback: '+activeSong+' — '+e.message;
        stop(message,!checkMode);history('ERROR: '+message);
      }
    }else player.pause();
    controls();
  };
  player.ontimeupdate=()=>{$('progress').value=player.duration>0?player.currentTime/player.duration:0;};
  $('mute').onclick=()=>{userMuted=!userMuted;player.muted=userMuted||!!S.silence(plan,new Date());$('mute').textContent=Language.text(userMuted?'Unmute':'Mute');};
  $('volume').oninput=()=>{player.volume=Number($('volume').value)/100;};
  let maintenancePending=false,maintenanceAttempt='';
  let dailyReceipt=null,dailyPending=false,dailyRetryAfter=0;
  async function dailyMaintenance(now){
    if(checkMode||!db||editingLocked||maintenancePending||dailyPending||performance.now()<dailyRetryAfter)return;
    const date=S.dateKey(now),minutes=now.getHours()*60+now.getMinutes();
    if(minutes<5||dailyReceipt&&(!armed||dailyReceipt.scheduleDate===date)&&(minutes<10||dailyReceipt.trimDate===date))return;
    dailyPending=true;
    let next=plan,nextRevision=revision,receipt,notices=[];
    try{
      await new Promise((resolve,reject)=>{
        const tx=db.transaction(['profile','history'],'readwrite'),profile=tx.objectStore('profile'),log=tx.objectStore('history');
        const current=profile.get('current');
        current.onsuccess=()=>{
          if((current.result?.revision||0)!==revision){tx.abort();return;}
          next=plan;nextRevision=revision;
          const saved=profile.get('dailyMaintenance');
          saved.onsuccess=()=>{
            receipt={...(saved.result||{})};
            const sync=armed&&receipt.scheduleDate!==date,trim=minutes>=10&&receipt.trimDate!==date;
            if(!sync&&!trim)return;
            const finish=count=>{
              if(sync){
                next=ChurchCalendar.sync(plan);
                if(next!==plan){nextRevision=revision+1;profile.put({revision:nextRevision,plan:next},'current');}
                receipt.scheduleDate=date;
                notices.push('Total Songs played yesterday: '+count,'Daily schedule maintenance completed');
              }
              if(trim){
                const cutoff=new Date(now);cutoff.setDate(cutoff.getDate()-30);
                log.delete(IDBKeyRange.upperBound(String(cutoff.getTime()),true));
                receipt.trimDate=date;notices.push('Daily 30-day log trim completed');
              }
              profile.put(receipt,'dailyMaintenance');
              if(plan.logging===false)return;
              const order=profile.get('historyOrder');
              order.onsuccess=()=>{
                let sequence=Number(order.result)||0;
                for(const message of notices)log.put(ChurchStore.activityText(message,now.getTime()),now.getTime()+'-z'+String(++sequence).padStart(20,'0'));
                profile.put(sequence,'historyOrder');
              };
            };
            if(!sync){finish(0);return;}
            const start=new Date(now);start.setHours(0,0,0,0);const end=start.getTime();start.setDate(start.getDate()-1);
            let count=0;const entries=log.openCursor(IDBKeyRange.bound(String(start.getTime()),String(end),false,true));
            entries.onsuccess=()=>{
              const entry=entries.result;
              if(!entry){finish(count);return;}
              const text=ChurchStore.activityText(String(entry.value),Number(String(entry.key).split('-')[0]));
              if(text&&/ - Played Song: /.test(text))count++;
              entry.continue();
            };
          };
        };
        tx.oncomplete=resolve;tx.onabort=()=>reject(Error('The daily maintenance changes could not be saved.'));
      });
      dailyReceipt=receipt;
      if(next!==plan){selected=next.songs[plan.songs.indexOf(selected)]||null;plan=next;revision=nextRevision;render();}
      else if(notices.includes('Daily schedule maintenance completed'))rebuild(now);
      if(plan.logging!==false){
        for(const message of notices)$('log').prepend(item(ChurchStore.activityText(message,now.getTime()),now.getTime()));
        while($('log').children.length>1000)$('log').lastChild.remove();
      }
      if(notices.includes('Daily 30-day log trim completed')){
        const cutoff=new Date(now);cutoff.setDate(cutoff.getDate()-30);
        for(const entry of [...$('log').children])if(Number(entry.dataset.at)<cutoff.getTime())entry.remove();
      }
      operatorApi.email.clearAlert('daily-maintenance');
    }catch(error){
      dailyRetryAfter=performance.now()+60000;
      history('Daily maintenance failed: '+error.message);status('Daily maintenance failed; another attempt will be made.');
      operatorApi.email.alert('Daily maintenance failed: '+error.message,'daily-maintenance');
    }finally{dailyPending=false;}
  }
  async function annualMaintenance(now){
    if(checkMode||!armed||busy||editingLocked||maintenancePending||dailyPending||now.getMonth()!==0)return;
    const year=now.getFullYear(),minutes=now.getHours()*60+now.getMinutes();
    const settings=now.getDate()>=2&&minutes>=15&&plan.settingsYear!==year;
    const groups=now.getDate()===3&&minutes>=2&&plan.groupsYear!==year;
    if(!settings&&!groups)return;
    const attempt=S.dateKey(now)+' '+minutes;
    if(maintenanceAttempt===attempt)return;
    maintenancePending=true;maintenanceAttempt=attempt;
    try{
      let next=plan;
      if(settings){const special=ChurchCalendar.holyDates(plan.special||{},now);next={...next,special,windows:ChurchDatabase.specialWindows(special),settingsYear:year};}
      if(groups)next={...ChurchCalendar.recalculateGroups(next,now),groupsYear:year};
      await save(next,false,'Annual calendar updated.');history('Annual calendar updated.');operatorApi.email.clearAlert('annual-calendar');
    }catch(e){stop('Calendar update failed. '+e.message);history('ERROR: Calendar update failed. '+e.message);if(!checkMode)operatorApi.email.alert('Calendar update failed. '+e.message,'annual-calendar');}
    finally{maintenancePending=false;}
  }
  // iPadOS may suspend a locked screen. Keep the foreground tablet awake
  // while armed, without changing desktop display preferences.
  async function holdTabletScreen(){
    if(!ipadLayout||!armed||document.hidden||screenLock||requestingLock||!navigator.wakeLock)return;
    requestingLock=true;
    try{
      const lock=await navigator.wakeLock.request('screen');
      if(!armed||document.hidden){await lock.release();return;}
      screenLock=lock;
      lock.addEventListener('release',()=>{if(screenLock===lock)screenLock=null;},{once:true});
    }catch{/* A denied wake lock must never disable the schedule. */}
    finally{requestingLock=false;}
  }
  function setNextAlarm(){
    const next=events[cursor];
    if(next){
      // Load the recording into the existing bounded cache before it is due.
      // Dispatch retries unavailable reads and always rechecks silence and ownership.
      try{
        const date=new Date(next.at),key=playKey(next.song,date);
        next.preload={key,revision,day:S.dateKey(date)};
        if(savedAudio.get(key)?.size<=maxCachedBytes)restoreFile(key).catch(()=>{});
      }catch{/* Dispatch reports any collection errors at the scheduled time. */}
    }
    try{
      if(!scheduleAlarm){
        const alarm=scheduleAlarm=new Worker('schedule-alarm.js');
        alarm.onmessage=({data:deadline})=>{
          if(!armed||scheduleAlarm!==alarm)return;
          if(Date.now()<deadline&&deadline===events[cursor]?.at)alarm.postMessage({deadline,delay:deadline-Date.now()});
          tick();
        };
        alarm.onerror=()=>{alarm.terminate();if(scheduleAlarm===alarm)scheduleAlarm=null;};
      }
      const deadline=next?.at??new Date().setHours(24,0,0,0);
      scheduleAlarm.postMessage({deadline,delay:deadline-Date.now()});
    }catch{/* Retain the regular tick if workers are unavailable. */}
  }
  let lastTimerGap=0;
  function tick(){
    if(initializing)return;
    const now=new Date(),mono=performance.now(),gap=mono-previousTick,jump=(now.getTime()-previous)-gap;
    const lastWall=previous;previous=now.getTime();previousTick=mono;
    if(!plan){refresh(now);return;}
    if(day!==S.dateKey(now)){trimPlayed(now);if(!checkMode)prepareManual();}
    // Chromium can batch hidden-page timers roughly once a minute. Retain the
    // pending schedule through a bounded delay, but never replay a long outage.
    const backgroundDelay=document.hidden||backgroundSinceTick;
    backgroundSinceTick=document.hidden;
    const discontinuity=gap>(backgroundDelay?90000:10000)||Math.abs(jump)>2000||gap<0;
    if(day!==S.dateKey(now)||discontinuity){
      // On an ordinary midnight tick keep bells due since the preceding tick.
      // On resume or a clock change skip elapsed events, as in v9.
      const carry=discontinuity?[]:events.slice(cursor).filter(event=>event.at>lastWall&&event.at<=now.getTime());
      rebuild(now,discontinuity?now.getTime():lastWall+1,carry);
      if(armed&&checkMode&&discontinuity){
        gapCount++;
        const tx=db.transaction('profile','readwrite'),store=tx.objectStore('profile'),current=store.get('current');
        current.onsuccess=()=>{if(current.result&&current.result.revision===revision)store.put(gapCount,'checkGaps');};
        tx.onabort=()=>stop('Could not save interruption count. Check stopped.');
      }
      if(armed){history(discontinuity?'Clock or timer gap. Missed bells skipped.':'New day. Schedule refreshed.');if(discontinuity&&!checkMode){lastTimerGap=now.getTime();operatorApi.email.alert('Clock or timer gap detected. Missed bells were skipped.','timer-gap');}}
      if(checkMode && armed)showResults();
    }
    if(checkMode && armed && !busy && now.getTime()>plan.checkpoints[plan.checkpoints.length-1]+10000 && cursor>=events.length){
      stop('Check ended. Review any missing playback below.');showResults();return;
    }
    if(lastTimerGap&&!discontinuity&&now.getTime()-lastTimerGap>=60000){lastTimerGap=0;operatorApi.email.clearAlert('timer-gap');}
    refresh(now);
    const silence=S.silence(plan,now);
    player.muted=userMuted||!!silence;
    if(silence!==appliedSilence){
      status(silence?'Silence started: {reason}':'Silence ended; previous manual mute restored',{reason:silence});
      appliedSilence=silence;
    }
    if(silence&&busy&&repeats){
      noteEvent(activeEvent,{error:'Interrupted by silence window'});
      stop('Stopped for silence: {song}',true,{values:{song:activeSong}});
      history('Stopped '+activeSong+' during silence: '+silence);
    }
    if(!checkMode&&!silenceNoticePending&&mono>=silenceRetryAfter){
      const active=silencePeriods.filter(period=>period.at<=now.getTime()&&now.getTime()<period.endAt);
      const observation={reasons:silence?[silence]:[],key:JSON.stringify(active.map(period=>period.key).sort()),
        until:active.reduce((end,period)=>Math.max(end,period.endAt),0),at:now.getTime()};
      const signature=JSON.stringify([revision,observation.reasons,observation.key,observation.until]);
      if(signature!==silenceSignature){
        silenceNoticePending=true;
        operatorApi.email.silenceTransition(observation).then(notice=>{
          silenceSignature=signature;if(notice)history(notice);
        }).catch(error=>{
          silenceRetryAfter=performance.now()+1000;
          status(Language.text('Could not record the silence notice.')+' '+error.message);
        }).finally(()=>{silenceNoticePending=false;});
      }
    }
    dailyMaintenance(now);operatorApi.email.tick(now);if(!armed||silence)return;
    if(events[cursor]?.at<=now.getTime()){
      if(busy){events[cursor].waiting=true;return;}
      dispatch(events[cursor++],gap,backgroundDelay);
      setNextAlarm();
    }else annualMaintenance(now);
  }
  setInterval(tick,250);
  const blackoutScreen=$('blackoutScreen');
  const themeColor=document.querySelector('meta[name="theme-color"]');
  let originalThemeColor='',blackoutWasFullscreen=false,restoreAfterFullscreen=false;
  const fullscreenElement=()=>document.fullscreenElement||document.webkitFullscreenElement||document.webkitCurrentFullScreenElement;
  const fullscreenDisplay=window.matchMedia('(display-mode: fullscreen)');
  if(!checkMode&&$('tabletFullscreen')){
    const root=document.documentElement,full=$('tabletFullscreen');
    const request=root.requestFullscreen||root.webkitRequestFullscreen||root.webkitRequestFullScreen;
    const exit=document.exitFullscreen||document.webkitExitFullscreen||document.webkitCancelFullScreen;
    const supported=request && exit && (document.fullscreenEnabled??document.webkitFullscreenEnabled??true);
    function updateFullscreen(){
      const active=fullscreenElement()===root;
      if(ipadLayout)root.classList.toggle('ipad-fullscreen',active||fullscreenDisplay.matches);
      full.hidden=!supported||(!active&&fullscreenDisplay.matches);
      full.textContent=Language.text(active?'Exit full screen':'Full screen');
    }
    full.onclick=()=>{
      if(full.hidden)return;
      // A refused or interrupted request must never affect playback or arming.
      try{
        const result=fullscreenElement()===root?exit.call(document):request.call(root);
        result?.catch(updateFullscreen);
      }catch{updateFullscreen();}
    };
    document.addEventListener('fullscreenchange',updateFullscreen);
    document.addEventListener('webkitfullscreenchange',updateFullscreen);
    fullscreenDisplay.addEventListener('change',updateFullscreen);
    document.addEventListener('app-language',updateFullscreen);
    updateFullscreen();
  }
  if(ipadLayout){
    const playlist=$('tabletPlaylist'),schedule=$('scheduleEditor');
    playlist.hidden=false;
    playlist.onclick=()=>{
      schedule.hidden=!schedule.hidden;
      schedule.parentElement.classList.toggle('playlistOnly',schedule.hidden);
      playlist.setAttribute('aria-expanded',String(!schedule.hidden));
      playlist.textContent=Language.text(schedule.hidden?'Show song schedule':'Expand playlist');
    };
    function tabletLabels(){
      $('hardwareVolume').textContent=Language.text('Use iPad volume buttons');
      playlist.textContent=Language.text(schedule.hidden?'Show song schedule':'Expand playlist');
      const locale=Language.snapshot().locale;
      const shortDay=new Intl.DateTimeFormat(locale,{weekday:'short'});
      const fullDay=new Intl.DateTimeFormat(locale,{weekday:'long'});
      days.forEach((input,index)=>{
        const date=new Date(2024,0,1+index); // Monday through Sunday, in local time.
        const label=input.parentElement;
        label.lastChild.data=shortDay.format(date);
        label.title=fullDay.format(date);
        input.setAttribute('aria-label',label.title);
      });
    }
    tabletLabels();
    document.addEventListener('app-language',tabletLabels);
  }
  function leaveBlackoutFullscreen(){
    if(fullscreenElement()!==blackoutScreen)return;
    const exit=document.fullscreenElement===blackoutScreen?document.exitFullscreen:
      document.webkitExitFullscreen||document.webkitCancelFullScreen;
    try{exit?.call(document)?.catch(()=>{});}catch(error){/* The browser already exited fullscreen. */}
  }
  function endBlackout(restoreFocus){
    if(blackoutScreen.hidden)return;
    const ownsFullscreen=fullscreenElement()===blackoutScreen;
    restoreAfterFullscreen=restoreFocus&&ownsFullscreen;
    blackoutWasFullscreen=false;
    blackoutScreen.hidden=true;
    document.body.classList.remove('carillonBlackout');
    $('operator').removeAttribute('inert');
    $('operator').removeAttribute('aria-hidden');
    themeColor.content=originalThemeColor;
    leaveBlackoutFullscreen();
    if(restoreFocus&&!ownsFullscreen)$('blackout').focus();
  }
  function blackoutFullscreenChanged(){
    if(fullscreenElement()===blackoutScreen){
      if(blackoutScreen.hidden){leaveBlackoutFullscreen();return;}
      blackoutWasFullscreen=true;
    }else if(blackoutWasFullscreen||(!fullscreenElement()&&!fullscreenDisplay.matches&&!blackoutScreen.hidden)){
      // Escape, browser gestures and system exit controls all restore the app.
      endBlackout(!document.hidden);
    }else if(restoreAfterFullscreen){
      restoreAfterFullscreen=false;
      requestAnimationFrame(()=>{if(blackoutScreen.hidden&&!document.hidden)$('blackout').focus();});
    }
  }
  document.addEventListener('fullscreenchange',blackoutFullscreenChanged);
  document.addEventListener('webkitfullscreenchange',blackoutFullscreenChanged);
  fullscreenDisplay.addEventListener('change',blackoutFullscreenChanged);
  $('blackout').onclick=()=>{
    blackoutScreen.hidden=false;
    document.body.classList.add('carillonBlackout');
    originalThemeColor=themeColor.content;
    themeColor.content='#000000';
    blackoutScreen.focus();
    $('operator').setAttribute('inert','');
    $('operator').setAttribute('aria-hidden','true');
    if(fullscreenElement())return;
    // Safari on older iPads exposes the prefixed API. Request directly from the tap.
    // If fullscreen isn't available or is declined, leave ordinary Blackout in place.
    const request=blackoutScreen.requestFullscreen||blackoutScreen.webkitRequestFullscreen||blackoutScreen.webkitRequestFullScreen;
    try{request?.call(blackoutScreen)?.catch(()=>{});}catch(error){/* Retain in-page Blackout. */}
  };
  blackoutScreen.onclick=()=>endBlackout(true);
  blackoutScreen.onkeydown=e=>{
    if(e.key==='Escape'){e.preventDefault();endBlackout(true);}
    if(e.key==='Tab')e.preventDefault();
  };
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){backgroundSinceTick=true;endBlackout(false);}
    else {holdTabletScreen();tick();}
  });
  window.addEventListener('pageshow',tick);
  function applyTheme(name){
    const list=$('theme');
    list.value=name||'Porcelain Blue';
    if(list.selectedIndex<0)list.selectedIndex=0;
    const palette=list.selectedOptions[0].dataset;
    for(const [key,value] of Object.entries(palette))document.documentElement.style.setProperty('--'+key,value);
    const colors=plan.colors;
    if(colors){
      document.documentElement.style.setProperty('--canvas',colors.bg);document.documentElement.style.setProperty('--surface',colors.bg);
      document.documentElement.style.setProperty('--ink',colors.ink);
    }
    $('customBg').value=colors?.bg||palette.canvas;$('customInk').value=colors?.ink||palette.ink;
  }
  function closePanel(){
    if(!operatorTools.canClose())return;
    $('overlay').hidden=true;if(modalTrigger)modalTrigger.focus();
  }
  function openPanel(button){
    if(operatorTools.emailBusy())return;
    if(!$('overlay').hidden&&!operatorTools.canClose())return;
    operatorTools.begin();modalTrigger=button;
    showPanel(button.dataset.panel,button.textContent);
  }
  function showPanel(panel,label){
    if(!operatorTools.canNavigate(panel))return;
    $('fileMenu').open=false;
    document.querySelectorAll('.dialog section').forEach(s=>s.hidden=s.id!==panel);
    const tab=admin.select(panel);
    $('panelTitle').textContent=tab?Language.text('Administration'):label;
    if(panel==='databasePanel'){relinkRemaining();databaseList().catch(e=>$('dbMessage').textContent=e.message);}
    $('clearActivityLog').hidden=$('clearActivityLogStatus').hidden=panel!=='history'||checkMode||!db;
    $('clearActivityLogStatus').textContent='';
    if(panel==='schedulePanel')rebuildViewOnly();
    if(panel==='themePanel')applyTheme(plan.theme);
    $('overlay').hidden=false;operatorTools.open(panel);controls();(tab||$('closePanel')).focus();
  }
  function rebuildViewOnly(now=new Date(),today=S.dailyEvents(plan,now,true)){
    scheduleViewRows=today;
    const remaining=$('scheduleView').value==='remaining';
    const rows=remaining?today.filter(event=>event.kind==='silence'?event.endAt>now.getTime():event.at>=now.getTime()):today;
    if(remaining!==scheduleRenderedView){
      scheduleRenderedView=remaining;
      $('scheduleViewNote').textContent=Language.text(remaining?'Upcoming songs and active or upcoming silence periods.':'All scheduled songs and silence periods for today.');
    }
    const labels=rows.length?rows.map(event=>{
      if(event.kind!=='silence')return event.time+' · '+(event.song.path===starter?Language.text('Starter chime'):title(event.song.path));
      const continuation=[event.continuesBefore?Language.text('continues from yesterday'):'',event.continuesAfter?Language.text('continues tomorrow'):''].filter(Boolean).join('; ');
      return event.time+' – '+event.endTime+' · '+Language.text('Silence')+': '+event.label+(continuation?' ('+continuation+')':'');
    }):[Language.text(remaining?'No remaining songs or silence periods today.':'No scheduled songs or silence periods today.')];
    const renderedRows=JSON.stringify(labels);
    if(renderedRows!==scheduleRenderedRows){scheduleRenderedRows=renderedRows;$('today').replaceChildren(...labels.map(text=>item(text)));}
  }
  $('scheduleView').onchange=()=>rebuildViewOnly(new Date(),scheduleViewRows);
  document.querySelectorAll('[data-panel]').forEach(btn=>btn.onclick=()=>{if(plan)openPanel(btn);});
  $('clearActivityLog').onclick=async()=>{
    const button=$('clearActivityLog'),notice=$('clearActivityLogStatus');
    if(!db||checkMode||button.disabled)return;
    notice.textContent='';
    if(!confirm(Language.text('Clear all activity log entries for this schedule? This cannot be undone.')))return;
    button.disabled=true;
    try{
      await ChurchStore.write(db,['history'],tx=>tx.objectStore('history').clear());
      $('log').replaceChildren();
      notice.textContent=Language.text('Activity log cleared.');
    }catch{
      notice.textContent=Language.text('Could not clear the activity log. Please try again.');
    }finally{button.disabled=false;}
  };
  $('closePanel').onclick=closePanel;
  $('overlay').onclick=e=>{if(e.target===$('overlay'))closePanel();};
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!$('overlay').hidden)closePanel();});
  document.querySelectorAll('[data-exit]').forEach(btn=>btn.onclick=()=>{
    if(!canLeave())return;stop('Stopped');rememberRunning(false);fillEditor();$('operator').hidden=true;$('exited').hidden=false;$('fileMenu').open=false;
  });
  $('return').onclick=()=>{$('operator').hidden=false;$('exited').hidden=true;};
  $('theme').onchange=async()=>{
    if(armed||busy||!canLeave()){applyTheme(plan.theme);return;}
    try{await save({...plan,theme:$('theme').value,colors:null},false,'Theme changed.');}catch(e){applyTheme(plan.theme);status(e.message);}
  };
  $('fields').oninput=()=>{dirty=true;};
  $('editSong').onsubmit=async e=>{
    e.preventDefault();if(armed||busy||editingLocked||!selected)return;
    try{
      const times=slots.map(t=>S.timeValue(t.value.trim()));
      const from=$('fromDate').value,to=$('toDate').value,group=$('group').value.trim(),repeats=Number($('repeat').value);
      if(from&&to&&from>to)throw Error('From must be on or before Until.');
      if(!group||!Number.isInteger(repeats)||repeats<1||repeats>5)throw Error('Enter a group and a repeat count from 1 through 5.');
      const original=selected,updated={...original,days:days.map(d=>d.checked),times,group,repeats,from,to};
      const songs=plan.songs.map(s=>s===original?updated:s);
      editingLocked=true;controls();await save({...plan,songs},false,'Song schedule saved: '+title(updated.path));selected=updated;fillEditor();renderSongs();status('Schedule saved.');
    }catch(e){status(e.message);}finally{editingLocked=false;controls();}
  };
  $('cancelEdit').onclick=()=>{fillEditor();status('Edits canceled.');};
  $('deleteSong').onclick=async()=>{
    if(!selected||armed||busy||editingLocked||!confirm(Language.text('Delete {song} from this playlist?',{song:title(selected.path)})))return;
    try{editingLocked=true;controls();await save({...plan,songs:plan.songs.filter(s=>s!==selected)},false,'Playlist entry removed: '+title(selected.path));status('Song removed from the playlist.');}
    catch(e){status(e.message);}finally{editingLocked=false;controls();}
  };
  $('search').oninput=renderSongs;
  function expandAll(open){
    for(const box of $('songs').querySelectorAll('details'))box.open=open;
  }
  $('expand').onclick=()=>expandAll(true);$('collapse').onclick=()=>expandAll(false);
  document.querySelectorAll('[data-jump]').forEach(b=>b.onclick=()=>{
    const list=matching(),pos=list.indexOf(selected);if(!list.length)return;
    const positions={first:0,last:list.length-1,prev:Math.max(pos-1,0),next:Math.min(pos+1,list.length-1)};
    const target=list[positions[b.dataset.jump]];collapsed.delete(target.group);
    if(choose(target)){
      const row=$('songs').querySelector('[aria-pressed="true"]');
      if(row){row.closest('details').open=true;row.scrollIntoView({block:'nearest'});}
    }
  });
  $('addFiles').onclick=()=>{if(canLeave())$('files').click();};
  async function keepRecording(key,file){
    const info=await ChurchStore.copyAudio(db,key,file,revision);
    savedAudio.set(key,info);
    // Future playback reads the saved bytes, including after the source drive is removed.
    media.delete(key);
  }
  function copyFailure(file,error){
    const reason=error.name==='QuotaExceededError'?'Browser storage is full':error.message;
    return Language.text('Could not save {file} ({reason}). Add the remaining files again after resolving this.',{file:file.name,reason:Language.text(reason)});
  }
  $('files').onchange=async e=>{
    const files=Array.from(e.target.files).filter(f=>f.size&&f.name.toLowerCase().endsWith('.mp3'));
    e.target.value='';if(armed||busy||editingLocked||!files.length)return;
    const songs=plan.songs.slice(),known=new Set(songs.map(s=>filename(s.path))),added=[];
    let saved=0,failure='';
    try{
      editingLocked=true;controls();
      for(const file of files){
        const key=filename(file.name),old=savedAudio.get(key);
        if(ambiguous.has(key)||(old&&(old.size!==file.size||old.modified!==file.lastModified))){
          ambiguous.add(key);continue;
        }
        if(!old){
          status('Saving MP3 {index} of {count} in this Windows browser…',{index:saved+1,count:files.length});
          try{await keepRecording(key,file);}catch(error){failure=copyFailure(file,error);break;}
        }
        saved++;
        if(!known.has(key)){
          const song={...starterSong(),path:file.name};
          songs.push(song);known.add(key);added.push({song,file});
        }
      }
      for(let i=0;i<added.length;i+=6){
        await Promise.all(added.slice(i,i+6).map(async ({song,file})=>{song.seconds=await readLength(file);}));
      }
      if(added.length){await save({...plan,songs},false,'Added '+added.length+' playlist entries.');selected=added[0].song;fillEditor();renderSongs();}
      else prepareManual();
      status(Language.text('{count} kept for restart.',{count:saved})+(failure?' '+failure:'')+
        (ambiguous.size?' '+Language.text('Duplicate filenames can be linked individually in Database.'):''));
    }catch(error){status(error.message);}finally{editingLocked=false;controls();}
  };
  $('runCheck').onclick=async()=>{
    if(armed||startingCheck||!checkReady)return;
    startingCheck=true;const stamp=++generation;
    const next=Overnight.makePlan(new Date());
    try{
      // Keep play() in the tap handler. iPad Safari needs that user gesture.
      player.muted=false;player.src='test-chime.mp3';
      busy=true;controls();await player.play();
      if(stamp!==generation)return;
      await save(next,true);observations.clear();gapCount=0;
      if(stamp!==generation)return;
      armed=true;busy=busy&&!player.ended;repeats=0;previous=Date.now();previousTick=performance.now();
      rebuild();history('Overnight check started');showResults();
      status('Check running. First scheduled chime at {time}.',{time:new Date(next.checkpoints[0]).toLocaleTimeString(document.documentElement.lang)});
    }catch(e){if(stamp===generation){stop('Could not start check. '+e.message);}}
    finally{startingCheck=false;controls();}
  };
  $('stopCheck').onclick=()=>{stop('Check stopped. Recorded results are saved.');history('Check stopped by operator');showResults();};
  async function databaseList(){
    const entries=await ChurchStore.all(catalog,'entries');
    const choices=new Map(entries.map(entry=>[entry.id,entry.name]));
    choices.set(dbId,plan.name);
    $('databaseList').replaceChildren(...Array.from(choices,([id,name])=>{
      const option=document.createElement('option');option.value=id;option.textContent=name+(id===dbId?' '+Language.text('(open)'):'');return option;
    }));
    $('databaseList').value=dbId;
    $('linkHint').textContent=selected?Language.text('Selected song:')+' '+selected.path:Language.text('Select a song in the playlist first.');
    $('linkSelected').disabled=armed||busy||!selected||selected.path===starter||OperatorTools.randomSong(selected);
    $('dbMessage').textContent=armed?Language.text('Stop the schedule before changing databases.') :'';
  }
  async function databaseAction(action,messageId='dbMessage'){
    if(armed||busy||editingLocked||!canLeave())return;
    try{editingLocked=true;controls();await action();}
    catch(e){$(messageId).textContent=Language.text(e.message);}
    finally{editingLocked=false;controls();}
  }
  async function switchDatabase(entry){
    await ChurchStore.activate(catalog,{id:dbId,name:plan.name},entry);
    location.reload();
  }
  async function installPlan(next){
    if(operatorTools.pending()&&!window.confirm(Language.text('Discard pending Administration edits and open this database?')))return;
    const id=await ChurchStore.newDatabase(next);
    await switchDatabase({id,name:next.name});
  }
  $('analyzeDb').onclick=()=>$('analysisFile').click();
  $('chooseImport').onclick=()=>$('databaseFile').click();
  $('analysisFile').onchange=e=>{
    const file=e.target.files[0];e.target.value='';if(!file)return;
    databaseAction(async()=>{
      $('sourceReport').textContent=Language.text('Analyzing {file}…',{file:file.name});
      try{await ChurchDatabase.load(file,text=>$('sourceReport').textContent=text);}
      catch(error){$('sourceReport').textContent=file.name+' — '+Language.text(error.message);}
    });
  };
  $('saveAnalysis').onclick=()=>{
    const body=$('sourceReport').textContent;
    if(!body){$('dbMessage').textContent=Language.text('Analyze a source database first.');return;}
    const url=URL.createObjectURL(new Blob([body],{type:'text/plain'})),a=document.createElement('a');
    a.href=url;a.download='Carillon-database-conversion-report.txt';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  };
  $('databaseFile').onchange=e=>{
    const file=e.target.files[0];e.target.value='';if(!file)return;
    databaseAction(async()=>{
      importPreview=null;$('dbPreview').hidden=true;$('dbMessage').textContent=Language.text('Reading {file}…',{file:file.name});
      importPreview=await ChurchDatabase.load(file);
      $('dbSummary').textContent=importPreview.name+' · '+Language.text('{count} playlist entries',{count:importPreview.songs.length})+' · '+Language.text('{count} enabled silence windows',{count:importPreview.rules.filter(r=>r.enabled!==false).length});
      $('dbPreview').hidden=false;$('dbMessage').textContent=Language.text('Ready to open a local copy. Your current database stays in the list.');
    });
  };
  $('discardImport').onclick=()=>{importPreview=null;$('dbPreview').hidden=true;$('dbMessage').textContent='';};
  $('useImported').onclick=()=>databaseAction(async()=>{if(importPreview)await installPlan(importPreview);});
  $('createDb').onsubmit=e=>{
    e.preventDefault();const name=$('dbName').value.trim();
    if(name)databaseAction(()=>installPlan({...fresh(name),playlistVersion:1}));
  };
  $('switchDb').onclick=()=>databaseAction(async()=>{
    const id=$('databaseList').value;if(id===dbId){$('dbMessage').textContent=Language.text('This database is already open.');return;}
    const entry=await ChurchStore.get(catalog,'entries',id);if(!entry)throw Error('This database is unavailable.');
    if(operatorTools.pending()&&!window.confirm(Language.text('Discard pending Administration edits and open this database?')))return;
    await switchDatabase(entry);
  });
  function relinkPaths(){
    return plan.songs.filter(s=>s.path!==starter && !OperatorTools.randomSong(s)).map(s=>s.path);
  }
  function recordingAvailable(path){
    const key=playKey({path});
    return (savedAudio.has(key)||media.has(key))&&!ambiguous.has(key)&&!conflictingPaths.has(key);
  }
  function relinkRemaining(){
    const missing=relinkPaths().filter(path=>!recordingAvailable(path)),remaining=missing.length;
    const unique=[...new Set(missing)].sort((a,b)=>a.localeCompare(b));
    $('relinkMissing').hidden=!remaining;
    $('relinkMissingSummary').textContent=Language.text('Show missing recordings')+' ('+unique.length+')';
    $('relinkMissingPaths').replaceChildren(...unique.map(text=>item(text)));
    return Language.text(remaining===1?'{count} playlist entry still needs a recording.':'{count} playlist entries still need a recording.',{count:remaining});
  }
  function renderRelinkChoices(choices){
    const area=$('relinkChoices');
    area.replaceChildren();area.hidden=!choices.length;
    if(!choices.length)return;
    const heading=document.createElement('p');
    heading.textContent=Language.text('Check these matches before linking. The original database path is shown above each choice.');
    area.append(heading);
    for(const {path,files} of choices){
      if(recordingAvailable(path))continue;
      const row=document.createElement('div'),label=document.createElement('label');
      const select=document.createElement('select'),button=document.createElement('button');
      label.textContent=path;label.append(select);
      select.add(new Option(Language.text('Choose the correct MP3'),''));
      files.forEach((file,i)=>select.add(new Option(file.webkitRelativePath||file.name,String(i))));
      button.type='button';button.textContent=Language.text('Link this recording');
      button.onclick=()=>{
        if(select.value===''){$('relinkMessage').textContent=Language.text('Choose a recording first.');return;}
        const file=files[Number(select.value)];
        databaseAction(async()=>{
          if(!recordingAvailable(path))await keepRecording(MusicRelink.key(path),file);
          row.remove();area.hidden=area.children.length===1;
          await prepareManual();
          $('relinkMessage').textContent=Language.text('Recording linked and kept for restart.')+' '+relinkRemaining();
        },'relinkMessage');
      };
      row.append(label,button);area.append(row);
    }
    area.hidden=area.children.length===1;
  }
  $('chooseRelinkFolder').hidden=!('webkitdirectory' in $('relinkFolder'));
  $('chooseRelinkFolder').onclick=()=>$('relinkFolder').click();
  $('chooseRelinkFiles').onclick=()=>$('relinkFiles').click();
  function relinkSelection(e){
    const folder=e.target.id==='relinkFolder',picked=Array.from(e.target.files);
    const files=picked.filter(MusicRelink.isMP3);
    e.target.value='';
    databaseAction(async()=>{
      const message=$('relinkMessage');
      if(folder&&picked.length&&!picked.some(file=>file.webkitRelativePath)){
        message.textContent=Language.text('The browser returned individual files instead of a folder. No recordings were changed.');
        return;
      }
      renderRelinkChoices([]);
      if(!files.length){message.textContent=Language.text('No MP3 files were found in that selection.')+' '+relinkRemaining();return;}
      const {matches,choices}=MusicRelink.analyze(relinkPaths(),files,recordingAvailable);
      let linked=0, failure='';
      for(const {path,file} of matches){
        message.textContent=Language.text('Copying matching recording {index} of {count} to this Windows browser…',{index:linked+1,count:matches.length});
        try{await keepRecording(MusicRelink.key(path),file);linked++;}
        catch(error){
          const reason=error.name==='QuotaExceededError'?'Browser storage is full':error.message;
          failure=' '+Language.text('Could not copy {file} ({reason}). Fix the problem, then select this folder again.',{file:file.name,reason:Language.text(reason)});break;
        }
      }
      renderRelinkChoices(choices);
      await prepareManual();
      message.textContent=Language.text(linked===1?'{count} recording linked and kept for restart.':'{count} recordings linked and kept for restart.',{count:linked})+' '+relinkRemaining()+
        (choices.length?' '+Language.text('Check the suggested matches below.'):'')+failure;
    },'relinkMessage');
  }
  $('relinkFolder').onchange=relinkSelection;
  $('relinkFiles').onchange=relinkSelection;
  $('linkSelected').onchange=e=>{
    const file=e.target.files[0],song=selected;e.target.value='';if(!file||!song)return;
    databaseAction(async()=>{
      if(!file.size||!file.name.toLowerCase().endsWith('.mp3'))throw Error('Choose an MP3 recording.');
      const key=MusicRelink.key(song.path);
      try{await keepRecording(key,file);}catch(error){throw Error(copyFailure(file,error));}
      prepareManual();relinkRemaining();$('dbMessage').textContent=Language.text('Recording linked to {song} and kept for restart.',{song:song.path});
    });
  };
  $('exportDb').onclick=()=>databaseAction(async()=>{
    const blob=await ChurchDatabase.exportFile(plan),url=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=url;a.download=(plan.name.replace(/[^a-z0-9 ._-]/gi,'_')||'Carillon')+'.db';
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    $('dbMessage').textContent=Language.text('Schedule copy prepared. Save the .db file in Files or Downloads.');
  });
  function resumeHint(){
    const pending=localStorage.getItem('carillon-win.resume.'+dbId)==='on'&&!armed;
    $('resumeSchedule').hidden=!pending||checkMode;
  }
  function rememberRunning(value){
    if(checkMode)return;
    if(value)localStorage.setItem('carillon-win.resume.'+dbId,'on');
    else localStorage.removeItem('carillon-win.resume.'+dbId);
    resumeHint();
  }
  $('resumeSchedule').onclick=()=>$('arm').click();
  async function restoreFile(key){
    if(media.has(key))return media.get(key);
    const info=savedAudio.get(key);
    if(!info)return;
    // Preloading and Play can request the same saved version simultaneously.
    if(loadingAudio.has(info))return loadingAudio.get(info);
    const pending=readRecording(key,info);
    loadingAudio.set(info,pending);
    try{return await pending;}finally{loadingAudio.delete(info);}
  }
  async function readRecording(key,info){
    let file=await read('profile',info.contentId?['pool-audio',info.contentId]:['audio',key]);
    if(file instanceof Blob){
      if(media.has(key)||info!==savedAudio.get(key))return;
      // Some older mono MPEG-2 Layer III encoders request scale factors even
      // when the frame contains zero audio bits. Chrome rejects these frames.
      // Only adjust the playback copy. Preserve timing, tags and bit reservoir.
      let header=new Uint8Array(await file.slice(0,10).arrayBuffer()),start=0;
      // Skip an ID3v2 tag by its declared size, without searching its artwork for frame markers.
      if(header.length===10&&header[0]===73&&header[1]===68&&header[2]===51&&
          header[3]>=2&&header[3]<=4&&header.subarray(6).every(v=>v<128)){
        start=10+header.subarray(6).reduce((size,v)=>size*128+v,0);
        if(header[3]===4&&(header[5]&16))start+=10;
        header=new Uint8Array(await file.slice(start,start+4).arrayBuffer());
      }
      if(header[0]===0xff&&header[1]===0xf3&&(header[3]&0xc0)===0xc0){
        const bytes=new Uint8Array(await file.arrayBuffer());
        const rates=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
        const frequency=[22050,24000,16000][(header[2]>>2)&3];
        let changed=false;
        for(let i=start;frequency&&i+13<=bytes.length;){
          const flags=bytes[i+2],rate=rates[flags>>4];
          if(bytes[i]!==0xff||bytes[i+1]!==0xf3||(bytes[i+3]&0xc0)!==0xc0||!rate||(flags&12)!==(header[2]&12))break;
          const length=Math.floor(72000*rate/frequency)+((flags>>1)&1);
          if(i+length>bytes.length)break;
          // Require zero part2_3_length, big_values and global_gain before
          // clearing just the nine scalefac_compress bits. No CRC is present.
          if(!(bytes[i+5]&127)&&!bytes[i+6]&&!bytes[i+7]&&!(bytes[i+8]&252)&&
              ((bytes[i+8]&3)||(bytes[i+9]&254))){
            bytes[i+8]&=252;bytes[i+9]&=1;changed=true;
          }
          i+=length;
        }
        if(changed)file=new Blob([bytes],{type:'audio/mpeg'});
      }
      if(media.has(key)||info!==savedAudio.get(key))return;
      // Large recordings can still play directly from browser storage.
      if(file.size>maxCachedBytes)return file;
      let bytes=file.size;
      for(const cached of media.values())bytes+=cached.size;
      for(const [old,cached] of media){
        if(media.size<8&&bytes<=maxCachedBytes)break;
        bytes-=cached.size;
        media.delete(old);
      }
      media.set(key,file);
      return file;
    }
    else if(info===savedAudio.get(key))savedAudio.delete(key);
  }
  const poolPrefix=folder=>'pool:'+JSON.stringify(String(folder||'').trim().normalize('NFC').replace(/\\/g,'/').replace(/\/+/g,'/').replace(/^(?:\.\/)+/,'').replace(/\/$/,'').toLowerCase())+':';
  function poolKeys(folder){
    if(!folder)return [];
    const prefix=poolPrefix(folder),collection=JSON.parse(prefix.slice(5,-1));
    const available=new Set([...savedAudio.keys(),...media.keys()]),result=new Set();
    for(const key of available){
      // Read old collection keys in place, so an update never has to recopy audio.
      const match=/^pool:("(?:[^"\\]|\\.)*"):/.exec(key);
      if(match){try{if(poolPrefix(JSON.parse(match[1]))===prefix)result.add(key);}catch{}}
    }
    // A deliberate replacement defines the whole collection. Ordinary
    // playlist links remain intact, but cannot reintroduce removed tracks.
    if([...result].some(key=>savedAudio.get(key)?.exclusive))return [...result];
    const linked=[];
    for(const song of plan.songs){
      if(song.path===starter||OperatorTools.randomSong(song))continue;
      const path=JSON.parse(poolPrefix(song.path).slice(5,-1)),separator=path.lastIndexOf('/');
      if(separator<0)continue;
      const directory=path.slice(0,separator);
      if(directory!==collection&&!directory.endsWith('/'+collection))continue;
      const explicit=MusicRelink.key(song.path),key=available.has(explicit)?explicit:filename(song.path);
      if(!available.has(key)||ambiguous.has(key)||conflictingPaths.has(key))continue;
      linked.push({directory,key,name:filename(song.path)});
    }
    const directories=new Set(linked.map(record=>record.directory));
    // A short folder name must not merge two different source directories.
    const pooledNames=new Set([...result].map(key=>filename(savedAudio.get(key)?.name||media.get(key)?.name||key)));
    for(const record of linked)if((record.directory===collection||directories.size===1)&&!pooledNames.has(record.name))result.add(record.key);
    return [...result];
  }
  function randomCollection(now){
    const row=OperatorTools.activeSlot(plan,now),keys=poolKeys(row.folder);
    if(!keys.length&&Number(row.slot)!==1){
      const fallback=OperatorTools.fallbackSlot(plan),other=poolKeys(fallback.folder);
      if(other.length)return {row:fallback,keys:other,emptySeason:row};
    }
    return {row,keys};
  }
  function playKey(song,now=new Date()){
    if(!OperatorTools.randomSong(song)){
      const explicit=MusicRelink.key(song.path);
      return savedAudio.has(explicit)||media.has(explicit)?explicit:filename(song.path);
    }
    const {keys}=randomCollection(now);
    return keys[Math.floor(Math.random()*keys.length)];
  }
  let preparedKey=null;
  function manualKey(song){return OperatorTools.randomSong(song)?preparedKey:playKey(song);}
  function recordingTitle(song,key){
    if(!OperatorTools.randomSong(song))return title(song.path);
    const info=savedAudio.get(key)||media.get(key);return info?title(info.name):title(song.path);
  }
  async function prepareManual(){
    const song=selected;if(!song)return;
    const key=preparedKey=playKey(song);
    if(!media.has(key)&&savedAudio.get(key)?.size<=maxCachedBytes){
      try{await restoreFile(key);}catch(e){if(song===selected)status('Saved MP3 unavailable. Select it again using Add files.');}
    }
  }
  const operatorApi={
    plan:()=>plan, save, starter:starterSong, poolKeys,randomCollection,
    emailDatabase:()=>db,emailEnabled:()=>!checkMode,emailRevision:()=>revision,emailNotice:history,
    async reportAdministration(){
      const entries=await read('profile','administrationHistory');
      return Array.isArray(entries)?entries.slice(0,10):[];
    },
    reportHistory(){
      const oldest=new Date();oldest.setDate(oldest.getDate()-30);
      const cutoff=IDBKeyRange.lowerBound(String(oldest.getTime()));
      return new Promise((resolve,reject)=>{
        const result=[],request=db.transaction('history').objectStore('history').openCursor(cutoff,'prev');
        request.onsuccess=()=>{
          const cursor=request.result;
          if(!cursor||result.length>=20){resolve(result);return;}
          const at=Number(String(cursor.key).split('-')[0]),text=ChurchStore.activityText(String(cursor.value),at);
          if(text)result.push({at,text});
          cursor.continue();
        };
        request.onerror=()=>reject(request.error);
      });
    },
    reportState(){
      return {plan,now:new Date()};
    },
    async edit(action){
      if(armed||busy||editingLocked)throw Error('Stop playback and the schedule before editing.');
      if(!canLeave())return;
      try{editingLocked=true;controls();return await action();}
      finally{editingLocked=false;prepareManual();controls();}
    }
  };
  operatorApi.email=CarillonEmail.init(operatorApi);
  const operatorTools=OperatorTools.init(operatorApi);
  const admin=Administration.init({showPanel,prepareFontCheck:operatorTools.prepareFontCheck,plan:()=>plan,save,canEdit:()=>!armed&&!busy&&!editingLocked&&canLeave()});
  async function init(){
    if(!checkMode){
      catalog=await ChurchStore.open('carillon-win-web-directory-v1',true);
      dbId=await ChurchStore.get(catalog,'settings','active')||ChurchStore.original;
    }
    db=await ChurchStore.open(checkMode?'carillon-win-web-overnight-v1':dbId);
    if(!checkMode){
      (await ChurchStore.info(db)).forEach(info=>savedAudio.set(info.key,info));
      const saved=await read('profile','lastPlayback');
      if(saved&&typeof saved.name==='string'&&Number.isFinite(saved.at))lastPlayback=saved;
      showLastPlayback();
      resumeHint();
    }
    const stored=await read('profile','current');if(stored){plan=stored.plan;revision=stored.revision;}
    if(!checkMode){
      if(!stored)plan=fresh(Language.text('My organization'));
      if(!plan.playlistVersion && !plan.songs.length)plan.songs.push(starterSong());
      plan.playlistVersion=1;
      const pending=await read('profile','emailConnectionPending');
      if(pending){
        await ChurchStore.write(catalog,['settings'],tx=>{
          const settings=tx.objectStore('settings'),saved=settings.get('emailConnection');
          saved.onsuccess=()=>{
            if(JSON.stringify(saved.result??null)===JSON.stringify(pending.previous))settings.put(pending.value,'emailConnection');
          };
        });
        await ChurchStore.write(db,['profile'],tx=>tx.objectStore('profile').delete('emailConnectionPending'));
      }
      emailConnection=await ChurchStore.get(catalog,'settings','emailConnection');
      if(emailConnection===undefined){
        let legacy;
        try{CarillonEmail.settings(plan.mail||{});legacy={gateway_url:plan.mail.gateway_url.trim(),gateway_key:plan.mail.gateway_key.trim()};}catch(error){/* An unconfigured database must not replace a saved installation connection. */}
        if(legacy){
          await ChurchStore.write(catalog,['settings'],tx=>{
            const settings=tx.objectStore('settings'),saved=settings.get('emailConnection');
            saved.onsuccess=()=>{if(saved.result===undefined)settings.put(legacy,'emailConnection');};
          });
          emailConnection=await ChurchStore.get(catalog,'settings','emailConnection');
        }
      }
      if(emailConnection!==undefined)plan={...plan,mail:{...plan.mail,...emailConnection}};
    }
    try{player.volume=.5;$('volume').hidden=player.volume!==.5;player.volume=1;}catch(e){$('volume').hidden=true;}
    $('hardwareVolume').hidden=!$('volume').hidden;
    if(checkMode && plan){
      gapCount=await read('profile','checkGaps')||0;
      const records=await new Promise((ok,no)=>{const req=db.transaction('played').objectStore('played').getAll();req.onsuccess=()=>ok(req.result);req.onerror=()=>no(req.error);});
      records.filter(r=>r.revision===revision).forEach(r=>observations.set(r.at,r));
      status('Saved results from the last check. This window is stopped.');
    }
    initializing=false;render();
    if(!checkMode)operatorApi.email.show().catch(error=>$('emailDeliveryStatus').textContent=error.message);
    const landing=new URLSearchParams(location.search).get('open');
    if(!checkMode&&['system','reports'].includes(landing)){
      window.history.replaceState(null,'','./');
      openPanel(document.querySelector('nav [data-panel='+landing+'Panel]'));
    }
    const logStore=db.transaction('history').objectStore('history');
    const req=logStore.openCursor(null,'prev'),recent=[];
    req.onsuccess=()=>{
      const cursor=req.result;
      if(cursor&&recent.length<1000){
        if(!checkMode&&!lastPlayback){
          const match=/(?: · (?:Started|Played) | - Played Song: )([\s\S]+)$/.exec(cursor.value);
          const at=Number(String(cursor.key).split('-')[0]);
          if(match&&Number.isFinite(at)){lastPlayback={name:match[1],at};showLastPlayback();}
        }
        const at=Number(String(cursor.key).split('-')[0]),text=ChurchStore.activityText(String(cursor.value),at);
        const cutoff=new Date();cutoff.setDate(cutoff.getDate()-30);
        if(text&&(!Number.isFinite(at)||at>=cutoff.getTime()))recent.push({text,at});cursor.continue();
      }
      else $('log').replaceChildren(...recent.map(({text,at})=>item(text,at)));
    };
    if(!('serviceWorker' in navigator))throw Error('Offline mode unavailable.');
    await navigator.serviceWorker.register('sw.js');const reg=await navigator.serviceWorker.ready;
    const channel=new MessageChannel();channel.port1.onmessage=e=>{checkReady=e.data.ready;controls();offlineLabel=e.data.ready?'Ready to open offline on this device.':'Offline setup incomplete.';$('offline').textContent=Language.text(offlineLabel);};reg.active.postMessage('check',[channel.port2]);
  }
  document.addEventListener('app-language',()=>{
    const language=Language.snapshot();
    for(const line of $('log').children)line.textContent=language.entry(line.originalEntry,line.dataset.at);
    $('offline').textContent=Language.text(offlineLabel);
    status(lastStatus,statusValues);
    clockTime=null;lastSecond='';
    if(!plan||checkMode)return;
    // Refresh captions without resetting edited fields or rebuilding the playing schedule.
    $('mute').textContent=Language.text(userMuted?'Unmute':'Mute');
    $('pause').textContent=Language.text(busy&&player.paused?'Resume playback':'Pause playback');
    if(!selected||selected.path===starter)$('selectedTitle').textContent=Language.text(selected?'Starter chime':'Select a song');
    renderSongs();
    scheduleRenderedView=null;
    refresh(new Date());
  });
  init().catch(e=>{if(checkMode){$('overnight').hidden=false;status(e.message);}report(e.message);offlineLabel='Setup incomplete.';$('offline').textContent=Language.text(offlineLabel);});
})();

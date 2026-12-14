'use strict';
// The page supplies the English defaults. Bind only the original interface text,
// before the database adds names, recordings, or addresses to the page.
const Language=(()=>{
  const picker=document.getElementById('languagePicker');
  const codes=new Set(Array.from(picker.options,option=>option.value));
  const preference='carillon-win-web.language';
  let strings={},request=0,currentLanguage,selectedCode='en',direction='ltr';
  function text(key,values,pack=strings){
    const result=Object.hasOwn(pack,key)?pack[key]:key;
    return values?result.replace(/\{(\w+)\}/g,(token,name)=>Object.hasOwn(values,name)?values[name]:token):result;
  }

  const labels=[];
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  while(walker.nextNode()){
    const node=walker.currentNode,key=node.data.trim();
    if(!/[a-z]/i.test(key)||node.parentElement.closest('script,noscript,[translate=no]'))continue;
    const source=node.data;
    const product='Westminster Chimes and Carillon Bells';
    if(key.includes(product)){
      labels.push(()=>{node.data=text(key.replace(product,'{app}'),{app:product});});
      continue;
    }
    labels.push(()=>{if(node.isConnected)node.data=source.replace(key,()=>text(key));});
  }
  for(const el of document.querySelectorAll('[title],[aria-label],[placeholder]')){
    for(const name of ['title','aria-label','placeholder']){
      const key=el.getAttribute(name);
      if(!key)continue;
      const slot=key.match(/^Play time (\d+)$/);
      labels.push(()=>el.setAttribute(name,slot?text('Play time {number}',{number:slot[1]}):text(key)));
    }
  }

  let initial;
  try{initial=localStorage.getItem(preference);}catch{/* Browser storage may be disabled. */}
  if(!codes.has(initial)){
    initial='en';
    for(const tag of navigator.languages?.length?navigator.languages:[navigator.language]){
      try{
        const locale=new Intl.Locale(tag);
        const code=locale.language==='zh'?(locale.maximize().script==='Hant'?'zh-TW':'zh-CN'):
          locale.language==='fil'?'tl':locale.language;
        if(codes.has(code)){initial=code;break;}
      }catch{/* Try the next browser preference. */}
    }
  }

  async function select(code,save){
    const current=++request;
    let next={};
    try{
      const response=await fetch('languages/'+code+'.json',{signal:AbortSignal.timeout(5000)});
      if(!response.ok)throw Error();
      next=await response.json();
      if(!next?.Language||!next.Save)throw Error();
    }catch{
      if(current!==request)return;
      if(save){
        picker.value=document.documentElement.lang;
        document.getElementById('state').textContent=text('Unable to open the language file. Please try again when online.');
        return;
      }
      code='en';next={};
    }
    if(current!==request)return;
    strings=next;selectedCode=code;currentLanguage=null;
    direction=['ar','fa','he','ps','ur'].includes(code)?'rtl':'ltr';
    document.documentElement.dir=direction;
    document.documentElement.lang=picker.value=code;
    for(const apply of labels)apply();
    if(save){
      try{localStorage.setItem(preference,code);}catch{/* Keep the selection for this session. */}
      document.dispatchEvent(new Event('app-language'));
    }
  }
  picker.value=initial;
  picker.disabled=true;
  const ready=select(initial,false).finally(()=>{picker.disabled=false;});
  picker.onchange=()=>select(picker.value,true);

  // Keep one language for the whole report, even if the user switches while
  // the history is being read. Only the displayed copy of a log is localized.
  function snapshot(){
    if(currentLanguage)return currentLanguage;
    const code=selectedCode,dir=direction,pack=strings;
    const locale=navigator.languages?.find(tag=>tag.toLowerCase().split('-')[0]===code)||code;
    const translate=(key,values)=>text(key,values,pack);
    const dateTime=new Intl.DateTimeFormat(locale,{year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',second:'2-digit'});
    const clock=new Intl.DateTimeFormat(locale,{hour:'numeric',minute:'2-digit',second:'2-digit'});
    function time(value){
      if(!clock.resolvedOptions().hour12)return value;
      const [h,m,s=0]=value.split(':').map(Number);
      return clock.format(new Date(2000,0,1,h,m,s));
    }

    // Match only phrases emitted by the scheduler. Substitutions such as
    // song titles, folder names and silence purposes are always literal.
    const patterns=[
      [/^Played Song: (.+)$/,'Played Song: {song}','song'],
      [/^Skipped scheduled song during silence: (.+)$/,'Skipped scheduled song during silence: {song}','song'],
      [/^Silence started: (.+)$/,'Silence started: {reason}','reason'],
      [/^Total Songs played yesterday: (\d+)$/,'Total Songs played yesterday: {count}','count'],
      [/^Song schedule saved: (.+)$/,'Song schedule saved: {song}','song'],
      [/^Playlist entry removed: (.+)$/,'Playlist entry removed: {song}','song'],
      [/^Added (\d+) playlist entries\.$/,'Added {count} playlist entries.','count'],
      [/^Select the MP3 for (.+)$/,'Select the MP3 for {song}','song'],
      [/^More than one recording uses this filename: (.+)$/,'More than one recording uses this filename: {file}','file'],
      [/^Morning report was rejected \(HTTP (\d+)\)\. Check email delivery settings\.$/,'Morning report was rejected (HTTP {code}). Check email delivery settings.','code']
    ];
    const failures=['Could not enable the schedule:','Could not enable the bell schedule:','Manual playback failed:',
      'Scheduled playback failed:','Repeated playback failed:','Could not resume playback:','Daily maintenance failed:',
      'Calendar update failed.','Morning report needs attention:'];
    function message(source){
      if(!source||code==='en')return source;
      if(Object.hasOwn(pack,source))return pack[source];
      for(const [pattern,key,field] of patterns){
        const match=pattern.exec(source);
        if(match)return translate(key,{[field]:match[1]});
      }
      let match=/^Scheduled playback time (\d\d:\d\d:\d\d) · (\d+) ms after scheduled time$/.exec(source);
      if(match)return translate('Scheduled playback time')+' '+match[1]+' · '+match[2]+' '+translate('ms after scheduled time');
      match=/^(Add MP3s to the active Random music collection\.) Active random collection: (.+)\.$/.exec(source);
      if(match)return translate(match[1])+' '+translate('Active random collection: {folder}.',{folder:match[2]==='(not configured)'?translate(match[2]):match[2]});
      match=/^Stopped (.+) during silence: (.+)$/.exec(source);
      if(match)return translate('Stopped {song} during silence: {reason}',{song:match[1],reason:match[2]});
      match=/^Administration settings saved: (.+)\.$/.exec(source);
      if(match)return translate('Administration settings saved: {panels}.',{panels:match[1].split(', ').map(key=>translate(key)).join(', ')});
      match=/^Morning report is scheduled for (\d\d:\d\d) local time\.$/.exec(source);
      if(match)return translate('Morning report is scheduled for {time} local time.',{time:time(match[1])});
      // The subject records what was actually sent, including its original language.
      match=/^(Email sent|Email failed|Email acceptance uncertain|Email waiting to retry): (.+) \[([^;]+); created (.+?)\](.*)$/.exec(source);
      if(match){
        const suffix=match[5].replace('Gateway unavailable.',translate('Gateway unavailable.'))
          .replace('expired after seven days',translate('expired after seven days'));
        return translate(match[1]+': {subject}',{subject:match[2]})+' ['+translate(match[3])+'; '+translate('created {date}',{date:match[4]})+']'+suffix;
      }
      if(source.startsWith('ERROR: '))return translate('Error: {detail}',{detail:message(source.slice(7))});
      for(const prefix of ['Could not start audio.','Could not start check.']){
        if(source.startsWith(prefix+' '))return translate(prefix)+' '+message(source.slice(prefix.length+1));
      }
      for(const prefix of failures){
        if(!source.startsWith(prefix+' '))continue;
        const detail=source.slice(prefix.length+1);
        const parts=/^(.+) Active random collection: (.+)\.$/.exec(detail);
        if(parts)return translate(prefix+' {detail}',{detail:message(parts[1])})+' '+
          translate('Active random collection: {folder}.',{folder:parts[2]==='(not configured)'?translate(parts[2]):parts[2]});
        return translate(prefix+' {detail}',{detail:message(detail)});
      }
      return source;
    }
    function entry(source,at,admin=false){
      if(!source||code==='en')return source;
      const parts=admin?/^(.+?) · (.*)$/.exec(source):/^(\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}:\d{2}) - (.*)$/.exec(source);
      if(!parts)return message(source);
      const stamp=at!=null&&Number.isFinite(new Date(Number(at)).getTime())?dateTime.format(Number(at)):parts[1];
      return stamp+(admin?' · ':' - ')+message(parts[2]);
    }
    currentLanguage={code,dir,locale,text:translate,message,entry,time};
    return currentLanguage;
  }
  return {text,ready,snapshot};
})();

'use strict';
const SystemReport = (() => {
  const $=id=>document.getElementById(id);
  function build(state,history,administration,language){
    const {plan,now}=state;
    const today=BellSchedule.dailyEvents(plan,now,true);
    // The mail gateway recognizes the original English headings and 24-hour times.
    const english=language.code==='en';
    const lines=[english?'CARILLON BELLS — DAILY REPORT':'Westminster Chimes and Carillon Bells — '+language.text('Daily report'),
      plan.name,now.toLocaleString(language.locale)];
    lines.push('',english?"── Today's schedule ──":'── '+language.text('Today’s schedule')+' ──');
    if(!today.length)lines.push(language.text('No scheduled songs today.'));
    else if(!english&&today.some(event=>event.song))
      lines.push(['Time','Song','Playlist','Times to play'].map(key=>language.text(key)).join(' | '));
    for(const event of today){
      const time=english?event.time:language.time(event.time);
      if(event.kind==='silence'){
        const continuation=[event.continuesBefore?language.text('continues from yesterday'):'',event.continuesAfter?language.text('continues tomorrow'):''].filter(Boolean).join('; ');
        lines.push(time+' – '+(english?event.endTime:language.time(event.endTime))+' · '+language.text('Silence')+': '+event.label+(continuation?' ('+continuation+')':''));
        continue;
      }
      const song=event.song,title=song.path==='@starter'?language.text('Starter chime'):BellSchedule.title(song.path);
      lines.push(time+' | '+title+' | '+song.playlist+' | ×'+(song.repeats||1));
    }
    lines.push('','── '+language.text('Administration — last 10 entries')+' ──');
    if(!Array.isArray(administration))lines.push(language.text('Administration activity could not be read.'));
    else if(!administration.length)lines.push(language.text('No administration entries recorded yet.'));
    else for(const entry of administration.slice(0,10))lines.push(language.entry(entry.text,entry.at,true));
    lines.push('','── '+language.text('Activity log — last 20 entries')+' ──');
    const activity=Array.isArray(history)?history.map(({text,at})=>({text:ChurchStore.activityText(text,at),at})).filter(entry=>entry.text).slice(0,20):null;
    if(!activity)lines.push(language.text('The playback activity log could not be read.'));
    else if(!activity.length)lines.push(language.text('No playback activity entries recorded yet.'));
    else for(const entry of activity)lines.push(language.entry(entry.text,entry.at));
    return lines.join('\n');
  }
  async function text(api,state=api.reportState(),language=Language.snapshot()){
    const [history,administration]=await Promise.all([api.reportHistory().catch(()=>null),
      api.reportAdministration?api.reportAdministration().catch(()=>null):Promise.resolve([])]);
    return build(state,history,administration,language);
  }
  function init(api){
    let generation=0,currentFile=null;
    function ready(file){
      currentFile=file;$('saveReport').disabled=$('htmlReport').disabled=!file;
    }
    async function refresh(){
      const serial=++generation,language=Language.snapshot();
      ready(null);$('reportText').textContent=language.text('Preparing daily report…');
      try{
        const state=api.reportState(),content=await text(api,state,language);
        if(serial!==generation)return;
        const filename=(state.plan.name.replace(/[^\w.-]+/g,'-').slice(0,64)||'Church')+'-Carillon-daily-report-'+BellSchedule.dateKey(state.now)+'.txt';
        ready(new File([content],filename,{type:'text/plain'}));$('reportText').textContent=content;
      }catch(error){if(serial===generation)$('reportText').textContent=language.text('Could not prepare daily report.')+' '+language.message(error.message);}
    }
    document.addEventListener('app-language',()=>{if($('reportPreview').open)refresh();});
    $('refreshReport').onclick=refresh;
    function download(blob,filename){
      const url=URL.createObjectURL(blob),a=document.createElement('a');
      a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    $('saveReport').onclick=()=>{if(currentFile)download(currentFile,currentFile.name);};
    $('htmlReport').onclick=()=>{
      if(!currentFile)return;
      const language=Language.snapshot();
      const page=document.implementation.createHTMLDocument('Westminster Chimes and Carillon Bells — '+language.text('Daily report'));
      page.documentElement.lang=language.code;
      page.documentElement.dir=language.dir;
      const charset=page.createElement('meta'),viewport=page.createElement('meta'),pre=page.createElement('pre');
      charset.setAttribute('charset','utf-8');viewport.name='viewport';viewport.content='width=device-width,initial-scale=1';
      page.head.prepend(charset,viewport);
      pre.style.cssText='white-space:pre-wrap;overflow-wrap:anywhere;font:20px/1.55 system-ui,sans-serif;max-width:75em;margin:2em auto;padding:1em';
      pre.textContent=$('reportText').textContent;page.body.append(pre);
      const html='<!doctype html>'+page.documentElement.outerHTML;
      download(new Blob([html],{type:'text/html'}),currentFile.name.replace(/\.txt$/,'.html'));
    };
    return refresh;
  }
  return {init,text};
})();

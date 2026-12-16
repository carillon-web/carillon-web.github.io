'use strict';
const OperatorTools=(()=>{
  const $=id=>document.getElementById(id);
  function randomSong(song){return /random music generator/i.test(BellSchedule.title(song.path));}
  function activeSlot(plan,now){
    const slots=(plan.rotation||[]).slice().sort((a,b)=>a.slot-b.slot);
    const day=BellSchedule.dateKey(now).slice(5);
    const matched=slots.find(row=>{
      if(Number(row.slot)===1||!String(row.folder||'').trim()||!row.start||!row.end)return false;
      const values=[row.start,row.end].map(value=>{
        const annual=/^(\d{1,2})[\/-](\d{1,2})$/.exec(String(value).trim());
        return ChurchDatabase.dateValue(annual?'2000-'+annual[1]+'-'+annual[2]:value).slice(5);
      });
      const [start,end]=values;
      return start<=end?day>=start&&day<=end:day>=start||day<=end;
    });
    if(matched)return matched;
    return fallbackSlot(plan);
  }
  function fallbackSlot(plan){
    const first=(plan.rotation||[]).find(r=>Number(r.slot)===1);
    return first?.folder?first:{slot:1,folder:plan.fallbackFolder||''};
  }
  function init(api){
    const get=api.plan;
    const showReport=SystemReport.init(api);
    const editor=V9Editor.init(api,showReport);
    let randomStatusKey;
    function message(s){$('toolsMessage').textContent=Language.text(s);$('toolsMessage').hidden=!s;}
    $('addGenerator').onclick=()=>api.edit(async()=>{
      const old=get().songs.find(randomSong);if(old)return 'Random Music Generator is already in the playlist.';
      const song={...api.starter(),path:'Random Music Generator.mp3'};
      await api.save({...get(),songs:[...get().songs,song]},false,'Random Music Generator added to the playlist.');return 'Random Music Generator added. Select it in the playlist to set its times.';
    }).then(s=>{if(s)message(s);}).catch(e=>message(e.message));
    function draw(){
      if(!$('overlay').hidden&&!$('clockPanel').hidden)BellClock.draw($('clockFace'),get().handStyle||0,new Date());
      if(!$('overlay').hidden&&!$('randomPanel').hidden){
        const now=new Date(),key=BellSchedule.dateKey(now)+'|'+api.emailRevision()+'|'+document.documentElement.lang;
        if(key===randomStatusKey)return;
        const {row,keys,emptySeason}=api.randomCollection(now),count=keys.length;
        const text=(emptySeason?Language.text('{folder} has no linked MP3s.',{folder:emptySeason.folder})+' ':'')+
          Language.text('Active today: {folder} (slot {slot}).',{folder:row.folder||Language.text('No collection configured'),slot:row.slot})+' '+
          Language.text(count===1?'{count} recording ready.':'{count} recordings ready.',{count})+
          (count?'':' '+Language.text('Choose MP3s for this collection, or link its scheduled recordings.'));
        $('randomStatus').textContent=text;randomStatusKey=key;
        for(const line of $('randomRows').rows)line.classList.toggle('currentPool',Number(line.dataset.slot)===Number(row.slot));
      }
    }
    document.addEventListener('app-language',draw);
    function open(panel){
      message('');document.querySelector('.dialog').classList.toggle('wideClock',panel==='clockPanel');
      if(panel==='randomPanel')randomStatusKey=null;
      editor.open(panel);draw();
    }
    return {open,draw,lock:editor.lock,begin:editor.begin,prepareFontCheck:editor.prepareFontCheck,canClose:editor.canClose,pending:editor.pending,emailBusy:editor.emailBusy,canNavigate:editor.canNavigate};
  }
  return {init,activeSlot,fallbackSlot,randomSong};
})();

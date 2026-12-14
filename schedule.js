// Based on Carillon Bells v9 Domain.cs and CarillonRuntime.cs.
'use strict';
const BellSchedule = (() => {
  const pad = n => String(n).padStart(2,'0');
  const dateKey = d => [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
  const timeKey = d => [d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join(':');
  const weekday = d => (d.getDay()+6)%7;
  const title = path => path.split(/[\\/]/).pop().replace(/\.mp3$/i,'');
  const ordinal = (a,b) => a < b ? -1 : a > b ? 1 : 0;
  function timeValue(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number') {
      const seconds = Math.round(Math.abs(v%1)*86400)%86400;
      return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(pad).join(':');
    }
    const m = /^(?:\d{4}-\d{2}-\d{2}[T ])?(\d{1,2})[:.](\d{2})(?:[:.](\d{2})(?:\.\d+)?)?\s*(AM|PM)?$/i.exec(String(v).trim());
    if (!m || +m[1]>23 || +m[2]>59 || +(m[3]||0)>59 || (m[4] && (+m[1]<1 || +m[1]>12))) throw Error('Unrecognized time: '+v);
    let h=+m[1];
    if(m[4]) h=h%12+(m[4].toUpperCase()==='PM'?12:0);
    return [h,+m[2],+(m[3]||0)].map(pad).join(':');
  }
  function silence(plan,date,inclusive=false) {
    const day=weekday(date),time=timeKey(date),stamp=dateKey(date)+'T'+time;
    const labels=new Set();
    for (const r of plan.rules) {
      if(r.enabled===false||!r.start||!r.end||r.start===r.end) continue;
      const beforeEnd=inclusive ? time<=r.end : time<r.end;
      const active=r.start<r.end ? r.days[day] && time>=r.start && beforeEnd :
        (r.days[day] && time>=r.start)||(r.days[(day+6)%7] && beforeEnd);
      if(active) labels.add(r.label||'Silence window');
    }
    for(const w of plan.windows)if(stamp>=w.begin && stamp<w.end)labels.add(w.label||'Silence window');
    return [...labels].join('; ');
  }
  function dailyEvents(plan, date, includeSilence=false) {
    const key=dateKey(date),day=weekday(date),events=[];
    for(const song of plan.songs){
      if(!song.from||!song.to||key<song.from||key>song.to||!song.days[day]) continue;
      for(const time of new Set(song.times.filter(Boolean))){
        const at=new Date(date.getFullYear(),date.getMonth(),date.getDate(),...time.split(':').map(Number));
        if(timeKey(at)!==time||silence(plan,at)) continue;
        events.push({song,time,at:at.getTime(),id:JSON.stringify([key,time,song.playlist,song.path])});
      }
    }
    if(includeSilence){
      const year=date.getFullYear(),month=date.getMonth(),number=date.getDate();
      const dayStart=new Date(year,month,number).getTime(),dayEnd=new Date(year,month,number+1).getTime(),periods=[];
      const startStamp=dateKey(new Date(dayStart))+'T00:00:00',endStamp=dateKey(new Date(dayEnd))+'T00:00:00';
      const offsets=new Set([new Date(dayStart).getTimezoneOffset()]),changes=[dayStart,dayEnd];
      for(let at=dayStart;at<dayEnd;at=Math.min(at+3600000,dayEnd)){
        const next=Math.min(at+3600000,dayEnd),before=new Date(at).getTimezoneOffset(),after=new Date(next).getTimezoneOffset();
        offsets.add(after);
        if(before===after)continue;
        let low=Math.floor(at/1000),high=Math.floor(next/1000);
        while(high-low>1){
          const middle=Math.floor((low+high)/2);
          if(new Date(middle*1000).getTimezoneOffset()===before)low=middle;else high=middle;
        }
        changes.push(high*1000);
      }
      for(const [i,r] of plan.rules.entries()){
        if(r.enabled===false||!r.start||!r.end||r.start===r.end)continue;
        for(const offset of [-1,0]){
          if(!r.days[(day+offset+7)%7])continue;
          const start=dateKey(new Date(year,month,number+offset))+'T'+r.start;
          const end=dateKey(new Date(year,month,number+offset+(r.start>r.end?1:0)))+'T'+r.end;
          periods.push({label:r.label||'Silence window',start,end,key:JSON.stringify(['weekly',r.id??i,start,end])});
        }
      }
      for(const [i,w] of plan.windows.entries()){
        const start=w.begin,end=w.end;
        periods.push({label:w.label||'Silence window',start,end,key:JSON.stringify(['dated',w.id??w.label??i,start,end])});
      }
      for(const period of periods){
        if(!(typeof period.start==='string'&&typeof period.end==='string'&&period.start<period.end&&period.start<endStamp&&period.end>startStamp))continue;
        const bounds=[Date.parse(period.start+'Z'),Date.parse(period.end+'Z')];
        if(bounds.some(value=>!Number.isFinite(value)))continue;
        const points=new Set(changes),spans=[];
        for(const bound of bounds)for(const offset of offsets){
          const at=bound+offset*60000;
          if(at>dayStart&&at<dayEnd)points.add(at);
        }
        const ordered=[...points].sort((a,b)=>a-b);
        for(let i=0;i<ordered.length-1;i++){
          const at=ordered[i],endAt=ordered[i+1],local=new Date(at),stamp=dateKey(local)+'T'+timeKey(local);
          if(stamp<period.start||stamp>=period.end)continue;
          const previous=spans[spans.length-1];
          if(previous&&previous.endAt===at)previous.endAt=endAt;else spans.push({at,endAt});
        }
        for(const [i,{at,endAt}] of spans.entries())events.push({kind:'silence',label:period.label,time:timeKey(new Date(at)),
          endTime:endAt===dayEnd?'24:00:00':timeKey(new Date(endAt)),at,endAt,key:i?period.key+':'+at:period.key,
          continuesBefore:period.start<startStamp,continuesAfter:period.end>endStamp});
      }
    }
    return events.sort((a,b)=>{
      if(a.at!==b.at)return a.at-b.at;
      if(a.kind==='silence'||b.kind==='silence')return a.kind===b.kind?ordinal(a.label,b.label)||ordinal(a.key,b.key):a.kind==='silence'?-1:1;
      return ordinal(a.song.playlist,b.song.playlist)||ordinal(a.song.path,b.song.path);
    });
  }
  return {dailyEvents,silence,dateKey,timeKey,timeValue,title};
})();

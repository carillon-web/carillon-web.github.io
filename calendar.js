'use strict';
// Annual dates and group synchronization follow v9 CalendarRules and CarillonRepository.
const ChurchCalendar=(()=>{
  const key=BellSchedule.dateKey, floor=Math.floor;
  function easter(year){
    const a=year%19,b=floor(year/100),c=year%100,d=floor(b/4),e=b%4,f=floor((b+8)/25);
    const g=floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,i=floor(c/4),k=c%4;
    const l=(32+2*e+2*i-h-k)%7,m=floor((a+11*h+22*l)/451),n=h+l-7*m+114;
    return new Date(year,floor(n/31)-1,n%31+1);
  }
  function offset(date,days){return new Date(date.getFullYear(),date.getMonth(),date.getDate()+days);}
  function nextRange(range,today){
    const year=today.getFullYear(),dates=range(year);
    return !dates||key(dates[1])>=key(today)?dates:range(year+1);
  }
  function seasonal(name,today){
    const fixed={'christmas eve':[12,24],'epiphany':[1,6],'independence day':[7,4],"new year's day":[1,1],
      'nine eleven':[9,11],"valentine's day":[2,14],'veterans day':[11,11]};
    const kind=name.trim().toLowerCase();
    return nextRange(year=>{
      let date;
      if(kind==='christmas')return [new Date(year,11,22),new Date(year,11,26)];
      if(kind==='easter')date=easter(year);
      else if(kind==='thanksgiving'){date=new Date(year,10,1);date=offset(date,(4-date.getDay()+7)%7+21);}
      else if(kind==='memorial day'){date=new Date(year,4,31);date=offset(date,-((date.getDay()+6)%7));}
      else if(fixed[kind])date=new Date(year,fixed[kind][0]-1,fixed[kind][1]);
      return date?[date,date]:null;
    },today);
  }
  function holyDates(settings,today){
    const next=nextRange(year=>[easter(year),easter(year)],today)[0];
    const souls=nextRange(year=>[new Date(year,10,2),new Date(year,10,2)],today)[0];
    return {...settings,ash_wed_begin:key(offset(next,-46)),ash_wed_end:key(offset(next,-46)),
      holy_thu_begin:key(offset(next,-3)),holy_sat_end:key(offset(next,-1)),all_souls_day:key(souls)};
  }
  function sync(plan){
    const groups=new Map((plan.groups||[]).filter(g=>g.name.trim().toLowerCase()!=='daily list').map(g=>[g.name.trim().toLowerCase(),g]));
    let changed=false;
    const songs=plan.songs.map(song=>{
      const group=groups.get(song.group.trim().toLowerCase());if(!group)return song;
      const from=ChurchDatabase.dateValue(group.start),to=ChurchDatabase.dateValue(group.end),time=BellSchedule.timeValue(group.time);
      const times=time?[time]:[];
      if(song.from===from&&song.to===to&&String(song.times)===String(times))return song;
      changed=true;return {...song,from,to,times};
    });
    return changed?{...plan,songs}:plan;
  }
  function recalculateGroups(plan,now){
    const groups=(plan.groups||[]).map(g=>{
      const dates=seasonal(g.name,now);return dates?{...g,start:key(dates[0]),end:key(dates[1])}:g;
    });
    return sync({...plan,groups});
  }
  return {holyDates,recalculateGroups,sync};
})();

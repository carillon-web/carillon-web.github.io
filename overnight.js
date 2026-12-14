'use strict';
// Use dated entries in the ordinary church scheduler so crossing midnight exercises
// the same queue rebuild, silence checks, dispatch claims and audio player.
const Overnight = (() => {
  function makePlan(start) {
    const first = new Date(Math.ceil((start.getTime() + 15000) / 1000) * 1000);
    const morning = new Date(first);
    morning.setHours(8,0,0,0);
    if (morning.getTime() <= first.getTime() + 5000) morning.setDate(morning.getDate()+1);
    const tomorrow = new Date(morning);
    tomorrow.setDate(tomorrow.getDate()+1);
    const dates = [first];
    for (let hour = 8; hour < 20; hour++) {
      const at = new Date(morning);
      at.setHours(hour); dates.push(at);
    }
    dates.push(tomorrow);
    const checkpoints = dates.map(d=>d.getTime());
    const songs = dates.map(d=>({
      path:'@starter',playlist:'Overnight check',group:'Daily List',custom:true,
      from:BellSchedule.dateKey(d),to:BellSchedule.dateKey(d),days:Array(7).fill(true),
      times:[BellSchedule.timeKey(d)],repeats:1
    }));
    return {name:'Overnight check',songs,rules:[],windows:[],checkpoints};
  }
  function describe(plan, observations, running) {
    const time = value=>new Date(value).toLocaleString(document.documentElement.lang);
    let finished=0, largestDelay=0;
    const messages=plan.checkpoints.map(at=>{
      const record=observations.get(at)||{};
      let state;
      if(record.end!=null && record.start!=null) {
        const lag=record.start-at;
        largestDelay=Math.max(largestDelay,lag);
        finished++;
        state=Language.text('Finished · started')+' '+lag+' '+Language.text('ms after scheduled time');
      } else if(record.error) state=record.error;
      else if(record.start!=null) state='Started · no finish recorded';
      else if(record.claimed) state='Requested · no start recorded';
      else if(at<Date.now()-2000) state='No playback recorded';
      else state=running?'Scheduled':'No playback recorded yet';
      return time(at)+' · '+Language.text(state);
    });
    let summary=finished+' '+Language.text('of')+' '+plan.checkpoints.length+' '+Language.text('scheduled chimes finished.');
    if(finished)summary+=' '+Language.text('Largest recorded start delay:')+' '+largestDelay+' ms.';
    return {summary,messages,finished};
  }
  return {makePlan,describe};
})();

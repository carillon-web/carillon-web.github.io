'use strict';
// One deadline per message, independent of the page's repeating UI timer.
// Only the main page can claim and play an event.
let alarm;
self.onmessage=({data:{deadline,delay}})=>{
  clearTimeout(alarm);
  alarm=setTimeout(()=>self.postMessage(deadline),Math.max(0,delay));
};

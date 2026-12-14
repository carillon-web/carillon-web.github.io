'use strict';
const MusicRelink = (() => {
  const normalize = path=>String(path||'').replace(/\\/g,'/').normalize('NFC').toLowerCase();
  const basename = path=>normalize(path).split('/').pop();
  const key = path=>'path:'+String(path).replace(/\\/g,'/').toLowerCase();
  const isMP3 = file=>file.size>0 && basename(file.name).endsWith('.mp3');
  function group(items,name){
    const groups=new Map();
    for(const item of items){
      const k=name(item);
      if(!groups.has(k))groups.set(k,[]);
      groups.get(k).push(item);
    }
    return groups;
  }
  function sharedSuffix(a,b){
    const left=normalize(a).split('/').filter(Boolean),right=normalize(b).split('/').filter(Boolean);
    let count=0;
    while(count<left.length && count<right.length && left[left.length-1-count]===right[right.length-1-count])count++;
    return count;
  }
  function analyze(paths,files,available){
    const unique=[...new Map(paths.map(path=>[key(path),path])).values()];
    const byName=group(unique,basename), recordings=group(files.filter(isMP3),file=>basename(file.name));
    const matches=[], choices=[];
    for(const [name,legacy] of byName){
      const found=recordings.get(name);
      if(!found)continue;
      const scores=legacy.map(path=>found.map(file=>sharedSuffix(path,file.webkitRelativePath||file.name)));
      legacy.forEach((path,i)=>{
        if(available(path))return;
        if(legacy.length===1 && found.length===1){matches.push({path,file:found[0]});return;}
        const row=scores[i],high=Math.max(...row),j=row.indexOf(high);
        // A duplicate basename needs folder evidence and a unique best match in both directions.
        if(high>1 && row.lastIndexOf(high)===j && scores.every((other,k)=>k===i || other[j]<high))
          matches.push({path,file:found[j]});
        else choices.push({path,files:found});
      });
    }
    return {matches,choices};
  }
  return {key,isMP3,analyze};
})();

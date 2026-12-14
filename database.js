'use strict';
const ChurchDatabase = (() => {
  const {dateKey,timeValue}=BellSchedule;
  const pad=n=>String(n).padStart(2,'0');
  const days = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
  function dateValue(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number') return new Date(Date.UTC(1899,11,30) + Math.trunc(v)*86400000).toISOString().slice(0,10);
    const s = String(v).trim();
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T].*)?$/.exec(s);
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: .*)?$/.exec(s);
    if (!iso && !us) throw Error('Unrecognized v9 date: '+s);
    const y = Number(iso?iso[1]:us[3]), m = Number(iso?iso[2]:us[1]), d = Number(iso?iso[3]:us[2]);
    const key = [y,pad(m),pad(d)].join('-');
    if (dateKey(new Date(y,m-1,d)) !== key) throw Error('Invalid v9 date: '+s);
    return key;
  }
  function rows(db, sql) {
    const stmt = db.prepare(sql);
    try {
      const out=[];
      while (stmt.step()) out.push(stmt.getAsObject());
      return out;
    } finally { stmt.free(); }
  }
  function specialWindows(s){
    const windows=[];
    function period(label,from,to,start,end) {
      if (from!=null && to!=null && start!=null && end!=null && from!=='' && to!=='' && start!=='' && end!=='') windows.push({label,begin:dateValue(from)+'T'+timeValue(start),end:dateValue(to)+'T'+timeValue(end)});
    }
    if (+s.silence_enabled) {
      period('Ash Wednesday',s.ash_wed_begin,s.ash_wed_begin,'02:05','23:55');
      period('Holy Thursday – Saturday',s.holy_thu_begin,s.holy_sat_end,'02:05','23:55');
      period('All Souls Day',s.all_souls_day,s.all_souls_day,'02:05','23:55');
      period('Funeral Silence',s.other_silence_begin_date,s.other_silence_end_date,s.other_silence_begin_time,s.other_silence_end_time);
    }
    return windows;
  }
  const mailFields=['smtp_host','smtp_port','email_user','from_address','email_enabled','email_recipients','test_recipient','morning_report_recipients'];
  function readV9(db) {
    const specialFields=['ash_wed_begin','ash_wed_end','holy_thu_begin','holy_sat_end','all_souls_day','other_silence_begin_date','other_silence_end_date','other_silence_begin_time','other_silence_end_time'];
    const settings=rows(db,'SELECT ORGANIZATION_NAME AS name,LOGGING_STATUS,RAND_SONGS_DIRECTORY,form_bgcolor,form_fontcolor,silence_enabled,'+[...specialFields,...mailFields].join(',')+' FROM PL_SETTINGS WHERE settings_id=1');
    if(settings.length!==1) throw Error('Expected one v9 organization settings row.');
    const s=settings[0];
    const windows=specialWindows(s);
    const times=Array.from({length:12},(_,i)=>'scheduled_time'+(i+1));
    const cols=['playlist_name','song_name','season','play_date_from','play_date_to','num_times_to_play','song_duration',...times,...days.map(d=>'play_'+d)];
    const songs=rows(db,'SELECT '+cols.join(',')+' FROM playlist').map(r=>({
      playlist:r.playlist_name,path:r.song_name,group:r.season||'Daily List',custom:r.song_name==='@starter',seconds:parseDuration(r.song_duration),
      from:dateValue(r.play_date_from),to:dateValue(r.play_date_to),
      days:days.map(d=>!!+r['play_'+d]),times:times.map(t=>timeValue(r[t])),
      repeats:Math.max(1,Math.min(5,Number(r.num_times_to_play)||1))
    }));
    const rules=rows(db,'SELECT silence_id,enabled,Purpose AS label,start_time,end_time,'+days.join(',')+' FROM silence_schedule ORDER BY silence_id')
      .map(r=>({id:+r.silence_id,enabled:!!+r.enabled,label:r.label||'Silence window',start:timeValue(r.start_time),end:timeValue(r.end_time),days:days.map(d=>!!+r[d])}));
    const groups=rows(db,'SELECT SEASONALGROUP AS name,PLAY_DATE_FROM AS start,PLAY_DATE_TO AS end,PLAY_TIME AS time FROM seasonalgroups');
    const rotation=rows(db,'SELECT slot_no AS slot,rand_music_dir AS folder,frm_date AS start,to_date AS end FROM PL_RAND_DIR_ROTATION ORDER BY slot_no');
    const prefs=rows(db,"SELECT 1 FROM sqlite_master WHERE type='table' AND name='CarillonWebDisplay'").length
      ? rows(db,'SELECT * FROM CarillonWebDisplay LIMIT 1')[0] : null;
    const mail={};for(const key of mailFields){mail[key]=s[key];delete s[key];}
    return {mail,logging:!!Number(s.LOGGING_STATUS),fallbackFolder:s.RAND_SONGS_DIRECTORY||'',
      colors:/^#[0-9a-f]{6}$/i.test(s.form_bgcolor)&&/^#[0-9a-f]{6}$/i.test(s.form_fontcolor)?{bg:s.form_bgcolor,ink:s.form_fontcolor}:null,
      font:prefs&&prefs.font_family?{family:prefs.font_family,size:prefs.font_size}:null,theme:prefs&&prefs.theme||'',handStyle:Number(prefs&&prefs.hand_style)||0,name:String(s.name||'').trim()||'Carillon Bells',songs,rules,windows,groups,rotation,special:s,playlistVersion:1};
  }
  function parseDuration(raw){
    if(!raw)return null;
    const values=String(raw).split(':');
    if(values.length<2||values.length>3||values.some(v=>!/^\d+$/.test(v)))return null;
    return values.reduce((n,v)=>n*60+Number(v),0);

  }
  let engine, schema;
  async function sqlite(){
    if(!engine)engine=new Promise((ok,no)=>{
      if(typeof initSqlJs==='function'){initSqlJs().then(ok,no);return;}
      const tag=document.createElement('script');tag.src='sql-asm.js';
      tag.onload=()=>initSqlJs().then(ok,no);tag.onerror=()=>no(Error('Database reader unavailable. Open the playlist online once.'));
      document.head.append(tag);
    }).catch(e=>{engine=null;throw e;});
    return engine;
  }
  async function load(file,onAnalysis){
    const header=new Uint8Array(await file.slice(0,16).arrayBuffer());
    if(String.fromCharCode(...header)!=='SQLite format 3\0')throw Error('Choose the unzipped carillon.db SQLite file.');
    const SQL=await sqlite(),database=new SQL.Database(new Uint8Array(await file.arrayBuffer()));
    try{
      database.run('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
      if(onAnalysis){
        const tables=rows(database,"SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").map(r=>r.name);
        const integrity=rows(database,'PRAGMA quick_check(1)')[0]?.quick_check;
        const summary=['Carillon database analysis',file.name, file.size+' bytes','SQLite quick check: '+integrity,'Tables: '+tables.join(', ')];
        try{
          const plan=readV9(database),counts=new Map();
          for(const song of plan.songs){const name=BellSchedule.title(song.path).toLowerCase();if(!counts.has(name))counts.set(name,new Set());counts.get(name).add(song.path);}
          summary.push('Organization: '+plan.name,'Playlist entries: '+plan.songs.length,'Configured play times: '+plan.songs.reduce((n,s)=>n+s.times.filter(Boolean).length,0),
            'Seasonal groups: '+plan.groups.length,'Random slots: '+plan.rotation.length,'Weekly silence windows: '+plan.rules.length,
            'Names used by multiple paths: '+Array.from(counts.values()).filter(p=>p.size>1).length,'Compatible with the web schedule importer.');
        }catch(error){summary.push('Import compatibility: '+error.message);}
        const rowBased=rows(database,'PRAGMA table_info(PL_RAND_DIR_ROTATION)').some(c=>c.name.toLowerCase()==='slot_no');
        summary.push('Directory schema: '+(rowBased?'Row-based rotation':'Legacy wide or missing'),'','Database schema');
        for(const object of rows(database,"SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 1 WHEN 'index' THEN 2 ELSE 3 END,name COLLATE NOCASE")){
          summary.push('',object.type.toUpperCase()+' '+object.name+(object.type==='index'||object.type==='trigger'?' on '+object.tbl_name:''),
            object.sql||'Created automatically by SQLite. See the table definition.');
        }
        onAnalysis(summary.join('\n'));return;
      }
      const data=readV9(database);
      if(data.songs.some(s=>typeof s.path!=='string'||!s.path.trim()||typeof s.playlist!=='string'))throw Error('Invalid playlist row.');
      return data;
    }finally{database.close();}
  }
  async function exportFile(plan){
    if(!schema){
      const response=await fetch('schema.sql');if(!response.ok)throw Error('The database template is unavailable.');
      schema=await response.text();
    }
    const SQL=await sqlite(),database=new SQL.Database();
    try{
      database.run(schema);
      database.run('BEGIN');
      if(plan.mail)database.run('UPDATE PL_SETTINGS SET '+mailFields.map(k=>k+'=?').join(',')+' WHERE settings_id=1',
        mailFields.map(k=>plan.mail[k]??(k==='email_enabled'?0:null)));
      const s=plan.special||{};
      const cols=['silence_enabled','ash_wed_begin','ash_wed_end','holy_thu_begin','holy_sat_end','all_souls_day','other_silence_begin_date','other_silence_end_date','other_silence_begin_time','other_silence_end_time'];
      database.run('UPDATE PL_SETTINGS SET ORGANIZATION_NAME=?,'+cols.map(c=>c+'=?').join(',')+' WHERE settings_id=1',[plan.name,...cols.map(c=>s[c]??(c==='silence_enabled'?0:null))]);
      database.run('UPDATE PL_SETTINGS SET LOGGING_STATUS=?, RAND_SONGS_DIRECTORY=?, form_bgcolor=?, form_fontcolor=? WHERE settings_id=1',
        [Number(plan.logging!==false),plan.fallbackFolder??'.\\random_songs',plan.colors?.bg||null,plan.colors?.ink||null]);
      const times=Array.from({length:12},(_,i)=>'scheduled_time'+(i+1));
      const fields=['playlist_name','song_name','season','play_date_from','play_date_to','num_times_to_play','song_duration',...days.map(d=>'play_'+d),...times];
      const insert=database.prepare('INSERT INTO playlist ('+fields.join(',')+') VALUES ('+fields.map(()=>'?').join(',')+')');
      try{
        // Older web pilots stored one daily play time per row. Merge compatible
        // entries sharing the v9 primary key instead of dropping their times.
        const merged=new Map();
        for(const song of plan.songs){
          const key=JSON.stringify([song.playlist,song.path]),prior=merged.get(key);
          if(!prior){merged.set(key,{...song,times:[...song.times]});continue;}
          if(['from','to','repeats','group'].some(k=>prior[k]!==song[k])||String(prior.days)!==String(song.days))throw Error('Two schedules for '+song.path+' cannot share one v9 playlist row.');
          prior.times=[...new Set([...prior.times,...song.times].filter(Boolean))];
        }
        for(const song of merged.values()){
          if(song.times.length>12)throw Error('More than 12 daily times for '+song.path);
          const sec=Math.round(song.seconds||0);
          insert.run([song.playlist,song.path,song.group,song.from||null,song.to||null,song.repeats,Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0'),...song.days.map(Number),...times.map((_,i)=>song.times[i]||null)]);
        }
      }finally{insert.free();}
      for(const [i,r] of plan.rules.entries())database.run('INSERT OR REPLACE INTO silence_schedule(silence_id,enabled,Purpose,start_time,end_time,'+days.join(',')+') VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',[r.id||i+1,Number(r.enabled!==false),r.label,r.start||null,r.end||null,...r.days.map(Number)]);
      for(const g of plan.groups||[])database.run('INSERT INTO seasonalgroups VALUES (?,?,?,?)',[g.name,g.start||null,g.end||null,g.time||null]);
      if(plan.fallbackFolder&&!(plan.rotation||[]).some(r=>r.slot===1))database.run('UPDATE PL_RAND_DIR_ROTATION SET rand_music_dir=? WHERE slot_no=1',[plan.fallbackFolder]);
      for(const r of plan.rotation||[])database.run('UPDATE PL_RAND_DIR_ROTATION SET rand_music_dir=?,frm_date=?,to_date=? WHERE slot_no=?',[r.folder||null,r.start||null,r.end||null,r.slot]);
      database.run('CREATE TABLE CarillonWebDisplay(theme TEXT,hand_style INTEGER,font_family TEXT,font_size INTEGER)');
      database.run('INSERT INTO CarillonWebDisplay VALUES (?,?,?,?)',[plan.theme||'',Number(plan.handStyle)||0,plan.font?.family||null,plan.font?.size||null]);
      database.run('COMMIT');
      return new Blob([database.export()],{type:'application/octet-stream'});
    }finally{database.close();}
  }
  return {load,exportFile,dateValue,specialWindows};
})();

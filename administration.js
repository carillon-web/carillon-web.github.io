'use strict';
const Administration = {
  init({showPanel,prepareFontCheck,plan,save,canEdit}) {
    const el=id=>document.getElementById(id);
    const tabs=Array.from(el('adminTabs').querySelectorAll('[role=tab]'));
    const sections=tabs.map(tab=>el(tab.getAttribute('aria-controls')));
    const families=['Original','Bahnschrift','Segoe UI','Arial','Tahoma','Verdana','Calibri','Helvetica Neue','Avenir Next','Georgia','Times New Roman','Courier New','Palatino','Trebuchet MS'];
    const sizes=[6,7,8,9,10,11,12,13,14,15,16,17,18,19,20];
    let checked='',locked=false;

    function activate(tab){showPanel(tab.getAttribute('aria-controls'),tab.textContent);}
    for(const [i,tab] of tabs.entries()){
      tab.onclick=()=>activate(tab);
      tab.onkeydown=event=>{
        const positions={ArrowRight:(i+1)%tabs.length,ArrowLeft:(i+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1};
        if(!(event.key in positions))return;
        event.preventDefault();activate(tabs[positions[event.key]]);
      };
    }
    el('openReportTab').onclick=()=>activate(el('tab-reportsPanel'));
    el('openFontTab').onclick=()=>activate(el('tab-fontsPanel'));
    const fontCanvas=document.createElement('canvas').getContext('2d');
    for(const family of families){
      let available=family==='Original';
      for(const fallback of ['monospace','serif','sans-serif']){
        fontCanvas.font='32px '+fallback;
        const baseline=fontCanvas.measureText('Carillon MWim 0123456789').width;
        fontCanvas.font='32px "'+family+'", '+fallback;
        if(Math.abs(fontCanvas.measureText('Carillon MWim 0123456789').width-baseline)>.01)available=true;
      }
      const option=new Option(family==='Original'?Language.text(family):family+(available?'':' '+Language.text('(system fallback)')),family);
      if(!available)option.dataset.fallback='true';
      el('fontFamily').add(option);
    }
    el('fontSize').add(new Option(Language.text('Automatic'),''));
    for(const size of sizes)el('fontSize').add(new Option(String(size),String(size)));
    document.addEventListener('app-language',()=>{
      el('fontSize').options[0].text=Language.text('Automatic');
      el('fontFamily').options[0].text=Language.text('Original');
      for(const option of el('fontFamily').querySelectorAll('[data-fallback]'))option.text=option.value+' '+Language.text('(system fallback)');
      if(checked&&!el('overlay').hidden&&!el('fontsPanel').hidden)checkFit();
    });

    function fontStyle(font){
      const family=font&&families.includes(font.family)&&font.family!=='Original'?'"'+font.family+'", -apple-system, BlinkMacSystemFont, Arial, sans-serif':'';
      const size=font&&sizes.includes(Number(font.size))?Number(font.size)+'px':'';
      return {family,size};
    }
    function applyFont(font){
      const {family,size}=fontStyle(font),root=document.documentElement.style;
      root.fontFamily=family;root.fontSize=size;
      if(family)root.setProperty('--heading-font',family);
      else root.removeProperty('--heading-font');
    }
    function candidate(){return {family:el('fontFamily').value,size:Number(el('fontSize').value)||null};}
    function preview(){
      const {family,size}=fontStyle(candidate());
      el('fontSample').style.fontFamily=family;el('fontSample').style.fontSize=size;
      checked='';el('applyFont').disabled=true;el('fontResult').textContent='';
    }
    function select(panel){
      const active=tabs.find(tab=>tab.getAttribute('aria-controls')===panel);
      el('adminTabs').hidden=!active;el('adminTabs').parentElement.classList.toggle('adminWindow',!!active);
      for(const tab of tabs){
        tab.setAttribute('aria-selected',String(tab===active));tab.tabIndex=tab===active?0:-1;
      }
      if(panel==='fontsPanel'){
        const font=plan().font||{};
        el('fontFamily').value=families.includes(font.family)?font.family:'Original';
        el('fontSize').value=sizes.includes(Number(font.size))?font.size:'';
        preview();
      }
      return active;
    }
    function checkFit(){
      prepareFontCheck();
      const dialog=el('adminTabs').parentElement;
      const candidateFont=candidate(),original=plan().font,originalScroll=dialog.scrollTop;
      const failures=[];
      const visible=sections.map(section=>!section.hidden);
      try{
        applyFont(candidateFont);
        if(document.documentElement.scrollWidth>document.documentElement.clientWidth+2||
          (innerWidth>710&&document.documentElement.scrollHeight>innerHeight+2))failures.push(Language.text('Playlist'));
        for(const [i,section] of sections.entries()){
          sections.forEach(s=>s.hidden=s!==section);
          const clipped=Array.from(section.querySelectorAll('button,th')).find(e=>
            e.clientWidth>0&&e.scrollWidth>e.clientWidth+3);
          const grid=Array.from(section.querySelectorAll('.gridScroll')).find(e=>e.scrollWidth>e.clientWidth+3);
          if(dialog.scrollWidth>dialog.clientWidth+2||clipped||grid)failures.push(tabs[i].textContent+(clipped?' ('+(clipped.getAttribute('aria-label')||clipped.textContent.trim()||Language.text('field'))+')':''));
        }
      }finally{
        sections.forEach((s,i)=>s.hidden=!visible[i]);
        applyFont(original);dialog.scrollTop=originalScroll;
      }
      checked=JSON.stringify(candidateFont);
      el('applyFont').disabled=!checked||locked;
      el('fontResult').textContent=failures.length?Language.text('Layout warning: {panels}. Some content needs scrolling at this size. You can still apply this font.',{panels:failures.join(', ')}):Language.text('Playlist and all nine tabs fit this screen.');
      return Boolean(checked);
    }
    function result(s){el('toolsMessage').textContent=Language.text(s);el('toolsMessage').hidden=!s;}
    async function edit(patch,success){
      if(locked||!canEdit())return;
      try{await save({...plan(),...patch},false,success);result(success);}
      catch(error){result(error.message);}
    }
    el('fontFamily').onchange=el('fontSize').onchange=preview;
    el('checkFont').onclick=checkFit;
    el('applyFont').onclick=async()=>{
      if(checked!==JSON.stringify(candidate())||!checkFit())return;
      await edit({font:candidate()},'Font saved.');checked='';el('applyFont').disabled=true;
    };
    el('defaultFont').onclick=async()=>{
      await edit({font:null},'Default fonts restored.');select('fontsPanel');
    };
    el('customColors').onsubmit=event=>{
      event.preventDefault();if(![el('customBg').value,el('customInk').value].every(s=>/^#[0-9a-f]{6}$/i.test(s))){result('Enter each color as #RRGGBB.');return;}edit({colors:{bg:el('customBg').value,ink:el('customInk').value}},'Custom colors saved.');
    };
    el('resetColors').onclick=()=>edit({colors:null},'Palette colors restored.');
    function lock(value){
      locked=value;
      for(const id of ['fontsPanel','customColors']){
        for(const e of el(id).querySelectorAll('input,select,button'))e.disabled=locked;
      }
      el('applyFont').disabled=locked||!checked;
      el('adminPaused').hidden=el('adminTabs').hidden||!value;
    }
    return {select,applyFont,lock};
  }
};

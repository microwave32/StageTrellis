'use strict';
(function () {
  const Hub = window.Hub, h = Hub.h;
  const key = 'stageTrellis.workspace.v1';
  const presets = {
    multiview: ['Multiview', ['multiview','switcher'], [], 70],
    operator: ['Operator', ['multiview','switcher','keys','cameras'], ['audio','ptz','log'], 66],
    director: ['Director', ['multiview','switcher'], ['keys','audio'], 62],
    shader: ['Camera shader', ['cameras','multiview'], ['ptz'], 58],
    simple: ['Simple', ['multiview','switcher'], [], 70]
  };
  const icons = {
    sidebar:'M3 4h18v16H3z M10 4v16 M6 8h1 M6 12h1 M6 16h1',
    help:'M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0 M9 9a3 3 0 1 1 5 2l-2 2v1 M12 17v.2',
    switcher:'M3 4h8v7H3z M14 4h7v7h-7z M2 18h4m4 0h12 M6 18a2 2 0 1 0 4 0a2 2 0 1 0-4 0',
    audio:'M3 10v4 M7 6v12 M12 3v18 M17 6v12 M21 10v4',
    keys:'M3 7l9-4 9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
    cameras:'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
    ptz:'M3 7h4l2-3h6l2 3h4v13H3z M8 13a4 4 0 1 0 8 0a4 4 0 1 0-8 0',
    scenes:'M3 4h18v16H3z M10 8l6 4-6 4z',
    rundown:'M3 5h2m4 0h12M3 12h2m4 0h12M3 19h2m4 0h12',
    stills:'M3 4h18v16H3z M3 17l6-6 5 5 3-3 4 4 M15 8h1',
    log:'M3 12h4l3-8 4 16 3-8h4',
    setup:'M3 6h6m4 0h8M3 12h11m4 0h3M3 18h3m4 0h11M9 4v4M14 10v4M6 16v4',
    fullscreen:'M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6',
    reset:'M4 4v6h6M4 10a8 8 0 1 1 1 7'
  };
  function icon(path) {
    const ns='http://www.w3.org/2000/svg';
    const svg=document.createElementNS(ns,'svg'), shape=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    shape.setAttribute('d',icons[path]);
    svg.append(shape);
    return svg;
  }
  const read = () => {
    try { return JSON.parse(localStorage.getItem(key)) || {}; } catch (_) { return {}; }
  };
  Hub.createWorkspace = (slots, topbar, welcome, footer) => {
    const saved = read();
    const cameraOnly = Hub.accessRole === 'camera';
    const owner = Hub.accessRole === 'controller';
    const layout = h('select',{'aria-label':'Workspace preset'},Object.entries(presets).map(([id,p])=>h('option',{value:id},p[0])));
    layout.value = Object.hasOwn(presets,saved.layout) ? saved.layout : 'operator';
    let focus = '', width = saved.width;
    const left = h('div',{class:'col-left'}), right = h('div',{class:'col-right'});
    const divider = h('div',{class:'desk-divider',tabindex:0,role:'separator','aria-label':'Resize workspace columns','aria-orientation':'vertical','aria-valuemin':45,'aria-valuemax':75});
    const grid = h('main',{class:'main-grid desk-grid'},left,divider,right);
    const compactKey='stageTrellis.compactNavigation';
    const narrow=matchMedia('(max-width:939px)');
    let compact=false;
    try { compact=localStorage.getItem(compactKey)==='1'; } catch (_) {}
    const toggle = h('button',{type:'button',class:'nav-toggle','aria-controls':'desk-links',
      onclick:()=>narrow.matches ? menu(links.hidden) : setCompact(!compact)}, icon('sidebar'),h('span',null,'Panels'));
    const nav = h('nav',{class:'desk-nav','aria-label':'Production controls'},
      h('div',{class:'nav-layout'},layout,toggle));
    const links = h('div',{id:'desk-links'});
    nav.append(links);
    const deck = h('div',{class:'desk'},!cameraOnly && nav,grid);
    const shell = h('div',{class:'shell'},topbar,welcome,deck,footer);
    const buttons = {};
    function setCompact(on,persist=true) {
      compact=on;
      shell.classList.toggle('compact-nav',on && !narrow.matches);
      toggle.title=on?'Show navigation labels':'Hide navigation labels';
      toggle.setAttribute('aria-label',toggle.title);
      toggle.setAttribute('aria-expanded',String(!on));
      if (persist) try { localStorage.setItem(compactKey,on?'1':'0'); } catch (_) {}
      if (narrow.matches) menu(false);
      else links.hidden=false;
    }
    function menu(open) {
      links.hidden=!open;
      toggle.title=open?'Close panels menu':'Open panels menu';
      toggle.setAttribute('aria-label',toggle.title);
      toggle.setAttribute('aria-expanded',String(open));
    }
    if (!cameraOnly) {
      setCompact(compact,false);
      narrow.addEventListener('change',()=>setCompact(compact,false));
      nav.addEventListener('keydown',e=>{
        if (narrow.matches && e.key==='Escape' && !links.hidden) {
          menu(false);
          toggle.focus();
        }
      });
    }
    function action(id,text,onclick) {
      const b=h('button',{type:'button',title:text,onclick:event=>{
        if (narrow.matches) { menu(false); toggle.focus(); }
        onclick(event);
      }},icon(id),h('span',null,text));
      links.append(b);
      return b;
    }
    function save() {
      try { localStorage.setItem(key,JSON.stringify({layout:layout.value,width})); }
      catch (_) { Hub.log('warn','Unable to save workspace preferences'); }
    }
    function resize(n) {
      width=Math.min(75,Math.max(45,Math.round(Number(n)||presets[layout.value][3])));
      grid.style.setProperty('--split',width+'%');
      divider.setAttribute('aria-valuenow',String(width));
    }
    function paint() {
      const [,primary,secondary] = presets[layout.value];
      const visible = id => !slots[id].el.hidden;
      if (focus && !visible(focus)) focus='';
      const multiview = !cameraOnly && !focus && layout.value==='multiview';
      shell.classList.toggle('multiview-desk',multiview);
      const controls = slots.switcher.el.querySelector('.switcher-body');
      if (controls) {
        const leading = controls.querySelector(multiview ? '.transition' : '.buses');
        if (leading && controls.firstElementChild!==leading) controls.prepend(leading);
      }
      let first = (cameraOnly ? ['ptz'] : focus ? [focus] : primary).filter(visible);
      let second = focus || cameraOnly ? [] : secondary.filter(visible);
      if (!first.length && !second.length) first=Object.keys(slots).filter(visible);
      if (!first.length) { first=second; second=[]; }
      grid.classList.toggle('single',!second.length);
      divider.hidden=right.hidden=!second.length;
      for (const [id,slot] of Object.entries(slots)) {
        const host = second.includes(id) ? right : left;
        if (slot.el.parentNode !== host) host.append(slot.el);
        slot.el.classList.toggle('desk-hidden',!first.includes(id) && !second.includes(id));
        slot.el.style.order=String((host===right?second:first).indexOf(id));
      }
      for (const [id,b] of Object.entries(buttons)) {
        b.hidden=id==='switcher' ? false : !visible(id);
        if (id===(focus || 'switcher')) b.setAttribute('aria-current','page');
        else b.removeAttribute('aria-current');
      }
    }
    function reset() {
      focus=''; resize(presets[layout.value][3]); save(); paint();
    }
    if (!cameraOnly) {
      for (const [id,label] of Object.entries({switcher:'Switcher',audio:'Audio',keys:'Keys & macros',cameras:'Camera wall',ptz:'Camera control',log:'Activity'})) {
        buttons[id]=action(id,label,()=>{
          focus=id==='switcher' || focus===id ? '' : id;
          paint(); window.scrollTo(0,0);
        });
      }
      if (owner) {
        links.append(h('hr'));
        for (const [id,label] of Object.entries({rundown:'Rundown',scenes:'Scenes',stills:'Media & titles',setup:'Guided setup',help:'Help & feedback'}))
          action(id,label,()=>Hub.openSettings(id));
      }
      links.append(h('hr'));
      action('reset','Reset layout',()=>{layout.value='operator';setCompact(false);reset();});
    } else layout.hidden=true;
    const full = action('fullscreen','Kiosk mode',async()=>{
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch (err) { Hub.log('warn','Full screen unavailable: '+err.message); }
    });
    if (cameraOnly) {
      full.className='btn camera-fullscreen';
      topbar.append(full);
    }
    document.addEventListener('fullscreenchange',()=>{
      const active=!!document.fullscreenElement;
      shell.classList.toggle('kiosk',active);
      full.querySelector('span').textContent=active?'Exit kiosk':'Kiosk mode';
      full.title=full.querySelector('span').textContent;
      full.setAttribute('aria-pressed',String(active));
    });
    divider.onpointerdown=e=>{ if(e.button===0) divider.setPointerCapture(e.pointerId); };
    divider.onpointermove=e=>{
      if(!divider.hasPointerCapture(e.pointerId)) return;
      const rect=grid.getBoundingClientRect();
      resize((e.clientX-rect.left)/rect.width*100);
    };
    divider.onlostpointercapture=save;
    divider.ondblclick=reset;
    divider.onkeydown=e=>{
      const values={ArrowLeft:width-2,ArrowRight:width+2,Home:45,End:75};
      if(Object.hasOwn(values,e.key)) { e.preventDefault(); resize(values[e.key]); save(); }
    };
    layout.onchange=reset;
    window.addEventListener('stagetrellis:show-imported',()=>{
      const prefs=read();
      layout.value=Object.hasOwn(presets,prefs.layout)?prefs.layout:'operator';
      focus='';
      resize(prefs.width);
      paint();
    });
    resize(width);
    new ResizeObserver(()=>shell.style.setProperty('--header',topbar.offsetHeight+'px')).observe(topbar);
    return { shell, paint };
  };
})();

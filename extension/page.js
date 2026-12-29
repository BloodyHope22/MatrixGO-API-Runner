// Injected into the task tab on pairing and again after navigation.
if (globalThis.matrixTask?.version !== '1.1.17') globalThis.matrixTask = (() => {
  const documentKey=crypto.randomUUID();
  const lastClick=new Map();
  function identity(){return {documentKey,url:location.origin+location.pathname,job:new URL(location.href).searchParams.get('jobId')};}
  const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const txt = el => (el.innerText || el.textContent || '').trim();
  const wait = ms => new Promise(r=>setTimeout(r,ms));
  const input = el => el.matches('textarea,input,[contenteditable=true]') ? el : el.querySelector('textarea,input,[contenteditable=true]');
  function path(el) {
    const bits=[];
    while(el && el.nodeType===1){
      if(el.id && document.querySelectorAll('#'+CSS.escape(el.id)).length===1){bits.unshift('#'+CSS.escape(el.id));break;}
      const sib=[...el.parentElement?.children||[]].filter(x=>x.tagName===el.tagName);
      bits.unshift(el.localName+':nth-of-type('+(sib.indexOf(el)+1)+')');el=el.parentElement;
    }
    return bits.join(' > ');
  }
  function pick(key){
    globalThis.matrixCancelPick?.();
    const banner=document.createElement('div');banner.textContent='Click the '+key+' element · Esc to cancel';
    banner.style='position:fixed;top:0;left:0;z-index:2147483647;background:#173e47;color:white;padding:8px;pointer-events:none;font:15px sans-serif';document.documentElement.append(banner);
    function clear(){banner.remove();window.removeEventListener('click',choose,true);window.removeEventListener('keydown',esc,true);globalThis.matrixCancelPick=null;}
    function esc(e){if(e.key==='Escape')clear();}
    function choose(e){
      e.preventDefault();e.stopImmediatePropagation();let el=e.target;clear();
      if(['revision','normRevision'].includes(key))el=input(el);
      else if(['submit','next'].includes(key))el=el.closest('button,[role=button],a,input[type=submit]')||el;
      else if(['valid','invalid','modifyYes','modifyNo','normYes','normNo'].includes(key)){
        const label=el.closest('label,[role=radio]');el=label||el;
      }
      if(!el)return;
      const signature=['submit','next','valid','invalid','modifyYes','modifyNo','normYes','normNo'].includes(key)?txt(el):'';
      chrome.runtime.sendMessage({op:'picked',key,selector:path(el),signature});
    }
    window.addEventListener('click',choose,true);window.addEventListener('keydown',esc,true);
  }
  function detect(){
    if(location.hostname!=='ui.appen.com.cn')return null;
    const widgets=[...document.querySelectorAll('[id^="TASK_widget_"]')];
    const map={};
    for(const [key,label] of Object.entries({id:'Text ID',original:'Original text',translation:'Translation text',normalized:'Number-norm text'})){
      const matches=widgets.filter(el=>visible(el)&&el.querySelector('.title-text')?.textContent.trim()===label);
      if(matches.length!==1)return null;
      const value=matches[0].querySelector('.highlightword-div');
      if(!value)return null;
      map[key]={selector:'#'+CSS.escape(matches[0].id)+' .highlightword-div'};
    }
    const prefix=map.original.selector.split(' ')[0].replace(/[^_]+$/,'');
    const widget=(suffix)=>prefix+suffix;
    map.invalidReasons={selector:widget('4c2c49f6ba')};
    for(const [k,group,v] of [['valid','f3ff6d4b09','valid'],['invalid','f3ff6d4b09','invalid'],['modifyYes','2e73170303','yes'],['modifyNo','2e73170303','no'],['normYes','431d8a7443','yes'],['normNo','431d8a7443','no']]){
      const selector=widget(group)+' input[type=radio][value="'+v+'"]';
      if(document.querySelectorAll(selector).length!==1)return null;
      map[k]={selector};
    }
    for(const [k,suffix] of [['revision','a8cb03ff08'],['normRevision','248ae6cd9d']])
      map[k]={selector:widget(suffix)+' [contenteditable=true]'};
    const buttons=[...document.querySelectorAll('button')].filter(b=>visible(b)&&txt(b)==='Complete and load next record');
    if(buttons.length!==1)return null;
    map.submit={selector:path(buttons[0]),signature:txt(buttons[0])};
    record(map);
    return map;
  }
  function find(map,key){
    const ref=map[key];if(!ref)throw Error('Pick the '+key+' element first.');
    const el=document.querySelector(ref.selector);
    if(!visible(el)|| (ref.signature && txt(el)!==ref.signature))throw Error('Cannot verify '+key+'. Pick it again.');
    return el;
  }
  function record(map){
    const r={};for(const k of ['id','original','translation','normalized'])r[k]=txt(find(map,k));
    if(!/^\d+$/.test(r.id)||Object.values(r).some(x=>!x||x.length>5000))throw Error('Record fields are missing or the Text ID pick includes its label.');
    const jobRecord=document.body.innerText.match(/\bRecord ID\s*:\s*(\d+)\b/i);
    if(jobRecord)r.platformId=jobRecord[1];
    return r;
  }
  const recordFields=['id','original','translation','normalized','platformId'];
  const recordDifferences=(a,b)=>recordFields.filter(k=>!a||!b||a[k]!==b[k]);
  function requireRecord(map,expected){
    if(recordDifferences(record(map),expected).length)throw Error('Matrix GO changed records. Start a fresh preview on the current task.');
  }
  async function radio(map,k){
    let el=find(map,k);
    const control=el.matches('input[type=radio],[role=radio]')?el:el.querySelector('input[type=radio],[role=radio]')||el.closest('label')?.control;
    if(!control)throw Error('Cannot identify the radio control for '+k+'.');
    if(!control.checked&&control.getAttribute('aria-checked')!=='true'){
      const label=control.closest('label');
      if(label)label.click();else (control.closest('[role=radio]')||control).click();
      await wait(350);
    }
    const current=find(map,k);
    if(!(current.checked||current.getAttribute('aria-checked')==='true'))throw Error('Matrix GO did not keep '+k+' selected. The preview stopped before completion.');
  }
  // Chromium can expose a terminal newline for a contenteditable editor even
  // when the inserted text is exact. Ignore that editor-only line ending.
  function value(el){return el.isContentEditable?(el.innerText||'').replace(/\n+$/,''):el.value;}
  function write(map,k,v){
    const el=find(map,k);
    if(el.isContentEditable){
      el.focus();
      const selection=window.getSelection(),range=document.createRange();
      range.selectNodeContents(el);selection.removeAllRanges();selection.addRange(range);
      const inserted=document.execCommand('insertText',false,v);
      if(!inserted&&value(el)!==v){
        const fallback=selection.rangeCount?selection.getRangeAt(0):range;
        fallback.deleteContents();
        if(v){const node=document.createTextNode(v);fallback.insertNode(node);fallback.setStartAfter(node);}
        fallback.collapse(true);selection.removeAllRanges();selection.addRange(fallback);
        el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:v}));
      }
    }else{
      const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    }
    el.blur();
  }
  async function waitForValue(map,k,expected){
    const deadline=Date.now()+3000;
    while(Date.now()<deadline){if(value(find(map,k))===expected)return;await wait(100);}
    const actual=value(find(map,k));
    throw Error('Could not verify '+k+' after editing (expected '+expected.length+' characters, found '+actual.length+').');
  }
  function state(map,k){
    const el=find(map,k);
    const control=el.matches('input[type=radio],[role=radio]')?el:el.querySelector('input[type=radio],[role=radio]')||el.closest('label')?.control;
    if(!control)throw Error('Cannot identify the radio control for '+k+'.');
    return !!(control.checked||control.getAttribute('aria-checked')==='true');
  }
  function reasonControls(map){
    const group=find(map,'invalidReasons');
    return [...group.querySelectorAll('input[type=radio]')].filter(visible);
  }
  const reasonLabel=control=>control.closest('label')?.textContent.trim();
  function reasonChoices(map){return reasonControls(map).map(reasonLabel).filter(Boolean);}
  function invalidReasonMap(map,reason){
    const matches=reasonControls(map).filter(control=>reasonLabel(control)===reason.trim());
    if(matches.length!==1)throw Error('Matrix GO has no matching invalidity option for: '+reason);
    return {reason:{selector:path(matches[0])}};
  }
  // Matrix GO can leave the two required revision questions visible for invalid
  // records. Answer No where shown and leave any hidden editors alone.
  function shows(map,key){return !!map[key] && visible(document.querySelector(map[key].selector));}
  async function fill(map,r,a){
    requireRecord(map,r);
    await radio(map,a.valid?'valid':'invalid');
    if(!a.valid){
      requireRecord(map,r);
      const options=invalidReasonMap(map,a.reason);
      await radio(options,'reason');
      for(const key of ['modifyNo','normNo']){
        requireRecord(map,r);
        if(shows(map,key))await radio(map,key);
      }
      const result=verify(map,r,a);
      if(!result.ok)throw Error(result.error);
      return {id:r.id,valid:false,modify:false,norm:false,reason:a.reason};
    }
    requireRecord(map,r);
    await radio(map,a.modify?'modifyYes':'modifyNo');
    requireRecord(map,r);
    if(a.modify)write(map,'revision',a.translation);
    requireRecord(map,r);
    await radio(map,a.norm?'normYes':'normNo');
    requireRecord(map,r);
    if(a.norm)write(map,'normRevision',a.normalized);
    for(const [needed,k,v] of [[a.modify,'revision',a.translation],[a.norm,'normRevision',a.normalized]])if(needed)await waitForValue(map,k,v);
    return {
      id:record(map).id,
      valid:state(map,'valid'),
      modify:state(map,'modifyYes'),
      norm:state(map,'normYes'),
      translation:a.modify?value(find(map,'revision')):'',
      normalized:a.norm?value(find(map,'normRevision')):''
    };
  }
  function verify(map,r,a){
    try{
      const differences=recordDifferences(record(map),r);
      if(differences.length)return {ok:false,error:'current record differs in: '+differences.join(', ')};
      if(!state(map,a.valid?'valid':'invalid'))return {ok:false,error:'validity radio does not match'};
      if(!a.valid){
        if(!state(invalidReasonMap(map,a.reason),'reason'))return {ok:false,error:'invalidity reason does not match'};
        for(const key of ['modifyNo','normNo']){
          if(shows(map,key)&&!state(map,key))return {ok:false,error:key+' is not selected'};
        }
        return {ok:true};
      }
      if(a.modify){if(!state(map,'modifyYes')||value(find(map,'revision'))!==a.translation)return {ok:false,error:'translation choice/text does not match'};}
      else if(!state(map,'modifyNo'))return {ok:false,error:'translation No is not selected'};
      if(a.norm){if(!state(map,'normYes')||value(find(map,'normRevision'))!==a.normalized)return {ok:false,error:'number-normalization choice/text does not match'};}
      else if(!state(map,'normNo'))return {ok:false,error:'number-normalization No is not selected'};
      return {ok:true};
    }catch(e){return {ok:false,error:e.message};}
  }
  function skipButton(){
    const buttons=[...document.querySelectorAll('button')].filter(el=>visible(el)&&
      /^(skip (this |current )?record|skip and load next record)$/i.test(txt(el)));
    return buttons.length===1?buttons[0]:null;
  }
  function click(map,k,expected,answer,token,key){
    if(documentKey!==key)return 'different document';
    if(lastClick.get(k)===token)return 'already clicked';
    requireRecord(map,expected);
    if(k==='submit'){
      const result=verify(map,expected,answer);
      if(!result.ok)return 'needs fill';
    }
    const el=k==='skip'?skipButton():find(map,k);
    if(!el||el.disabled||el.getAttribute('aria-disabled')==='true')throw Error(k+' is unavailable.');
    lastClick.set(k,token);
    el.click();
    return 'clicked';
  }
  function confirmed(message){return !!message&&document.body.innerText.split('\n').some(s=>s.trim()===message);}
  function notice(message){
    document.getElementById('matrixgo-runner-notice')?.remove();
    if(!message)return;
    const panel=document.createElement('aside');
    panel.id='matrixgo-runner-notice';
    panel.setAttribute('role','status');
    panel.dir='auto';
    panel.style.cssText='position:fixed;bottom:16px;right:16px;z-index:2147483647;background:#19353e;color:white;padding:14px;max-width:min(390px,80vw);max-height:40vh;overflow:auto;border-radius:8px;font:15px/1.45 system-ui;box-shadow:0 2px 12px #0004';
    const detail=document.createElement('div');
    detail.textContent=message;
    const dismiss=document.createElement('button');
    dismiss.type='button';
    dismiss.textContent='Dismiss';
    dismiss.onclick=()=>panel.remove();
    panel.append(detail,dismiss);
    document.body.append(panel);
  }
  return {version:'1.1.17',identity,didClick:(kind,token)=>lastClick.get(kind)===token,
    canSkip:()=>!!skipButton(),reasonChoices,pick,record,fill,verify,click,confirmed,detect,notice};
})();

let settingsQueue=Promise.resolve();
function queueSettings(fn){const result=settingsQueue.then(fn,fn);settingsQueue=result.catch(()=>{});return result;}
const get=()=>chrome.storage.local.get(['chat','task','map','success','state','options','apiPairCode']);
async function localAPI(c,path,body){
  if(!c.apiPairCode)throw Error('Enter the local pairing code first.');
  const response=await fetch('http://127.0.0.1:8765'+path,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+c.apiPairCode,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store',signal:AbortSignal.timeout(12000)});
  const r=await response.json();if(!response.ok)throw Error(r.error||'Local API bridge returned '+response.status);return r;
}

const set=items=>chrome.storage.local.set(items);
async function logEvent(event,details={}){
  const {debugLog=[]}=await chrome.storage.local.get('debugLog');
  debugLog.push({time:new Date().toISOString(),event,...details});
  if(debugLog.length>200)debugLog.splice(0,debugLog.length-200);
  await chrome.storage.local.set({debugLog});
}
let busy=false;
async function execute(tabId,func,args=[]){const [result]=await chrome.scripting.executeScript({target:{tabId},func,args});return result?.result;}
// Matrix actions that await DOM events can outlive executeScript's returned
// value. Start them synchronously in the page and poll a serializable result.
async function task(c,action,...args){
  const tabId=c.task.id;
  await chrome.scripting.executeScript({target:{tabId},files:['page.js']});
  const operationId=crypto.randomUUID();
  const started=await execute(tabId,(k,argv,id)=>{
    try{
      const result=globalThis.matrixTask[k](...argv);
      if(!result||typeof result.then!=='function')return {done:true,value:result};
      globalThis.__matrixTaskResults||={};
      globalThis.__matrixTaskResults[id]={done:false};
      Promise.resolve(result).then(
        value=>{globalThis.__matrixTaskResults[id]={done:true,value};},
        error=>{globalThis.__matrixTaskResults[id]={done:true,error:error?.message||String(error)};}
      );
      return {done:false};
    }catch(error){return {done:true,error:error?.message||String(error)};}
  },[action,args,operationId]);
  if(!started)throw Error('Matrix GO page did not start '+action+'.');
  if(started.done){if(started.error)throw Error(started.error);return started.value;}
  await logEvent('page_action_started',{action,taskTabId:tabId,operationId});
  const deadline=Date.now()+30000;
  while(Date.now()<deadline){
    await new Promise(resolve=>setTimeout(resolve,150));
    const status=await execute(tabId,id=>{
      const store=globalThis.__matrixTaskResults;
      if(!store||!store[id])return null;
      const result=store[id];
      if(result.done)delete store[id];
      return result;
    },[operationId]);
    if(status?.done){
      await logEvent('page_action_finished',{action,taskTabId:tabId,operationId,ok:!status.error,...(status.error?{error:status.error}:{})});
      if(status.error)throw Error(status.error);
      return status.value;
    }
  }
  throw Error('Waiting for Matrix GO to finish '+action+'.');
}
async function chat(c,func,args){return execute(c.chat.id,func,[c.chat.url,...args]);}
async function sendPrompt(url,prompt){
  const grok=new URL(url).hostname==='grok.com'||new URL(url).hostname==='www.grok.com';
  let diagnostic={url:location.href,title:document.title,readyState:document.readyState};
  try{
    if(location.origin+location.pathname!==url)throw Error('Paired chat URL changed.');
    if(/our systems have detected unusual activity coming from your system|please verify you are human/i.test(document.body.innerText||''))throw Error('Security warning detected. Stop automation and follow provider guidance.');
    const token=prompt.split('\n')[0];
    const visible=el=>el.getClientRects().length && getComputedStyle(el).visibility!=='hidden' && getComputedStyle(el).display!=='none';
    const posted=()=>{
      const nodes=[...document.querySelectorAll(grok?'[data-message-author-role="user"],[data-role="user"],[data-testid="user-message"],.message-bubble,.bg-user-message':'[data-message-author-role=user],.bg-user-message')];
      if(nodes.some(el=>visible(el)&&el.textContent.trim().startsWith(token)))return true;
      // Grok's wrappers vary. Require the exact prompt prefix in rendered,
      // non-editor leaf text, not merely a token in the answer or draft.
      if(grok)return [...document.querySelectorAll('p,div,span')].some(el=>visible(el)&&!el.closest('textarea,[contenteditable="true"],form,nav,header,[role="dialog"]')&&el.innerText?.trim().startsWith(token+'\nMatrix GO record.'));
      return false;
    };
    const selectors=[...(grok?['textarea[placeholder="Ask anything"]','textarea[placeholder*="Ask"]','textarea[aria-label*="Ask"]','[contenteditable="true"][role="textbox"]','div.tiptap[contenteditable="true"]','textarea']:[]),'#prompt-textarea','[data-testid="prompt-textarea"]','[contenteditable="true"][aria-label="Work with ChatGPT"]','textarea[name="prompt-textarea"]','textarea[data-testid="prompt-textarea"]','form [contenteditable="true"][role="textbox"]','form [contenteditable="true"].ProseMirror','form textarea','[contenteditable="true"][data-placeholder]','textarea[placeholder]'];
    const eligible=el=>visible(el)&&!el.disabled&&!el.readOnly&&el.getAttribute('aria-disabled')!=='true'&&(el.isContentEditable||el.tagName==='TEXTAREA')&&!el.closest('[data-message-author-role], [role="dialog"], header, nav');
    const editor=()=>{for(const selector of selectors){const matches=[...document.querySelectorAll(selector)].filter(eligible);if(matches.length===1)return matches[0];if(matches.length>1)return null;}return null;};
    const describe=el=>({tag:el.tagName,id:el.id,role:el.getAttribute('role'),label:el.getAttribute('aria-label'),testid:el.getAttribute('data-testid'),placeholder:el.getAttribute('placeholder')||el.getAttribute('data-placeholder'),visible:!!visible(el),editable:!!el.isContentEditable});
    diagnostic.editors=[...document.querySelectorAll('textarea,[contenteditable="true"]')].slice(0,20).map(describe);
    // Chromium can render paragraph boundaries as two newlines and spaces as NBSP.
    // Record values are serialized JSON, so their embedded line breaks are escaped.
    const clean=text=>text.replace(/\r\n?/g,'\n').replace(/\u00a0/g,' ').replace(/[\u200b\ufeff]/g,'')
      .split('\n').map(line=>line.trim()).filter(Boolean).join('\n');
    const expected=clean(prompt);
    const draft=box=>clean(box.value??box.innerText??'');
    const generating=()=>[...document.querySelectorAll('[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Stop streaming"],button[aria-label="Stop response"],button[aria-label="Stop"],button[aria-label="Stop generating response"],#composer-submit-button[aria-label="Stop"]')].some(visible);
    if(posted())return {sent:true};
    const box=editor();
    diagnostic.generating=generating();
    diagnostic.selected=box?describe(box):null;
    if(diagnostic.generating)throw Error('The paired AI is generating a response.');
    if(!box)throw Error('No unique visible chat composer detected. Check diagnostic log.');
    const recent=globalThis.__matrixLastSend;
    if(recent?.token===token && (Date.now()-recent.at<20000 || !draft(box)))throw Error('Waiting for delivery confirmation.');
    if(draft(box) && draft(box)!==expected)throw Error('Waiting for the chat composer to be free.');
    if(!draft(box)){
      box.focus();
      if(box.isContentEditable){
        if(!document.execCommand('insertText',false,prompt))throw Error('Could not insert prompt.');
      }else{
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,prompt);
        box.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }
    for(let i=0;i<60;i++){
      if(posted())return {sent:true};
      const current=editor();
      if(current && draft(current)===expected && !generating()){
        const form=current.closest('form');
        const root=form||current.closest('[data-testid="composer"],#composer')||document;
        const buttons=[...root.querySelectorAll('button')].filter(el=>visible(el)&&!el.disabled&&el.getAttribute('aria-disabled')!=='true');
        const sends=buttons.filter(el=>el.dataset.testid==='send-button' || el.getAttribute('data-testid')==='composer-send-button' ||
          /^(send|submit)( (the |your )?(message|prompt))?([ (].*enter.*)?$/i.test((el.getAttribute('aria-label')||el.title||el.innerText||'').trim()) ||
          (el.id==='composer-submit-button'&&!/voice|dictat|stop/i.test(el.getAttribute('aria-label')||el.title||'')) || (grok&&(/^(send message|send prompt|submit message|submit prompt)$/i.test(el.getAttribute('aria-label')||el.title||'')||(form&&el.type==='submit'&&!/voice|dictat|stop|attach|upload/i.test(el.getAttribute('aria-label')||el.title||'')))));
        const send=sends.length===1?sends[0]:null;
        diagnostic.buttons=buttons.slice(0,30).map(describe);
        if(send){
          const {state}=await chrome.storage.local.get('state');
          if(!state?.running||state.phase!=='sending'||state.token!==token)throw Error('Run changed before sending.');
          if(posted())return {sent:true};
          if(editor()!==current || draft(current)!==expected || generating())continue;
          const clickButton=!!send;
          globalThis.__matrixLastSend={token,at:Date.now(),method:clickButton?'button':'enter'};
          if(clickButton)send.click();
          else{
            current.focus();
            current.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,which:13,bubbles:true,cancelable:true}));
          }
          for(let j=0;j<40;j++){
            if(posted())return {sent:true};
            await new Promise(resolve=>setTimeout(resolve,250));
          }
          throw Error('Waiting for delivery confirmation.');
        }
      }
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    throw Error('Waiting for the current record prompt in the composer.');
  }catch(e){return {error:e.message,diagnostic};}
}
function inspectReply(url,token){
  if(location.origin+location.pathname!==url)return {error:'Paired chat URL changed.'};
  const text=document.body.innerText||'';
  if(/our systems have detected unusual activity coming from your system|please verify you are human/i.test(text))return {error:'Security warning detected. Stop automation and follow provider guidance.'};
  const generating=[...document.querySelectorAll('[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Stop streaming"],button[aria-label="Stop response"],button[aria-label="Stop"],button[aria-label="Stop generating response"],#composer-submit-button[aria-label="Stop"]')]
    .some(el=>el.getClientRects().length && getComputedStyle(el).visibility!=='hidden');
  const diagnostic={url:location.href,title:document.title,tokenVisible:text.includes(token),generating,visibleTextTail:text.slice(-3000)};
  if(diagnostic.generating)return {answer:null,diagnostic};
  // Locate the answer by its unique token in visible conversation text. This
  // avoids depending on ChatGPT's changing message-wrapper attributes.
  for(const candidate of (text.match(/\{[^{}]*\}/g)||[]).reverse()){
    try{const a=JSON.parse(candidate);if(a.token===token&&typeof a.valid==='boolean'&&typeof a.id==='string')return {answer:a,diagnostic};}catch{}
  }
  return {answer:null,diagnostic};
}
function validateOptions(o={}){
  if(!['chatgpt','grok','api'].includes(o.provider)||!['limited','unlimited'].includes(o.mode))throw Error('Invalid provider or run mode.');
  for(const [k,min,max] of [['limit',o.mode==='limited'?1:0,1000000],['delay',0,86400],['duration',0,10080]])if(!Number.isInteger(o[k])||o[k]<min||o[k]>max)throw Error('Invalid '+k+'.');
  if(o.provider==='api'&&(typeof o.cache!=='boolean'||!['30m','12h'].includes(o.ttl)||!['none','low','medium','high','xhigh','max'].includes(o.effort)||typeof o.stopOnReview!=='boolean'))throw Error('Invalid API settings.');
  return {...o,limit:o.mode==='limited'?o.limit:0};
}
function check(a,s){
  if(!a||a.token!==s.token||a.id!==s.record.id||typeof a.valid!=='boolean'||typeof a.review!=='boolean')throw Error('Answer does not match this record.');
  if(typeof a.reason!=='string')throw Error('Answer has a malformed reason.');
  for(const [flag,key] of [['modify','translation'],['norm','normalized']]){
    if(typeof a[flag]!=='boolean'||typeof a[key]!=='string'||(a[flag]&&(!a[key].trim()||a[key].length>5000)))throw Error('Answer has a missing or malformed field.');
  }
  if(a.modify&&!a.norm)throw Error('Translation revision needs a matching normalization review.');
  if(!a.valid&&(a.modify||a.norm||a.translation||a.normalized))throw Error('Invalid records cannot contain revisions.');
}
function recordDifferences(a,b){return ['id','original','translation','normalized','platformId'].filter(k=>!a||!b||a[k]!==b[k]);}
function recordKey(taskUrl,id){return 'completed:'+new URL(taskUrl).origin+':'+id;}
async function countConfirmed(c,s){
  const key=recordKey(c.task.url,s.record.id);
  const stored=await chrome.storage.local.get(key);
  if(!stored[key])await chrome.storage.local.set({[key]:{id:s.record.id,at:Date.now(),...(s.flaggedAnswer?{record:s.record,answer:s.flaggedAnswer}:{})}});
  return s.count+(s.counted?0:1);
}
const invalidReasons = [
  'the digits in Arabizi / Franco-Arabic are ambiguous',
  'contains a mathematical formula, URL, chemical formula, list-style Q&A, or questionnaire-style Q&A',
  'contains unclean sentences (profanity or sensitive content)'
];
function prompt(s){
  return [
    s.token,
    'Matrix GO record. Use only the authorized instructions and reference materials supplied to this local bridge. If required materials are unavailable, do not claim to have reviewed them; flag the answer for human review. Compare the source and both displayed fields, preserve meaning, and verify any structured values carefully. If the interpretation is ambiguous, use the best-supported answer and set review true with a brief reason for valid records. The final JSON contains record data only.',
    'Return exactly one JSON object with token, id (string), valid, modify, norm, review (booleans), translation, normalized, reason (strings). Use full replacement text when a revision is needed and an empty string otherwise.',
    'For ambiguity, use the best-supported interpretation and set review true. Also set review true if guidelines are unavailable or the record is invalid. Review flags are saved for later audit.',
    'For valid records with review true, briefly explain the judgment in reason. For an invalid record, use false for modify and norm, and copy the applicable form option exactly into reason. If no option applies, explain the mismatch without inventing a category.',
    'Available invalidity options: '+JSON.stringify(s.choices||invalidReasons),
    ...(s.feedback?[s.feedback]:[]),
    'If modify is true, norm must also be true and normalized must contain the full matching normalized text, even if unchanged. No prose outside JSON.',
    JSON.stringify(s.record,['id','original','translation','normalized'])
  ].join('\n');
}
const active=async s=>{
  const {state}=await chrome.storage.local.get('state');
  return state?.running && state.session===s.session;
};
let stateWrite=Promise.resolve();
function writeState(operation){
  const next=stateWrite.then(operation);
  stateWrite=next.catch(()=>{});
  return next;
}
function advance(s,changes){
  return writeState(async()=>{
    if(await active(s))await set({state:{...s,failures:0,retryAt:0,...changes}});
  });
}
async function scan(c){
  const detected=await task(c,'detect');
  const map=detected?{...c.map,...detected}:c.map;
  return {map,record:await task(c,'record',map)};
}
function beginRead(s,changes={}){
  return advance(s,{readDueAt:0,phase:'read',record:null,answer:null,dualPassVerified:false,token:null,pending:null,queuedKind:null,dueAt:0,choices:null,
    feedback:'',reasonRetried:false,answerRetries:0,flaggedAnswer:null,counted:false,...changes});
}
function requestAnswer(s,feedback,changes={}){
  const retries=(s.answerRetries||0)+1;
  return advance(s,{phase:'sending',token:'MatrixGO-'+crypto.randomUUID(),answer:null,dualPassVerified:false,
    feedback,answerRetries:retries,retryAt:Date.now()+Math.min(60000,2000*retries),
    message:'Requesting a fresh answer for '+s.record.id+'.',...changes});
}
function waitToRetry(s,detail){
  const failures=Math.min(6,(s.failures||0)+1);
  const seconds=Math.min(60,2**failures);
  return advance(s,{failures,retryAt:Date.now()+seconds*1000,
    message:'Auto-submit active. '+detail+' Checking again in '+seconds+'s.'});
}
async function attemptClick(c,s,map,identity){
  if(s.provider==='api' && s.pending?.kind==='submit' && (!s.dualPassVerified || s.answer?.review || !s.answer?.valid))throw Error('Mandatory QA gate: manual review required before submission.');
  if(!s.pending || s.pending.documentKey!==identity.documentKey || !await active(s))return;
  const {kind,documentKey}=s.pending;
  const result=await task(c,'click',map,kind,s.record,s.answer||null,s.token,documentKey);
  if(result==='needs fill'){
    await advance(s,{phase:'fill',pending:null,message:'Rechecking the form before submitting.'});
  }else if(result==='clicked'||result==='already clicked'){
    await advance(s,{pending:null,failures:s.failures||0,message:'Waiting for Matrix GO after '+kind+' on '+s.record.id+'.'});
    if(result==='clicked')await logEvent(kind+'_clicked',{recordId:s.record.id});
  }
}
async function prepareClick(c,s,map,identity,kind,phase,changes={}){
  const next={...s,...changes,phase,pending:{kind,documentKey:identity.documentKey},
    since:Date.now(),message:'Verifying '+kind+' for '+s.record.id+'.'};
  // A restarted worker may retry only in the originating document. The page
  // remembers the token before the click, even if the reply to the worker is lost.
  await advance(s,next);
  await attemptClick(c,next,map,identity);
}
const nextRecordDelay=0;
function delayNextRecord(s,kind,changes={}){
  const dueAt=Date.now()+nextRecordDelay;
  return advance(s,{...changes,phase:'delay',queuedKind:kind,dueAt,retryAt:dueAt,pending:null,
    message:'Waiting before loading the next record.'});
}
function separateNext(map){
  return !!map?.next && map.submit?.signature!=='Complete and load next record';
}
async function finishClick(c,s,identity){
  let record,map=c.map;
  try{({record,map}=await scan(c));}catch{/* An advancing page can be between forms. */}
  if(record && record.id!==s.record.id){
    if(s.pending && !s.counted){
      const witnessed=s.pending.documentKey===identity.documentKey && await task(c,'didClick',s.pending.kind,s.token);
      if(!witnessed){
        await logEvent('unconfirmed_advance',{recordId:s.record.id,nextRecordId:record.id});
        await beginRead(s,{message:'The record changed without a click receipt. Reading '+record.id+'.'});
        return;
      }
    }
    if(s.phase==='skipping'){
      const key='skipped:'+new URL(c.task.url).origin+':'+s.record.id;
      await set({[key]:{id:s.record.id,at:Date.now(),record:s.record,reason:s.blockReason}});
      await logEvent('record_skipped',{recordId:s.record.id,nextRecordId:record.id,reason:s.blockReason});
      await beginRead(s,{readDueAt:Date.now()+(s.delay||0)*1000,skipCount:(s.skipCount||0)+1,message:'Skipped '+s.record.id+'. Reading '+record.id+'.'});
    }else{
      const count=await countConfirmed(c,s);
      await logEvent('record_advanced',{recordId:s.record.id,nextRecordId:record.id,count});
      if(s.limit&&count>=s.limit){await advance(s,{count,phase:'read',running:false,pending:null,message:'Task limit reached: '+count+' confirmed submissions.'});return;}
      await beginRead(s,{count,readDueAt:Date.now()+(s.delay||0)*1000,message:'Advanced to '+record.id+'.'});
    }
    return;
  }
  if(s.phase==='submitted'&&!s.counted&&c.success&&await task(c,'confirmed',c.success)){
    const count=await countConfirmed(c,s);
    if(s.limit&&count>=s.limit){
      const next=separateNext(map);
      await advance(s,{count,counted:true,pending:null,running:false,...(next?{phase:'delay',queuedKind:'next',dueAt:0}:{}),message:'Task limit reached: '+count+' confirmed submissions.'});
      return;
    }
    if(separateNext(map)){
      await delayNextRecord(s,'next',{count,counted:true});
    }else{
      await advance(s,{count,counted:true,pending:null,message:'Submission confirmed. Waiting for the next record.'});
    }
    return;
  }
  if(record && s.pending?.documentKey===identity.documentKey){
    await attemptClick(c,s,map,identity);
    return;
  }
  if(Date.now()-s.since>15000)await waitToRetry(s,'Waiting for Matrix GO to advance from '+s.record.id+'.');
}
async function tick(){
  if(busy)return;
  busy=true;
  let s;
  try{
    const c=await get();
    s=c.state;
    if(!s?.running)return;
    if(['read','blocked'].includes(s.phase)&&s.endAt&&Date.now()>=s.endAt){await advance(s,{running:false,message:'Run time limit reached.'});return;}
    if(s.phase==='read'&&s.readDueAt>Date.now())return;
    if(s.retryAt>Date.now())return;
    const identity=await task(c,'identity');
    if(identity?.url!==c.task.url || (s.job && s.job!==identity.job))throw Error('Waiting for the paired Matrix GO job.');
    if(['submitted','next','skipping'].includes(s.phase)){
      await finishClick(c,s,identity);
      return;
    }
    const {map,record}=await scan(c);
    if(s.phase==='read'){
      if(s.limit&&s.count>=s.limit){await advance(s,{running:false,message:'Task limit reached: '+s.count+' confirmed submissions.'});return;}
      if(s.endAt&&Date.now()>=s.endAt){await advance(s,{running:false,message:'Run time limit reached.'});return;}
      if(s.readDueAt>Date.now())return;
      const key=recordKey(c.task.url,record.id);
      const done=(await chrome.storage.local.get(key))[key];
      if(done){
        if(s.preview||s.provider==='api')throw Error('Already submitted record '+record.id+'.');
        await advance(s,{phase:'blocked',job:identity.job,record,token:'MatrixGO-'+crypto.randomUUID(),
          blockReason:'Already submitted record '+record.id+'.',message:'Waiting for another record.'});
        return;
      }
      await task(c,'notice','');
      await logEvent('record_detected',{record});
      await set({map});
      await advance(s,{phase:'sending',job:identity.job,record,counted:false,flaggedAnswer:null,
        token:'MatrixGO-'+crypto.randomUUID(),message:'Sending record '+record.id+'.'});
      return;
    }
    if(recordDifferences(record,s.record).length){
      if(s.preview)throw Error('The record changed during the preview.');
      await beginRead(s,{message:'Matrix GO changed records. Reading the current form.'});
      return;
    }
    if(s.phase==='delay'){
      if(Date.now()<s.dueAt)return;
      const kind=s.queuedKind;
      if(kind==='submit' && c.success && await task(c,'confirmed',c.success))throw Error('Waiting for the previous confirmation to clear.');
      await prepareClick(c,s,map,identity,kind,{submit:'submitted',skip:'skipping',next:'next'}[kind]);
      return;
    }
    if(s.phase==='blocked'){
      if(await task(c,'canSkip')){
        await delayNextRecord(s,'skip');
        return;
      }
      if(s.reasonRetried){
        const choices=await task(c,'reasonChoices',map);
        if(choices.length && JSON.stringify(choices)!==JSON.stringify(s.choices)){
          await requestAnswer(s,'Use the updated reason choices shown by Matrix GO.',{choices,reasonRetried:false});
          return;
        }
      }
      await waitToRetry(s,s.blockReason+' Waiting for another record or an available Skip record button.');
      return;
    }
    if(s.phase==='sending'&&s.provider==='api'){
      const r=await localAPI(c,'/jobs',{token:s.token,record:s.record,options:{cache:s.apiOptions.cache,ttl:s.apiOptions.ttl,effort:s.apiOptions.effort},feedback:s.feedback||'',choices:s.choices||invalidReasons});
      await set({apiSpending:r.spending});
      await advance(s,{phase:'api-answer',since:Date.now(),message:'API request accepted for '+record.id+'.'});return;
    }
    if(s.phase==='api-answer'){
      const r=await localAPI(c,'/jobs/'+s.token);
      if(r.spending)await set({apiSpending:r.spending});
      if(['queued','running'].includes(r.status)){await advance(s,{message:r.message||'API reviewing '+record.id+'.'});return;}
      if(r.status!=='done')throw Error(r.error||'API request stopped: '+r.status);
      if(r.architecture!=='1.3.6 parallel independent dual pass with teaching'||r.stages?.length!==2||!r.verification)throw Error('Accuracy-first bridge required: missing dual-pass audit.');
      check(r.answer,s);
      await logEvent('api_answer',{recordId:record.id,token:s.token,answer:r.answer,usage:r.usage,cost:r.cost_usd,elapsed:r.elapsed_seconds});
      await advance(s,{phase:'fill',answer:r.answer,dualPassVerified:true,message:'Applying API answer to '+record.id+'.'});return;
    }
    if(s.phase==='sending'){
      await chrome.tabs.update(c.chat.id,{active:true});
      if(!await active(s))return;
      const receipt=await chat(c,sendPrompt,[prompt(s)]);
      if(!receipt?.sent){
        if(/security warning|unusual activity|rate limit/i.test(receipt?.error||''))throw Error(receipt.error);
        await logEvent('composer_wait',{recordId:record.id,token:s.token,error:receipt?.error,diagnostic:receipt?.diagnostic});
        await advance(s,{message:receipt?.error||'No response from paired chat tab.'});
        return;
      }
      await logEvent('prompt_delivered',{recordId:record.id,token:s.token});
      await advance(s,{phase:'answer',since:Date.now(),lastWaitLog:0,message:'Waiting for the answer for '+record.id+'.'});
      return;
    }
    if(s.phase==='answer'){
      const inspected=await chat(c,inspectReply,[s.token]);
      if(!inspected||inspected.error)throw Error(inspected?.error||'Waiting for access to the paired chat.');
      if(!inspected.answer){
        if(!inspected.diagnostic.generating && Date.now()-s.since>300000){
          if(s.preview)throw Error('Chat answer timed out.');
          await requestAnswer(s,'The previous reply did not contain the required JSON. Return one complete object for this record.');
        }else if(Date.now()-(s.lastWaitLog||0)>30000){
          await logEvent('waiting_for_answer',{recordId:record.id,token:s.token,diagnostic:inspected.diagnostic});
          await advance(s,{lastWaitLog:Date.now(),message:'Waiting for the answer for '+record.id+'.'});
        }
        return;
      }
      const a=inspected.answer;
      try{check(a,s);}catch(e){
        if(s.preview)throw e;
        await logEvent('answer_rejected',{recordId:record.id,reason:e.message});
        await requestAnswer(s,'The previous JSON failed validation. '+e.message+' Return a complete corrected JSON object.');
        return;
      }
      await logEvent('answer_detected',{recordId:record.id,answer:a});
      await advance(s,{phase:'fill',answer:a,message:'Applying the answer to '+record.id+'.'});
      return;
    }
    if(s.phase!=='fill'){await beginRead(s);return;}
    const a=s.answer;
    await chrome.tabs.update(c.task.id,{active:true});
    if(!await active(s))return;
    let result;
    try{result=await task(c,'fill',map,record,a);}catch(e){
      if(s.preview || s.provider==='api' || a.valid || !e.message.startsWith('Matrix GO has no matching invalidity option'))throw e;
      const choices=await task(c,'reasonChoices',map);
      if(!choices.length)throw Error('Waiting for the invalidity choices to load.');
      if(!s.reasonRetried || JSON.stringify(choices)!==JSON.stringify(s.choices)){
        await requestAnswer(s,'The previous reason did not match a displayed option. Recheck the record using these actual form choices.',
          {choices,reasonRetried:true});
      }else{
        const blockReason='No applicable invalidity option for '+record.id+'.';
        await logEvent('unresolved_record',{recordId:record.id,answer:a,choices});
        await advance(s,{phase:'blocked',blockReason,message:blockReason});
      }
      return;
    }
    if(!result||result.id!==record.id||result.valid!==a.valid||result.modify!==a.modify||result.norm!==a.norm)
      throw Error('Waiting for the form choices to match the answer.');
    await logEvent('form_fill_result',{recordId:record.id,result});
    const verified=await task(c,'verify',map,record,a);
    if(!verified?.ok)throw Error('Waiting for form verification. '+(verified?.error||''));
    if(!await active(s))return;
    if(s.preview || (s.provider==='api'&&a.review)){
      const message=(s.preview?'Preview ready':'Flagged record paused before submission')+' for record '+record.id+'. '+(a.reason||'Check the selected choices and any revised text.');
      await task(c,'notice',message);
      await advance(s,{running:false,message});
      return;
    }
    if(c.success && await task(c,'confirmed',c.success))throw Error('Waiting for the previous submission message to clear.');
    const changes={flaggedAnswer:a.review||!a.valid?a:null};
    if(separateNext(map))await prepareClick(c,s,map,identity,'submit','submitted',changes);
    else await delayNextRecord(s,'submit',changes);
  }catch(e){
    if(s && await active(s)){
      // Some actions persist a new phase before an external click. Always
      // recover from the saved phase, not the phase at the start of the tick.
      const {state:latest}=await chrome.storage.local.get('state');
      if(latest.session!==s.session||!latest.running)return;
      if(latest.preview||latest.provider==='api'||/unusual activity|suspicious activity|security challenge|rate limit/i.test(e.message)){
        await advance(latest,{running:false,message:'Stopped safely. '+e.message});
      }else{
        await waitToRetry(latest,e.message);
      }
      if(!latest.failures)await logEvent('error',{phase:latest.phase,recordId:latest.record?.id||null,message:e.message});
    }
  }finally{busy=false;}
}
let timer;
async function loop(){
  clearTimeout(timer);
  try{await tick();}
  finally{
    const {state}=await chrome.storage.local.get('state');
    clearTimeout(timer);
    if(state?.running)timer=setTimeout(loop,Math.max(1600,Math.min(60000,(state.retryAt||0)-Date.now())));
  }
}
async function wake(){
  const {state}=await chrome.storage.local.get('state');
  if(state?.running){
    await chrome.alarms.create('matrix-watch',{periodInMinutes:0.5});
    await loop();
  }
}
chrome.runtime.onStartup.addListener(async()=>{const {state}=await chrome.storage.local.get('state');if(state?.running&&state.provider==='api')await set({state:{...state,running:false,session:crypto.randomUUID(),message:'Browser restarted; inspect the current record and logs before restarting.'}});else await wake();});
chrome.runtime.onInstalled.addListener(async()=>{const {state}=await chrome.storage.local.get('state');if(state?.running)await set({state:{...state,running:false,session:crypto.randomUUID(),message:'Extension updated. Review the current form before starting a new run.'}});});
chrome.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='matrix-watch'&&!busy)loop();});
chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  (async()=>{
    const c=await get();const status=message=>set({state:{...c.state,running:false,message}});
    if(m.op==='send-prompt'){
      if(!c.state?.running||c.state.phase!=='sending')throw Error('No record prompt is waiting to be sent.');
      if(!busy)await loop();
      return;
    }
    if(m.op==='api-status'){const r=await localAPI(c,'/status');await set({apiSpending:r.spending});return await set({apiConnection:r});}
    if(m.op==='api-code'){if(c.state?.running)throw Error('Stop the current run first.');if(typeof m.code!=='string'||!/^[-_A-Za-z0-9]{30,100}$/.test(m.code))throw Error('Invalid local pairing code.');await set({apiPairCode:m.code});const r=await localAPI({...c,apiPairCode:m.code},'/status');await set({apiSpending:r.spending,apiConnection:r});return;}
    if(m.op==='stop'){
      await writeState(async()=>{
        const {state}=await chrome.storage.local.get('state');
        await set({state:{...state,running:false,session:crypto.randomUUID(),message:'Stopped.'}});
      });
      if(c.state?.provider==='api'&&c.state.token)await localAPI(c,'/cancel/'+c.state.token,{}).catch(()=>{});
      return;
    }
    if(c.state?.running&&['chat','task'].includes(m.op)){
      const url=await execute(m.tab,()=>location.origin+location.pathname);
      if(url!==c[m.op]?.url)throw Error('Choose the original paired page to reconnect this run.');
      if(m.op==='task'&&c.state.job){
        const identity=await task({task:{id:m.tab}},'identity');
        if(identity.job!==c.state.job)throw Error('Choose the same Matrix GO job.');
      }
      await set({[m.op]:{...c[m.op],id:m.tab,url}});
      return;
    }
    if(c.state?.running)throw Error('Stop the current run first.');
    if(m.op==='setting-patch'){
      await queueSettings(async()=>{
        const {options={},chat,state}=await get();
        if(state?.running)throw Error('Stop the current run first.');
        const patch=m.patch||{};
        if(Object.keys(patch).some(k=>!['provider','mode','limit','delay','duration','cache','ttl','effort','stopOnReview'].includes(k)))throw Error('Unknown setting.');
        const merged={provider:'api',mode:'limited',limit:100,delay:0,duration:0,cache:true,ttl:'30m',effort:'high',stopOnReview:true,...options,...patch};
        if(!merged.limit)merged.limit=10;
        validateOptions(merged);
        await set({options:merged});
      });return;
    }
    if(m.op==='settings'){await queueSettings(()=>set({options:{...validateOptions(m.options),limit:m.options.limit||c.options?.limit||10}}));await status('Run settings saved.');return;}
    if(['chat','task'].includes(m.op)){
      const url=await execute(m.tab,()=>location.origin+location.pathname);
      if(m.op==='chat'){
        const opts=validateOptions(m.options);if(opts.provider==='api')throw Error('API mode needs no chat tab. Connect the local bridge instead.');
        const valid=opts.provider==='chatgpt'?/^https:\/\/chatgpt\.com\/(?:.*\/)?c\/[^/]+\/?$/.test(url):/^https:\/\/(?:www\.)?grok\.com\/(?:c|chat)\/[^/]+\/?$/.test(url);
        if(!valid)throw Error('Open an existing '+opts.provider+' conversation (not its home page), then pair it.');
        await queueSettings(()=>set({options:{...opts,limit:opts.limit||c.options?.limit||10}}));
      }
      if(m.op==='task'&&m.tab===c.chat?.id)throw Error('Choose the Matrix GO tab.');
      const changes={[m.op]:{id:m.tab,url,...(m.op==='chat'?{provider:m.options.provider}:{})}};if(m.op==='task'&&url!==c.task?.url){changes.map={};changes.success='';}
      if(m.op==='task'){
        const detected=await task({task:changes.task},'detect');
        if(detected){changes.map=detected;changes.success='';await set(changes);await status('Task paired. All fields mapped automatically.');return;}
      }
      await set(changes);await status('Paired '+m.op+' tab.');return;
    }
    if(m.op==='picked'){
      if(sender.tab?.id!==c.task?.id||!m.selector)throw Error('Unexpected pick.');
      await set({map:{...c.map,[m.key]:{selector:m.selector,signature:m.signature}}});await status('Mapped '+m.key+'.');return;
    }
    if(m.op==='save'){await set({success:m.success});await status('Saved the submission confirmation text.');return;}
    if(m.op==='pick'){if(m.tab!==c.task?.id)throw Error('Pick from the paired task tab.');await task(c,'pick',m.field);return;}
    if(!['preview','run'].includes(m.op))throw Error('Unknown command.');
    if(busy)throw Error('A previous step is finishing. Try again in a moment.');
    const opts=validateOptions(m.options);
    if(!c.task)throw Error('Pair the Matrix GO task tab first.');
    if(opts.provider==='api'){const r=await localAPI(c,'/status');if(r.architecture!=='1.3.6 parallel independent dual pass with teaching')throw Error('Start the v1.3.6 local bridge first.');if(r.pdfs!==6||r.workbooks?.length!==3)throw Error('Mandatory references missing.');if(r.spending.uncertain)throw Error('Check the uncertain API charge before continuing.');await set({apiSpending:r.spending});}
    else if(!c.chat||opts.provider!==(c.chat.provider||'chatgpt'))throw Error('Pair a conversation for the selected AI provider first.');
    await queueSettings(()=>set({options:{...opts,limit:opts.limit||c.options?.limit||10}}));
    if(m.op==='preview'){
      for(const k of ['id','original','translation','normalized','valid','modifyYes','modifyNo','normYes','normNo','revision','normRevision'])
        if(!c.map?.[k])throw Error('Pick the '+k+' field first.');
    }
    if(c.map?.next&&!c.success&&m.op==='run')throw Error('Save the exact success message for the separate Next button.');
    const resume=m.op==='run'&&c.state?.provider===opts.provider&&!c.state?.preview&&(['submitted','next','skipping'].includes(c.state?.phase)||
      (c.state?.phase==='delay'&&c.state.queuedKind==='next'));
    const state=resume?{...c.state,count:0,skipCount:0,retryAt:0}:{phase:'read',preview:m.op==='preview',count:0,skipCount:0};
    await set({state:{...state,provider:opts.provider,apiOptions:{cache:opts.cache,ttl:opts.ttl,effort:opts.effort,stopOnReview:true},limit:m.op==='preview'?0:opts.limit,delay:m.op==='preview'?0:opts.delay,endAt:m.op==='run'&&opts.duration?Date.now()+opts.duration*60000:0,running:true,session:crypto.randomUUID(),message:resume?'Checking the last action.':'Reading current record.'}});
    await chrome.alarms.create('matrix-watch',{periodInMinutes:0.5});loop();
  })().then(()=>reply({ok:true}),e=>reply({error:e.message}));return true;
});

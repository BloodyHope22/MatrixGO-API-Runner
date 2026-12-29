const fields={id:'Text ID value',original:'Original text value',translation:'Translation text value',normalized:'Number-norm text value',valid:'Valid option',invalid:'Invalid option',modifyYes:'Translation Yes',modifyNo:'Translation No',normYes:'Number-Norm Yes',normNo:'Number-Norm No',revision:'Revised translation input',normRevision:'Normalized text input',submit:'Submit button',next:'Next button (if separate)'};
const $=id=>document.getElementById(id);
for(const [key,title] of Object.entries(fields)) $('field').add(new Option(title,key));
let countdown,settingsLoaded=false;
function settings(){
  const provider=$('provider').value,mode=$('mode').value;
  const integer=(id,min,max)=>{const raw=$(id).value;const n=Number(raw);if(raw===''||!Number.isInteger(n)||n<min||n>max)throw Error('Invalid '+id+' (expected '+min+'–'+max+').');return n;};
  return {provider,mode,cache:$('cache').checked,ttl:$('ttl').value,effort:$('effort').value,stopOnReview:true,limit:mode==='limited'?integer('limit',1,1000000):0,delay:integer('delay',0,86400),duration:integer('duration',0,10080)};
}
function updateLimitVisibility(){$('limitRow').hidden=$('mode').value!=='limited';$('apiPanel').hidden=$('provider').value!=='api';$('chat').hidden=$('provider').value==='api';$('ttl').disabled=!$('cache').checked;}
// Persist the selected provider immediately, independently of unfinished numeric edits.
// Storage writes are initiated directly in the change handler before popup dismissal.
function persistField(id){
  if(!settingsLoaded)return;
  updateLimitVisibility();
  const value=['cache','stopOnReview'].includes(id)?$(id).checked:$(id).value;
  const patch={};
  if(['provider','mode','cache','ttl','effort','stopOnReview'].includes(id))patch[id]=value;
  else{
    const bounds={limit:[1,1000000],delay:[0,86400],duration:[0,10080]}[id];
    const n=Number(value);
    if(value===''||!Number.isInteger(n)||n<bounds[0]||n>bounds[1])return;
    patch[id]=n;
  }
  // Send to the worker, whose lifetime is independent of the popup.
  chrome.runtime.sendMessage({op:'setting-patch',patch}).then(r=>{if(r?.error)$('status').textContent=r.error;}).catch(e=>$('status').textContent=e.message);
}
for(const id of ['provider','mode','limit','delay','duration','cache','ttl','effort','stopOnReview']){
  $(id).addEventListener('change',()=>persistField(id));
  if(['limit','delay','duration'].includes(id))$(id).addEventListener('input',()=>persistField(id));
}
$('saveSettings').onclick=async()=>{try{const opts=settings();const r=await chrome.runtime.sendMessage({op:'settings',options:opts});if(r.error)throw Error(r.error);await refresh();}catch(e){$('status').textContent=e.message;}};

async function refresh(){
  const stored=await chrome.storage.local.get(null);
  const {state={},success='',options={},chat}=stored;
  if(!settingsLoaded){$('provider').value=options.provider||'api';$('mode').value=options.mode||'limited';$('limit').value=options.limit||100;$('delay').value=options.delay||0;$('duration').value=options.duration||0;$('cache').checked=options.cache!==false;$('ttl').value=options.ttl||'30m';$('effort').value=['high','xhigh','max'].includes(options.effort)?options.effort:'high';$('stopOnReview').checked=true;$('apiCode').value=stored.apiPairCode||'';updateLimitVisibility();settingsLoaded=true;}
  for(const id of ['provider','mode','limit','delay','duration','saveSettings','cache','ttl','effort','stopOnReview','apiCode','connectAPI'])$(id).disabled=id==='stopOnReview'||!!state.running;
  $('ttl').disabled=!!state.running||!$('cache').checked;
  const sp=stored.apiSpending;if(sp)$('apiSpend').textContent='Estimated used: $'+Number(sp.spent).toFixed(5)+' / $5.00 | reserved: $'+Number(sp.reserved).toFixed(5)+(sp.uncertain?' | uncertain charge: STOP':'');
  const total=Object.keys(stored).filter(key=>key.startsWith('completed:')).length;
  clearInterval(countdown);
  function render(){
    let message=state.message||'Connect the selected provider, then pair the Matrix GO task tab.';
    if(state.running && state.phase==='delay' && Date.now()<state.dueAt){
      const seconds=Math.ceil((state.dueAt-Date.now())/1000);
      message='Loading the next record in '+seconds+'s.';
    }
    $('sendPrompt').hidden=!(state.running&&state.phase==='sending'&&state.provider!=='api');
    if(state.running&&state.phase==='read'&&state.readDueAt>Date.now())message='Next task in '+Math.ceil((state.readDueAt-Date.now())/1000)+'s.';
    $('status').textContent=message+'\nPaired AI: '+($('provider').value==='api'?'Local API bridge':(chat?.provider|| (chat?'chatgpt':'none')))+'\nSubmitted this run: '+(state.count||0)+(state.limit?' / '+state.limit:'')+'\nTotal unique submissions: '+total+(state.endAt&&state.running?'\nTime remaining: '+Math.max(0,Math.ceil((state.endAt-Date.now())/1000))+'s':'')+
      (state.skipCount?'\nSkipped this run: '+state.skipCount:'');
  }
  render();
  if(state.running)countdown=setInterval(render,1000);
  if(document.activeElement!==$('success'))$('success').value=success;
}
async function command(op){const [tab]=await chrome.tabs.query({active:true,currentWindow:true});const r=await chrome.runtime.sendMessage({op,tab:tab.id,field:$('field').value,success:$('success').value.trim(),...(['chat','run','preview'].includes(op)?{options:settings()}: {})});if(r.error){$('status').textContent=r.error;return;}if(op==='pick')window.close();else await refresh();}
for(const op of ['chat','task','pick','save','preview','run','stop','sendPrompt'])$(op).onclick=()=>command(op==='sendPrompt'?'send-prompt':op).catch(e=>$('status').textContent=e.message);
async function downloadLog(){
  const stored=await chrome.storage.local.get(null);
  const debugLog=stored.debugLog||[];
  const flaggedSubmissions=Object.entries(stored)
    .filter(([key,entry])=>key.startsWith('completed:')&&entry.answer)
    .map(([,entry])=>entry)
    .sort((a,b)=>a.at-b.at);
  const skippedRecords=Object.entries(stored).filter(([key])=>key.startsWith('skipped:')).map(([,entry])=>entry);
  const payload={createdAt:new Date().toISOString(),entryCount:debugLog.length,entries:debugLog,flaggedSubmissions,skippedRecords};
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
  const url=URL.createObjectURL(blob);const a=document.createElement('a');
  a.href=url;a.download='matrixgo-chat-runner-log-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  $('status').textContent='Downloaded '+debugLog.length+' diagnostic log entries.';
}
$('downloadLog').onclick=()=>downloadLog().catch(e=>$('status').textContent='Could not download log: '+e.message);
chrome.storage.onChanged.addListener(refresh);refresh();


$('connectAPI').onclick=async()=>{try{const r=await chrome.runtime.sendMessage({op:'api-code',code:$('apiCode').value.trim()});if(r.error)throw Error(r.error);await refresh();$('status').textContent='Local bridge connected. Pair the Matrix GO task tab, then test one. This check made no model request.';}catch(e){$('status').textContent=e.message;}};
$('apiLogs').onclick=async()=>{try{const {apiPairCode}=await chrome.storage.local.get('apiPairCode');const r=await fetch('http://127.0.0.1:8765/logs',{headers:{Authorization:'Bearer '+(apiPairCode||'')}});const data=await r.json();if(!r.ok)throw Error(data.error);const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='matrixgo-api-qa-log-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(e){$('status').textContent=e.message;}};

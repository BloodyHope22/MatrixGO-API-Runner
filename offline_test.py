"""Run a previously captured record set against the local bridge, without browser submission."""
import argparse, getpass, json, time, urllib.request, urllib.error, uuid
from pathlib import Path

def main():
    p=argparse.ArgumentParser();p.add_argument('log');p.add_argument('--limit',type=int,default=100);p.add_argument('--exact-preflight',action='store_true');p.add_argument('--no-cache',action='store_true');p.add_argument('--ttl',choices=['30m','12h'],default='30m');p.add_argument('--effort',choices=['none','low','medium','high','xhigh','max'],default='high');a=p.parse_args()
    raw=json.loads(Path(a.log).read_text(encoding='utf-8-sig')); items=raw if isinstance(raw,list) else [r['record'] for r in raw.get('entries',[]) if r.get('event')=='record_detected' and 'record' in r]+[r['request']['record'] for r in raw.get('jobs',[]) if 'record' in r.get('request',{})]
    records=[];seen=set()
    for r in items:
        if all(isinstance(r.get(k),str) for k in ('id','original','translation','normalized')):
            key=(r['id'],r['original'],r['translation'],r['normalized'])
            if key not in seen:seen.add(key);records.append(r)
    records=records[:max(0,a.limit)]
    if not records:raise SystemExit('No usable record objects in input.')
    code=getpass.getpass('Local pairing code (NOT API key): ')
    def request(path,body=None):
        req=urllib.request.Request('http://127.0.0.1:8765'+path,data=json.dumps(body).encode() if body is not None else None,headers={'Authorization':'Bearer '+code,'Content-Type':'application/json'})
        try:
            with urllib.request.urlopen(req,timeout=15) as f:return json.load(f)
        except urllib.error.HTTPError as e:raise RuntimeError(json.load(e).get('error','Local error')) from None
        except urllib.error.URLError as e:raise SystemExit('Local bridge connection failed. Start START_MATRIXGO.bat and leave it open; check earlier jobs before retrying. '+str(e.reason)) from None
    print('Testing',len(records),'records; API calls cost money; no Matrix GO submissions.')
    if input('Type YES to start: ')!='YES':return
    out=Path('offline-results-'+time.strftime('%Y%m%d-%H%M%S')+'.jsonl')
    for i,r in enumerate(records,1):
        # Historical answers are local comparison targets ONLY, never supplied to the API.
        expected=r.get("historical_answer")
        r={k:v for k,v in r.items() if k in ("id","platformId","original","translation","normalized")}
        token='MatrixGO-'+str(uuid.uuid4());request('/jobs',{'token':token,'record':r,'options':{'cache':not a.no_cache,'ttl':a.ttl,'effort':a.effort,'exact_preflight':a.exact_preflight}})
        while True:
            time.sleep(.25);status=request('/jobs/'+token)
            if status['status'] not in ('queued','running'):break
        if expected is not None and status.get('status')=='done':
            from server import consensus
            _,comparison=consensus(r,status['answer'],expected)
            status['historical_comparison']={'reference':expected,'comparison':comparison,'note':'Local reference answer, not an official client-scored label. Differences need semantic review.'}
        with out.open('a',encoding='utf-8') as f:f.write(json.dumps({'token':token,**status},ensure_ascii=False)+'\n')
        print(i,'/',len(records),r['id'],status['status'],status.get('cost_usd'),status.get('error',''),flush=True)
        if status['status']!='done':break
    print('Saved',out)
if __name__=='__main__':main()

"""Matrix GO local API bridge. Python 3.10+, standard library only."""
import argparse, datetime, getpass, hashlib, hmac, json, os, pathlib, posixpath, re, secrets, sqlite3, threading, time, unicodedata, urllib.request, urllib.error, uuid, zipfile, xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from decimal import Decimal
from teaching import Teaching, warnings as teaching_warnings
from concurrent.futures import ThreadPoolExecutor, as_completed
ROOT = pathlib.Path(__file__).resolve().parent
DATA = ROOT / 'data'
GUIDES = ROOT / 'guidelines'
MODEL = 'gpt-6-luna'
PDFS = [f'reference-{i:02}.pdf' for i in range(1,7)]
BOOKS = [f'workbook-{i:02}.xlsx' for i in range(1,4)]
INVALID = ['the digits in Arabizi / Franco-Arabic are ambiguous','contains a mathematical formula, URL, chemical formula, list-style Q&A, or questionnaire-style Q&A','contains unclean sentences (profanity or sensitive content)']
FIELDS = {k:{'type':'boolean' if k in ('valid','modify','norm','review') else 'string'} for k in ('token','id','valid','modify','norm','review','translation','normalized','reason')}
SCHEMA = {'type':'json_schema','name':'matrix_go_qa','strict':True,'schema':{'type':'object','properties':FIELDS,'required':list(FIELDS),'additionalProperties':False}}
CAP = Decimal('5.00')
MAX_OUTPUT = 4096
# Verified GPT-6 Luna Standard context and long-context rates, Dec 9 2026.
CONTEXT_LIMIT = 1050000
ARCHITECTURE = "1.3.6 parallel independent dual pass with teaching"
DIGITS = dict(zip('zero one two three four five six seven eight nine'.split(),'0123456789'))
ARWORDS = dict(zip('صفر واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية تسعة'.split(),'0123456789'))
ARWORDS.update({'اثنين':'2','إثنان':'2','إثنين':'2'})
EAST = str.maketrans('0123456789','٠١٢٣٤٥٦٧٨٩')
STOP = set('a an the i me my you your he she his her we our they their it to on in at by using use make call phone voice video with and of for now please would can could want need via again do is are should must have has had'.split()) | set(DIGITS) | {'s','t','re','ll','d','ve','m','from','through','start'}
def clean(s):
    text=''.join(c for c in unicodedata.normalize('NFKC',str(s)).casefold() if not unicodedata.combining(c))
    return ' '.join(re.sub(r'[^\w]+',' ',text).split())
def sha(b): return hashlib.sha256(b).hexdigest()
def stamp(): return datetime.datetime.now(datetime.timezone.utc).isoformat()
def dump(x): return json.dumps(x,ensure_ascii=False,separators=(',',':'))
def month(): return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m')
def atomic(path,obj):
    temp=path.with_suffix('.tmp'); temp.write_text(dump(obj),encoding='utf-8'); temp.replace(path)

def workbook(path):
    """Read all stored worksheet cells, including hidden sheets, with labels. No Excel installation."""
    with zipfile.ZipFile(path) as z:
        ss=[]
        if 'xl/sharedStrings.xml' in z.namelist():
            ss=[''.join(t.text or '' for t in s.findall('.//{*}t')) for s in ET.fromstring(z.read('xl/sharedStrings.xml')).findall('{*}si')]
        rels={r.get('Id'):r.get('Target') for r in ET.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
        for sh in ET.fromstring(z.read('xl/workbook.xml')).findall('.//{*}sheet'):
            rid=next(v for k,v in sh.attrib.items() if k.endswith('}id'))
            target=rels[rid]; part=target.lstrip('/') if target.startswith('/') else posixpath.normpath(posixpath.join('xl',target))
            if not part.startswith('xl/worksheets/') or not part.endswith('.xml'):
                raise ValueError(f'Unsupported sheet type in {path.name}: {sh.get("name")}')
            rows=[]; headers={}; n=0
            for r in ET.fromstring(z.read(part)).findall('.//{*}sheetData/{*}row'):
                n+=1; cells={}
                for c in r.findall('{*}c'):
                    col=re.match(r'[A-Z]+',c.get('r',''))
                    if not col: continue
                    v=c.findtext('{*}v') or ''
                    if c.get('t')=='s' and v: v=ss[int(v)]
                    elif c.get('t')=='inlineStr': v=''.join(t.text or '' for t in c.findall('.//{*}t'))
                    # Search formula expression too if cached value is absent.
                    if not v and c.findtext('{*}f'): v='[formula] '+c.findtext('{*}f')
                    if v.strip(): cells[col.group()]=v
                if n==1: headers=cells
                rows.append((r.get('r',str(n)),cells))
            yield sh.get('name'),headers,rows

class References:
    def __init__(self):
        self.pdfs=[]; self.books=[]; self.rows=[]; self.coverage=[]; self.fingerprints={}
        for name in PDFS:
            p=GUIDES/name; b=p.read_bytes()
            if not b.startswith(b'%PDF-'): raise ValueError('Invalid PDF: '+name)
            digest=sha(b); self.pdfs.append({'name':name,'sha256':digest,'path':p}); self.fingerprints[name]=digest
        for name in BOOKS:
            p=GUIDES/name; self.fingerprints[name]=sha(p.read_bytes()); self.books.append(name)
            for sheet,headers,rows in workbook(p):
                self.coverage.append({'file':name,'sheet':sheet,'stored_rows':len(rows)})
                for row,cells in rows:
                    labeled={f'{k}: {headers.get(k,k)}':v for k,v in cells.items()}
                    normalized={k:clean(v) for k,v in labeled.items()}
                    # All cells searchable locally. Only task-related fields go to the API; never annotator lists or stats.
                    relevant={k:v for k,v in labeled.items() if any(t in k.casefold() for t in ('record id','text id','source text','original text','question','answer','translation','tranlation','number-norm','number norm','issue','client suggested','comments from vendors','pm reply','appeal status','reason if','revised number')) and 'annotator' not in k.casefold()}
                    source=[v for k,v in normalized.items() if 'source text' in k.casefold() or 'original text' in k.casefold()]
                    ids={k:v for k,v in normalized.items() if 'record id' in k.casefold() or 'text id' in k.casefold()}
                    self.rows.append((name,sheet,row,normalized,relevant,source,ids))
        self.prompt=(ROOT/'qa_prompt.txt').read_text(encoding='utf-8'); self.teaching=Teaching()
    def verify(self):
        self.teaching.verify()
        for name,digest in self.fingerprints.items():
            if sha((GUIDES/name).read_bytes())!=digest: raise ValueError('Reference changed: '+name+'. Restart bridge to reload.')
    def search(self,record):
        original=clean(record['original']); tokens=set(original.split())-STOP; phrases=set()
        for x in ('nine seven call','v p three thousand','sim one','sim two','sim card','slot one','slot two','face to face','voicecall','meetime','night night','phone number','same origin','soundbox','mediapad','notepad','eight am','one kilometer','whats app','whatsapp','line','uu call'):
            if re.search(r'(?<!\w)'+re.escape(x)+r'(?!\w)',original): phrases.add(x)
        exact=[]; related=[]; qa=[]; searched=0
        # Client Q&A rows do not have a Source Text column. Retain their question and answer
        # separately and retrieve relevant rulings, never assert an exact source match from a question.
        for name,sheet,row,allcells,fields,sources,ids in self.rows:
            searched+=1
            if not fields or row=='1': continue
            qfields={k:v for k,v in fields.items() if 'question' in k.casefold() or 'answer' in k.casefold()}
            qtext=' '.join(v for k,v in qfields.items() if 'question' in k.casefold())
            atext=' '.join(v for k,v in qfields.items() if 'answer' in k.casefold())
            qtokens=set(clean(qtext).split())
            qoverlap=tokens & qtokens
            qphrases=[p for p in phrases if p in clean(qtext)]
            if qtext and atext and (qoverlap or qphrases):
                qa.append((len(qoverlap)+4*len(qphrases),{'file':name,'sheet':sheet,'row':row,'match':'related question-and-answer candidate; check context','fields':qfields}))
            exact_source=bool(original and original in sources)
            # Never assume displayed Text ID is the same as workbook Record ID.
            same_record=bool(record.get('platformId') and any(v==str(record['platformId']) for k,v in ids.items() if 'record id' in k.casefold()))
            same_text=any(v==record['id'] for k,v in ids.items() if 'text id' in k.casefold())
            numeric_only=any(v==record['id'] for v in ids.values())
            match_type='exact source' if exact_source else 'typed ID candidate; verify source' if same_record or same_text else 'numeric ID collision candidate; NOT verified' if numeric_only else ''
            source_text=' '.join(sources); words=set(source_text.split()); shared=tokens & words
            matched_phrases=[p for p in phrases if re.search(r'(?<!\w)'+re.escape(p)+r'(?!\w)',source_text)]
            # Exact source or ID matches are never silently dropped. Similar rows are examples only.
            item={'file':name,'sheet':sheet,'row':row,'match':match_type or 'related example only','fields':fields}
            if match_type: exact.append(item)
            elif shared or matched_phrases:
                score=4*len(matched_phrases)+len(shared)+max([len(tokens & set(s.split()))/(1+len(tokens | set(s.split()))) for s in sources]+[0])*5
                evidence=' '.join(v for k,v in fields.items() if any(x in k.casefold() for x in ('issue description','appeal status','pm reply','client suggested')))
                if evidence: score+=1.0
                if name.startswith('Questions'): score+=0.5
                related.append((score,item))
        related.sort(key=lambda x:x[0],reverse=True)
        # All exact candidates + up to 12 diverse relevant examples. Do not imply exhaustive semantic relevance.
        examples=[]; seen=set()
        for _,item in related:
            key=clean(' '.join(v for k,v in item['fields'].items() if 'source text' in k.casefold() or 'original text' in k.casefold())+' '+ ' '.join(v for k,v in item['fields'].items() if 'issue description' in k.casefold() or 'appeal status' in k.casefold()))
            if key in seen: continue
            seen.add(key); examples.append(item)
            if len(examples)>=12: break
        qa.sort(key=lambda x:x[0],reverse=True); qa=[item for _,item in qa[:8]]
        return exact+qa+examples,{'general_qa_sent':len(qa),'workbooks':self.books,'sheets':self.coverage,'rows_searched':searched,'exact_or_id_candidates':len(exact),'related_candidates':len(related),'related_sent':len(examples),'search_terms':sorted(tokens|phrases),'note':'All stored worksheet cells searched; embedded images/comments not interpreted; selected related examples are heuristic.'}

class API:
    def __init__(self,key): self.key=key; self.fingerprint=sha(key.encode())[:24]
    def call(self,path,payload=None,raw=None,content_type='application/json'):
        data=raw if raw is not None else dump(payload).encode() if payload is not None else None
        req=urllib.request.Request('https://api.openai.com/v1/'+path,data=data,headers={'Authorization':'Bearer '+self.key,'Content-Type':content_type,'Accept':'application/json'})
        try:
            with urllib.request.urlopen(req,timeout=180) as r: return json.loads(r.read())
        except urllib.error.HTTPError as e:
            # Do not echo raw key or headers. HTTP status + sanitized message.
            try: detail=json.loads(e.read(20000)).get('error',{}).get('message','')
            except Exception: detail=''
            raise RuntimeError(f'OpenAI HTTP {e.code}: '+str(detail).replace(self.key,'[redacted]')[:600]) from None
    def upload(self,path):
        boundary='MatrixGO'+uuid.uuid4().hex
        b=(f'--{boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\nuser_data\r\n--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{path.name}"\r\nContent-Type: application/pdf\r\n\r\n').encode()+path.read_bytes()+f'\r\n--{boundary}--\r\n'.encode()
        r=self.call('files',raw=b,content_type='multipart/form-data; boundary='+boundary)
        if not str(r.get('id','')).startswith('file-') and not str(r.get('id','')).startswith('file_'): raise ValueError('Upload did not return file ID')
        return r['id']

def cost(usage,ttl):
    n=usage['input_tokens']; out=usage['output_tokens']; det=usage.get('input_tokens_details') or {}; cached=det.get('cached_tokens',0); writes=det.get('cache_write_tokens',0)
    detail=det.get('cache_write_tokens_details') or {}; w30=detail.get('ttl_30m_tokens',0); w12=detail.get('ttl_12h_tokens',0)
    if not detail: w30,w12=(writes,0) if ttl=='30m' else (0,writes)
    if any(type(x) is not int or x<0 for x in (n,out,cached,w30,w12)) or cached+w30+w12>n: raise ValueError('Invalid token usage breakdown')
    # Prices per million. >272K applies to entire request.
    mult=2 if n>272000 else 1; om=Decimal('1.5') if n>272000 else 1
    return (Decimal(n-cached-w30-w12)*Decimal('.10')+Decimal(cached)*Decimal('.01')+Decimal(w30)*Decimal('.125')+Decimal(w12)*Decimal('.25'))*mult/1000000+Decimal(out)*Decimal('.50')*om/1000000

def upper_bound(n,ttl,cache):
    # Conservative allowance for token-counter/serialization differences. Refuse large requests instead of truncating.
    n+=2048
    if n>272000: raise ValueError('Input above conservative 272K token ceiling; stopped without generation.')
    rate=Decimal('.25') if cache and ttl=='12h' else Decimal('.125') if cache else Decimal('.10')
    return Decimal(n)*rate/1000000+Decimal(MAX_OUTPUT)*Decimal('.50')/1000000

def full_context_bound(ttl,cache):
    # No token-count network request needed when the balance covers even an entire
    # context window at the most expensive applicable Standard rate. Deliberately
    # overestimates input and output simultaneously, plus 10% headroom.
    input_rate=Decimal('.50') if cache and ttl=='12h' else Decimal('.25') if cache else Decimal('.20')
    return (Decimal(CONTEXT_LIMIT)*input_rate+Decimal(MAX_OUTPUT)*Decimal('.75'))/1000000*Decimal('1.10')

def validate(a,record,token,repairs=None):
    if type(a) is not dict or set(a)!=set(FIELDS): raise ValueError('Wrong JSON keys')
    for k in FIELDS:
        if type(a[k]) is not (bool if k in ('valid','modify','norm','review') else str): raise ValueError('Wrong type: '+k)
    if a['id']!=record['id'] or a['token']!=token: raise ValueError('Token or Text ID mismatch')
    if a['modify'] and not a['norm']: raise ValueError('Translation revision without normalization')
    if not a['valid'] and (a['modify'] or a['norm'] or not a['review'] or not a['reason'].strip()): raise ValueError('Invalid record flags')
    for flag,field in [('modify','translation'),('norm','normalized')]:
        if (a[flag] and (not a[field].strip() or len(a[field])>5000)) or (not a[flag] and a[field]): raise ValueError('Invalid replacement '+field)
    # Recover only valid-record review metadata inconsistencies, never content,
    # identity, validity or revision flags. Preserve uncertainty rather than
    # silently erase the reason. No additional model request is needed.
    a=dict(a)
    if a['valid'] and not a['review'] and a['reason'].strip():
        a['review']=True
        if repairs is not None: repairs.append('Promoted review to true: model returned a nonempty reason with review=false')
    if a['valid'] and a['review'] and not a['reason'].strip():
        a['reason']='Model requested human review but supplied no explanation; inspect both fields and source.'
        if repairs is not None: repairs.append('Supplied missing review explanation; review remains mandatory')
    if a['valid'] and not a['review'] and not a['reason'].strip():
        a['reason']=''
    if a['review'] and not a['reason'].strip(): raise ValueError('Review requires reason')
    if not a['review'] and a['reason'].strip(): raise ValueError('Unflagged answer cannot contain an unresolved reason')
    return a

def digit_audit(record,a):
    """Conservative independent checks for clear >=7 spoken phone digits; no guessing for ambiguous sequences."""
    if not a['valid']: return []
    source=clean(record['original']).split(); seq=[]; sequences=[]
    for word in source+['!']:
        if word in DIGITS: seq.append(DIGITS[word])
        else:
            if len(seq)>=7: sequences.append(''.join(seq))
            seq=[]
    tr=a['translation'] if a['modify'] else record['translation']; norm=a['normalized'] if a['norm'] else record['normalized']
    tw=clean(tr).split(); found=[]; seq=[]
    for w in tw+['!']:
        if w in ARWORDS: seq.append(ARWORDS[w])
        else:
            if seq: found.append(''.join(seq))
            seq=[]
    problems=[]
    for entity,normalized in [('v p three thousand','VP3000'),('nine seven call','97Call')]:
        if re.search(r'(?<!\w)'+entity+r'(?!\w)',clean(record['original'])):
            if entity not in tr.casefold():problems.append('English number words missing: '+entity)
            if normalized not in norm:problems.append('English normalized entity missing: '+normalized)
    # Ordinal SIM is not a cardinal English entity label. Check effective fields, including no-op answers.
    for ordinal,arabic,digit in [('first','الأولى','1'),('second','الثانية','2')]:
        if re.search(r'\b'+ordinal+r'\s+sim\b',clean(record['original'])):
            if re.search(r'(?i)\bSIM\s*(?:رقم\s*)?['+digit+digit.translate(EAST)+r'](?![0-9٠-٩])',norm):
                problems.append('SIM ordinal incorrectly converted to a digit: '+ordinal)
            if arabic not in norm and not a['review']:
                problems.append('SIM ordinal missing or uncertain without review: '+ordinal)
    # A short isolated spoken number immediately following a calling verb or app+at is a dialing candidate.
    # Do not assume time, SIM numbers, or ambiguous night tokens are phone digits.
    original=clean(record['original'])
    for m in re.finditer(r'\b(?:call|dial|ring|at|number)\s+((?:(?:zero|one|two|three|four|five|six|seven|eight|nine)\s+)*(?:zero|one|two|three|four|five|six|seven|eight|nine))\b',original):
        words=m.group(1).split(); tail=original[m.end():].strip()
        if 3<=len(words)<7 and not re.match(r'(?:am|pm|o clock|hours?|minutes?|kilometers?|sim|card)\b',tail) and not re.search(r'\b(?:time|clock|sim card number)\s*$',original[:m.start()]):
            if re.search(r'\b(?:call|dial|ring|meetime|voicecall|phone)\b',original) and 'nine seven call' not in original:
                sequences.append(''.join(DIGITS[w] for w in words))
    for d in dict.fromkeys(sequences):
        if d not in found: problems.append('Spoken digit sequence not reproduced exactly in translation: '+d)
        if not re.search(r'(?<![0-9٠-٩])'+d.translate(EAST)+r'(?![0-9٠-٩])',norm): problems.append('Eastern digit string absent or incorrect: '+d)
    return problems

def consensus(record,a,b):
    """Blind judgments; ignore only demonstrably cosmetic terminal punctuation and outer whitespace."""
    def cosmetic(text):
        text=' '.join(unicodedata.normalize('NFC',text).split())
        # No folding of digit systems, names, question marks, internal punctuation, or diacritics.
        if text.endswith(".") and len(text)>1 and text[-2].isalpha(): text=text[:-1].rstrip()
        return text
    def effective(x):
        return (x['valid'], x['translation'] if x['modify'] else record['translation'], x['normalized'] if x['norm'] else record['normalized'])
    ea,eb=effective(a),effective(b)
    raw_differences=[k for k,x,y in zip(('validity','translation','normalization'),ea,eb) if x!=y]
    differences=[k for k,x,y in zip(('validity','translation','normalization'),ea,eb) if (cosmetic(x)!=cosmetic(y) if isinstance(x,str) and isinstance(y,str) else x!=y)]
    cosmetic_differences=[k for k in raw_differences if k not in differences]
    if (a['modify'],a['norm'])!=(b['modify'],b['norm']):
        # A no-op/terminal full-stop edit and an unchanged effective field can be equivalent.
        # Still flag any real revision disagreement; never suppress validity or digit issues.
        if differences: differences.append('revision flags')
        else: cosmetic_differences.append('revision flags')
    if not a['valid'] and not b['valid'] and a['reason']!=b['reason']:differences.append('invalidity reason')
    audit_a=digit_audit(record,a); audit_b=digit_audit(record,b)
    reasons=[]
    if differences:reasons.append('Independent passes disagree: '+', '.join(differences))
    if a['review']:reasons.append('Primary: '+a['reason'])
    if b['review']:reasons.append('Independent: '+b['reason'])
    if audit_a or audit_b:reasons.append('Independent numeric check: '+'; '.join(dict.fromkeys(audit_a+audit_b)))
    # A candidate passing deterministic checks is preferable to a proven-invalid one,
    # but the disagreement always requires review. Never auto-approve a fallback.
    chosen='independent' if audit_a and not audit_b and a['valid'] and b['valid'] else 'primary'
    final=dict(b if chosen=='independent' else a)
    if not reasons and a['valid'] and b['valid']:
        # For equivalent fields, prefer fewer changes; preserve all real corrections.
        if int(b['modify'])+int(b['norm']) < int(a['modify'])+int(a['norm']):
            final=dict(b);chosen='independent'
    if reasons:
        final['review']=True
        # Invalidity form requires the original reason; detailed disagreement remains in verification log.
        if final['valid']:final['reason']=' | '.join(reasons)
    return final,{'chosen_candidate':chosen,'agreement':not differences,'differences':differences,'cosmetic_differences':cosmetic_differences,'requires_human_review':bool(reasons),'reasons':reasons,'primary_digit_issues':audit_a,'independent_digit_issues':audit_b}

class Bridge:
    def __init__(self,api,refs,data=DATA):
        self.api=api; self.refs=refs; self.data=data; data.mkdir(exist_ok=True)
        self.db=sqlite3.connect(data/'audit.sqlite3',check_same_thread=False); self.db.row_factory=sqlite3.Row; self.lock=threading.RLock(); self.worker=None; self.cancelled=set()
        self.db.execute('CREATE TABLE IF NOT EXISTS jobs(token TEXT PRIMARY KEY, month TEXT, request TEXT, status TEXT, reserve TEXT, cost TEXT, result TEXT)')
        # Preserve partial pass logs and charges when a service is interrupted.
        for row in self.db.execute("SELECT token,result FROM jobs WHERE status IN ('queued','running')").fetchall():
            detail=json.loads(row['result'] or '{}'); detail['error']='Previous service interrupted. Check API usage before continuing.'
            self.db.execute("UPDATE jobs SET status='uncertain',result=? WHERE token=?",(dump(detail),row['token']))
        self.db.commit()
    def spending(self):
        with self.lock:
            rows=self.db.execute('SELECT status,reserve,cost FROM jobs WHERE month=?',(month(),)).fetchall()
            used=sum((Decimal(r['cost']) for r in rows),Decimal(0)); reserved=sum((Decimal(r['reserve']) for r in rows if r['status'] in ('queued','running','uncertain')),Decimal(0)); uncertain=any(r['status']=='uncertain' for r in rows)
            return {'spent':float(used),'reserved':float(reserved),'limit':float(CAP),'uncertain':uncertain,'month_utc':month()}
    def update(self,token,status,result=None,reserve=None,actual=None):
        with self.lock:
            self.db.execute('UPDATE jobs SET status=?,result=COALESCE(?,result),reserve=COALESCE(?,reserve),cost=COALESCE(?,cost) WHERE token=?',(status,dump(result) if result is not None else None,str(reserve) if reserve is not None else None,str(actual) if actual is not None else None,token)); self.db.commit()
    def get(self,token):
        with self.lock:
            r=self.db.execute('SELECT * FROM jobs WHERE token=?',(token,)).fetchone()
            if not r:return {'status':'missing'}
            return {'status':r['status'],**json.loads(r['result'] or '{}'),'spending':self.spending()}
    def submit(self,j):
        token=j.get('token'); record=j.get('record'); opts=j.get('options',{})
        if not isinstance(token,str) or not re.fullmatch(r'MatrixGO-[a-fA-F0-9-]{36}',token): raise ValueError('Invalid token')
        if not isinstance(record,dict) or any(not isinstance(record.get(k),str) or not record[k].strip() or len(record[k])>5000 for k in ('id','original','translation','normalized')) or not record['id'].isdigit(): raise ValueError('Invalid record')
        record={k:v for k,v in record.items() if k in ('id','platformId','original','translation','normalized')}; j={'token':token,'record':record,'options':opts,'feedback':str(j.get('feedback',''))[:3000],'choices':j.get('choices') or INVALID}
        if type(opts.get('exact_preflight',False)) is not bool: raise ValueError('Invalid budget setting')
        if type(opts.get('cache')) is not bool or opts.get('ttl') not in ('30m','12h') or opts.get('effort') not in ('none','low','medium','high','xhigh','max'): raise ValueError('Invalid API settings')
        with self.lock:
            old=self.db.execute('SELECT request FROM jobs WHERE token=?',(token,)).fetchone()
            if old:
                if json.loads(old['request'])!=j: raise ValueError('Token already belongs to different request')
                return self.get(token)
            if self.worker and self.worker.is_alive(): raise ValueError('Another API request is still in progress')
            if self.spending()['uncertain']: raise ValueError('Uncertain earlier charge. Review API usage before continuing; see README.')
            if Decimal(str(self.spending()['spent']))>=CAP: raise ValueError('$5 monthly local limit reached')
            self.db.execute('INSERT INTO jobs VALUES (?,?,?,?,?,?,?)',(token,month(),dump(j),'queued','0','0','{}')); self.db.commit()
            self.worker=threading.Thread(target=self.process,args=(j,),daemon=True); self.worker.start()
            return self.get(token)
    def file_ids(self):
        p=self.data/'file_ids.json'; saved=json.loads(p.read_text(encoding='utf-8')) if p.exists() else {}
        bykey=saved.setdefault(self.api.fingerprint,{})
        result=[]
        for f in self.refs.pdfs:
            k=f['sha256']; fid=bykey.get(k)
            if not fid:
                fid=self.api.upload(f['path']); bykey[k]=fid; atomic(p,saved)
            result.append({'type':'input_file','file_id':fid,'detail':'high'})
        return result
    def build_request(self,j,files,matches,audit,stage="primary",examples=None):
        opts=j['options'];         content=[{'type':'input_text','text':'User-supplied reference documents, all six in full: '+', '.join(x['name'] for x in self.refs.pdfs)}]+files
        # Explicit prefix boundary: exactly stable rules and six PDFs, no record-specific feedback.
        if opts['cache']: content[-1]={**content[-1],'prompt_cache_breakpoint':{'mode':'explicit','ttl':opts['ttl']}}
        variable={'token':j['token'],'text_id':j['record']['id'],'record':j['record'],'invalidity_options':j['choices'],'prior_validation_feedback':j['feedback'],'spreadsheet_search':audit,'matched_feedback_rows':matches,'teaching_examples':examples if examples is not None else self.refs.teaching.select(j['record'])[0],'stage':stage,'stage_instruction':('Independently solve this record from scratch. Do not assume any prior answer exists. Reconstruct the source meaning first, then actively look for omitted devices, recipients, ownership, modality, entities, digits and normalization errors in both displayed fields. Check all applicable reference rules. Do not revise merely to make a sentence sound different.' if stage=='independent' else 'Produce the primary QA judgment after checking all applicable rules; prefer the smallest meaning-preserving repair.')}
        return {'model':MODEL,'input':[{'role':'developer','content':[{'type':'input_text','text':self.refs.prompt}]},{'role':'user','content':content},{'role':'user','content':[{'type':'input_text','text':dump(variable)}]}], 'reasoning':{'effort': 'high' if stage=='independent' or opts['effort'] in ('none','low','medium') else opts['effort']},'text':{'format':SCHEMA},'prompt_cache_options':{'mode':'explicit','ttl':opts['ttl']},'max_output_tokens':MAX_OUTPUT,'store':False,'truncation':'disabled','service_tier':'default'}
    def process(self,j):
        token=j['token']; start=time.monotonic(); result={'record':j['record'],'options':j['options'],'time':stamp(),'architecture':'1.3.6 parallel independent dual pass with teaching','stages':[]}; billable=False; reservation=Decimal(0); total=Decimal(0)
        try:
            self.update(token,'running',{'message':'Checking references and searching workbooks'})
            self.refs.verify(); matches,audit=self.refs.search(j['record']); result['feedback']=matches; result['spreadsheet_search']=audit
            result['pdfs']=[{k:v for k,v in f.items() if k!='path'} for f in self.refs.pdfs]; files=self.file_ids(); result['pdf_file_ids']=[x['file_id'] for x in files]
            examples,teaching_audit=self.refs.teaching.select(j['record']); result['teaching']=teaching_audit; result['teaching_examples']=examples; result['prompt_sha256']=sha(self.refs.prompt.encode('utf-8')); payloads=[self.build_request(j,files,matches,audit,stage,examples) for stage in ('primary','independent')]
            # Count both independent requests concurrently; preserve separate conservative bounds.
            def preflight(payload):
                count=self.api.call('responses/input_tokens',{k:payload[k] for k in ('model','input','reasoning','text','truncation')})
                n=count['input_tokens']
                if type(n) is not int or n<=0: raise ValueError('Invalid input token count')
                return upper_bound(n,j['options']['ttl'],j['options']['cache'])
            t_count=time.monotonic()
            max_bound=full_context_bound(j['options']['ttl'],j['options']['cache'])
            with self.lock:
                available=CAP-Decimal(str(self.spending()['spent']))-Decimal(str(self.spending()['reserved']))
            if not j['options'].get('exact_preflight',False) and available>=2*max_bound:
                bounds=[max_bound,max_bound]
                result['budget_reservation_mode']='full context conservative; no token-count calls'
            else:
                with ThreadPoolExecutor(max_workers=2) as pool:
                    bounds=list(pool.map(preflight,payloads))
                result['budget_reservation_mode']='exact token count plus conservative allowance'
            result['preflight_elapsed_seconds']=round(time.monotonic()-t_count,3)
            reservation=sum(bounds,Decimal(0)); result['reserved_upper_estimate_usd']=float(reservation)
            with self.lock:
                if token in self.cancelled: raise ValueError('Cancelled before generation')
                if Decimal(str(self.spending()['spent']))+Decimal(str(self.spending()['reserved']))+reservation>CAP: raise ValueError('Insufficient remaining $5 local budget for BOTH verification passes')
                self.refs.verify()
                self.update(token,'running',{**result,'message':'Reserved budget for both parallel QA passes'},reserve=reservation)
            # Only the main job thread writes the ledger. Each pass has its own reservation.
            # Drain BOTH futures even if one fails, to retain all known charges.
            pending=set(); errors=[]; entries={}; t_gen=time.monotonic()
            def generate(idx):
                t0=time.monotonic()
                r=self.api.call('responses',payloads[idx])
                return r,round(time.monotonic()-t0,3)
            with ThreadPoolExecutor(max_workers=2) as pool:
                with self.lock:
                    if token in self.cancelled: raise ValueError('Cancelled before generation')
                    self.update(token,'running',{**result,'message':'Generating both independent QA answers in parallel'},reserve=reservation,actual=total)
                    billable=True
                    futures={}
                    for idx in range(2):
                        try:
                            f=pool.submit(generate,idx); futures[f]=idx; pending.add(idx)
                        except Exception as e:
                            errors.append('Could not dispatch '+str(idx)+': '+str(e))
                    reservation=sum((bounds[i] for i in pending),Decimal(0)); billable=bool(pending)
                for f in as_completed(futures):
                    idx=futures[f]; stage=('primary','independent')[idx]; payload=payloads[idx]
                    try:
                        r,elapsed=f.result()
                        actual=cost(r['usage'],j['options']['ttl']); total+=actual; pending.remove(idx)
                        if actual>bounds[idx]: errors.append(stage+': reported charge exceeded reserved estimate; reconcile pricing before continuing')
                        entry={'stage':stage,'effort':payload['reasoning']['effort'],'response_id':r.get('id'),'response_status':r.get('status'),'usage':r['usage'],'cost_usd':float(actual),'elapsed_seconds':elapsed}
                        entries[idx]=entry
                        if r.get('status')!='completed': raise ValueError(stage+' API response incomplete')
                        texts=[c['text'] for o in r.get('output',[]) if o.get('type')=='message' for c in o.get('content',[]) if c.get('type')=='output_text']
                        raw_text=''.join(texts)
                        entry['raw_answer_text']=raw_text
                        raw_answer=json.loads(raw_text); entry['raw_answer']=raw_answer
                        entry['validation_repairs']=[]
                        a=validate(raw_answer,j['record'],token,entry['validation_repairs']); entry['answer']=a; entry['digit_audit_issues']=digit_audit(j['record'],a)
                        if not j['options']['cache'] and any((r['usage'].get('input_tokens_details') or {}).get(k,0) for k in ('cached_tokens','cache_write_tokens')): raise ValueError('Unexpected cache usage during uncached test')
                    except Exception as e:
                        errors.append(stage+': '+str(e))
                    reservation=sum((bounds[i] for i in pending),Decimal(0)); billable=bool(pending)
                    result['stages']=[entries[i] for i in sorted(entries)]; result['cost_usd']=float(total)
                    self.update(token,'running',result,reserve=reservation,actual=total)
            result['generation_wall_seconds']=round(time.monotonic()-t_gen,3)
            if errors: raise ValueError(' | '.join(errors))
            if token in self.cancelled:
                self.update(token,'cancelled',result,reserve=0,actual=total); return
            a,b=[x['answer'] for x in result['stages']]; final,comparison=consensus(j['record'],a,b); result['verification']=comparison; result['answer']=final
            language_warnings=teaching_warnings(j['record'],final); result['language_warnings']=language_warnings
            if language_warnings and final['valid']:
                final['review']=True; final['reason']=' | '.join(filter(None,[final['reason'],'Local entity audit: '+'; '.join(language_warnings)])); comparison['requires_human_review']=True; comparison['reasons'].append('Local entity audit: '+'; '.join(language_warnings))
            issues=digit_audit(j['record'],final); result['digit_audit_issues']=issues
            if issues: raise ValueError('Independent digit check failed. '+'; '.join(issues))
            # Aggregate usage for existing extension diagnostics; keep raw per-pass details separately.
            us=[x['usage'] for x in result['stages']]; ds=[u.get('input_tokens_details') or {} for u in us]
            result['usage']={'input_tokens':sum(u['input_tokens'] for u in us),'output_tokens':sum(u['output_tokens'] for u in us),'total_tokens':sum(u['input_tokens']+u['output_tokens'] for u in us),'input_tokens_details':{k:sum(d.get(k,0) for d in ds) for k in ('cached_tokens','cache_write_tokens')},'output_tokens_details':{'reasoning_tokens':sum((u.get('output_tokens_details') or {}).get('reasoning_tokens',0) for u in us)}}
            result['reference_status']='Six full PDF file IDs supplied to EACH independent pass; workbook stored-cell search completed; agreement is not proof of correctness.'
            result['elapsed_seconds']=round(time.monotonic()-start,3)
            print('Record',j['record']['id'],'| estimated combined cost $'+format(total,'.6f'),'| agreement',comparison['agreement'],'| review',final['review'],flush=True)
            self.update(token,'cancelled' if token in self.cancelled else 'done',result,reserve=0,actual=total)
        except Exception as e:
            result['error']=str(e).replace(self.api.key,'[redacted]'); result['elapsed_seconds']=round(time.monotonic()-start,3)
            # Keep known charges and retain only the outstanding reservation if a billed call is uncertain.
            status='uncertain' if billable else 'error'; print('Record',j['record']['id'],'stopped:',result['error'],flush=True); self.update(token,status,result,reserve=reservation if billable else 0,actual=total)
        finally:
            with self.lock:
                self.cancelled.discard(token)
                log=self.get(token); log['token']=token
                with (self.data/'qa_log.jsonl').open('a',encoding='utf-8') as f:f.write(dump(log)+'\n')
    def export(self):
        with self.lock:
            return {'created_at':stamp(),'spending':self.spending(),'jobs':[{'token':r['token'],'month':r['month'],'status':r['status'],'request':json.loads(r['request']),'cost_usd':float(Decimal(r['cost'])),'reserved_usd':float(Decimal(r['reserve'])),'result':json.loads(r['result'] or '{}')} for r in self.db.execute('SELECT * FROM jobs ORDER BY rowid')]}

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def allowed(self):
        return self.headers.get('Host')=='127.0.0.1:8765' and (not self.headers.get('Origin') or self.headers['Origin'].startswith('chrome-extension://'))
    def respond(self,code,value):
        b=dump(value).encode(); self.send_response(code); self.send_header('Content-Type','application/json; charset=utf-8'); self.send_header('Cache-Control','no-store'); self.send_header('Content-Length',str(len(b)))
        if self.allowed() and self.headers.get('Origin'): self.send_header('Access-Control-Allow-Origin',self.headers['Origin']);self.send_header('Vary','Origin')
        self.end_headers();self.wfile.write(b)
    def auth(self): return self.allowed() and hmac.compare_digest(self.headers.get('Authorization',''),'Bearer '+self.server.pair_token)
    def do_OPTIONS(self):
        if not self.allowed(): return self.respond(403,{'error':'Origin denied'})
        self.send_response(204);self.send_header('Access-Control-Allow-Origin',self.headers.get('Origin','null'));self.send_header('Access-Control-Allow-Methods','GET,POST,OPTIONS');self.send_header('Access-Control-Allow-Headers','Authorization,Content-Type');self.end_headers()
    def handle_api(self):
        if not self.auth():return self.respond(401,{'error':'Local pairing code missing or expired. Copy it from the running bridge console.'})
        b=self.server.bridge
        try:
            if self.command=='GET' and self.path=='/status': r={'architecture':'1.3.6 parallel independent dual pass with teaching','model':MODEL,'pdfs':len(b.refs.pdfs),'workbooks':b.refs.books,'teaching_examples':len(b.refs.teaching.examples),'spending':b.spending()}
            elif self.command=='GET' and self.path=='/logs': r=b.export()
            elif self.command=='GET' and self.path.startswith('/jobs/'):r=b.get(self.path.split('/')[-1])
            elif self.command=='POST' and self.path=='/jobs':
                n=int(self.headers.get('Content-Length','0'))
                if not 0<n<=100000:raise ValueError('Invalid request size')
                r=b.submit(json.loads(self.rfile.read(n)))
            elif self.command=='POST' and self.path.startswith('/cancel/'):
                token=self.path.split('/')[-1]
                with b.lock:b.cancelled.add(token)
                r={'ok':True,'note':'Generation already sent may still be billed.'}
            else:return self.respond(404,{'error':'Unknown local endpoint'})
            return self.respond(200,r)
        except Exception as e:return self.respond(400,{'error':str(e)[:1000].replace(b.api.key,'[redacted]')})
    do_GET=handle_api; do_POST=handle_api

def main():
    p=argparse.ArgumentParser();p.add_argument('--check',action='store_true',help='Validate local reference files without API calls'); p.add_argument('--resolve-uncertain',nargs=2,metavar=('TOKEN','ACTUAL_USD'),help='Manually reconcile an uncertain job after checking API billing; stop bridge first.'); args=p.parse_args();
    if args.resolve_uncertain:
        token,amount=args.resolve_uncertain; value=Decimal(amount)
        if not value.is_finite() or value<0:raise SystemExit('Invalid charge')
        if input('Confirm bridge stopped and TOTAL actual charge for this entire job (both passes) verified in API dashboard; type YES: ')!='YES':return
        with sqlite3.connect(DATA/'audit.sqlite3') as db:
            r=db.execute("UPDATE jobs SET status='reconciled',cost=?,reserve='0' WHERE token=? AND status='uncertain'",(str(value),token))
            if r.rowcount!=1:raise SystemExit('No matching uncertain job')
        print('Reconciled; restart bridge.');return
    refs=References();print(f'Loaded {len(refs.pdfs)} PDFs, {len(refs.books)} workbooks, {len(refs.coverage)} worksheets, {len(refs.rows)} stored rows.')
    print(f'Loaded {len(refs.teaching.examples)} curated teaching examples (same source and ID excluded from retrieval).')
    if args.check:return
    print('Only continue if authorized to send these guidelines and task text to OpenAI. Logs remain local and contain client data.')
    if input('Type YES to authorize external API processing: ').strip()!='YES':return
    key=os.environ.get('OPENAI_API_KEY') or getpass.getpass('Paste OpenAI API key (hidden): ')
    if not key.startswith('sk-'):raise SystemExit('API key not recognized.')
    srv=ThreadingHTTPServer(('127.0.0.1',8765),Handler);srv.daemon_threads=True;srv.bridge=Bridge(API(key),refs);srv.pair_token=secrets.token_urlsafe(32)
    print('\nLOCAL PAIRING CODE (not your OpenAI key):\n'+srv.pair_token+'\nPaste into extension. Leave this window open.\nMonthly local estimated cutoff: $5.00. No automatic retry of uncertain API calls.\n')
    try:srv.serve_forever()
    except KeyboardInterrupt:pass
    finally:srv.server_close()
if __name__=='__main__':main()

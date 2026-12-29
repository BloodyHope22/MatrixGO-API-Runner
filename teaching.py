"""Curated retrieval and conservative QA warnings. Standard library, no extra API calls."""
import json, re, unicodedata, hashlib
from pathlib import Path
ROOT=Path(__file__).resolve().parent

def canon(s):
    return ' '.join(re.sub(r'[^\w]+',' ',unicodedata.normalize('NFKC',str(s)).casefold()).split())

class Teaching:
    def __init__(self,path=ROOT/'teaching_examples.json'):
        self.path=path
        if not path.exists():
            self.digest=None;self.examples=[]
            return
        raw=path.read_bytes();self.digest=hashlib.sha256(raw).hexdigest();self.examples=json.loads(raw)
        if not self.examples or len({x['example_id'] for x in self.examples})!=len(self.examples):raise ValueError('Teaching examples missing or duplicated')
        for x in self.examples:
            if not all(k in x for k in ('record','decision','lesson','tags','kind')):raise ValueError('Malformed teaching example')
    def verify(self):
        if self.digest is None:
            if self.path.exists():raise ValueError('Teaching examples appeared; restart bridge')
            return
        if hashlib.sha256(self.path.read_bytes()).hexdigest()!=self.digest:raise ValueError('Teaching examples changed: restart bridge')
    def select(self,record,limit=4):
        s=canon(record['original']);words=set(s.split());tags=set()
        rules={'phone':r'\b(?:zero|one|two|three|four|five|six|seven|eight|nine|number|dial)\b','digit':r'\b(?:zero|one|two|three|four|five|six|seven|eight|nine)\b','sim':r'\bsim\b','ordinal':r'\b(?:first|second|third|fourth|last)\b','second-time':r'\bsecond time\b','possessive':r'\bmy\b','device':r'\b(?:cellphone|cell phone|mobile|tv|notepad|mediapad|computadora|soundbox)\b','ownership':r'\b(?:my|his|her|their|s)\b','voice':r'\b(?:voice|voicecall|audio)\b','question':r'^(?:can|could|would|do|does|don t|will|is)\b','statement':r'^(?:i want|i need|we want|we are)\b','command':r'^(?:start|make|call|dial|ring|fire up|open|please)\b','speech-act':r'^(?:let s|would|can|do|we|i want)\b','face-to-face':r'\bface to face\b','notepad':r'\bnotepad\b','ambiguity':r'\b(?:notepad|face to face|airtime|night|on line)\b','app':r'\b(?:meetime|whatsapp|imessage|welink|gtalk|imvu|sns|bbm|facetime|viber)\b','cardinal':r'\bsim (?:one|two)\b','entity':r'\b(?:sim|v p three thousand|nine seven call)\b'}
        for k,p in rules.items():
            if re.search(p,s):tags.add(k)
        def score(x):
            et=set(x['tags']);shared=tags&et
            special=shared&{'notepad','face-to-face','ordinal','sim','second-time','possessive','digit','device'}
            return 4*len(special)+2*len(shared)+len(words&set(canon(x['record']['original']).split()))/max(1,len(words|set(canon(x['record']['original']).split())))
        eligible=[];excluded=[]
        for x in self.examples:
            r=x['record'];same_id=str(r.get('id',''))==str(record.get('id','')) and bool(r.get('id')); same_platform=bool(r.get('platformId') and record.get('platformId') and str(r['platformId'])==str(record['platformId']))
            if same_id or same_platform or canon(r['original'])==s:
                excluded.append(x['example_id']);continue
            eligible.append(x)
        chosen=sorted(eligible,key=score,reverse=True)[:limit]
        # Strip record identifiers: examples are never a current-record response or exact-match ruling.
        supplied=[{**x,'record':{k:x['record'][k] for k in ('original','translation','normalized')}} for x in chosen]
        return supplied,{'sha256':self.digest,'selected_ids':[x['example_id'] for x in chosen],'excluded_exact_examples':excluded,'tags':sorted(tags),'example_bank_size':len(self.examples),'note':'User-supplied examples are illustrative, not authoritative labels; same-source/ID excluded.'}

# Limited warnings rather than automatic edits; ambiguous generic nouns deliberately omitted.
APP_FORMS={'meetime':{'Meetime','MeeTime'},'whatsapp':{'WhatsApp'},'imessage':{'iMessage'},'welink':{'WeLink'},'imvu':{'IMVU'},'sns':{'SNS'},'bbm':{'BBM'},'facetime':{'FaceTime'},'vodafone':{'Vodafone'},'snapchat':{'Snapchat'},'viber':{'Viber'},'gtalk':{'GTalk','Google Talk','Gtalk'}}
def warnings(record,a):
    if not a['valid']:return []
    src=canon(record['original']);out=[]
    for field,flag in [('translation','modify'),('normalized','norm')]:
        text=a[field] if a[flag] else record[field]
        for app,forms in APP_FORMS.items():
            if not re.search(r'\b'+app+r'\b',src):continue
            # Only flag an actual case-only variant or complete omission of unambiguous named app. Do not alter output.
            matches=re.findall(r'(?<![A-Za-z])'+re.escape(app)+r'(?![A-Za-z])',text,re.I)
            if matches and any(m not in forms for m in matches):out.append(field+': check '+app+' capitalization')
            elif not matches and not any(re.search(r'(?<![A-Za-z])'+re.escape(f)+r'(?![A-Za-z])',text) for f in forms):out.append(field+': source app '+app+' may be missing')
        if re.search(r'\bnotepad\b',src) and not re.search(r'\bnotepad\b',text,re.I) and re.search(r'لوحي|MediaPad',text,re.I):out.append(field+': Notepad replaced by tablet/MediaPad; check specific feedback')
    return out

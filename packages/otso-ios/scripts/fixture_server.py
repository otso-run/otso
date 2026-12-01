#!/usr/bin/env python3
"""Local-only Micropub fixture. No real accounts, tokens or posts."""
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
import email.parser, email.policy, json, time
from datetime import datetime, timedelta, timezone
from pathlib import Path
LOG=Path('/private/tmp/otso-fixture-requests.jsonl')
POSTS=[
    {'type':['h-entry'],'properties':{'url':['http://localhost:8765/posts/heron'],'photo':[{'value':'http://localhost:8765/photo.jpg','alt':'A heron on the river'}],'published':['2026-11-15T09:00:00Z']}},
    {'type':['h-entry'],'properties':{'url':['http://localhost:8765/posts/coffee'],'content':['Trying the new café on Atlantic'],'category':['food'],'published':['2026-11-14T09:00:00Z']}},
    {'type':['h-entry'],'properties':{'url':['http://localhost:8765/posts/notes'],'name':['Notes on Micropub'],'content':[{'html':'<p>Listing posts is part of the spec.</p>'}],'published':['2026-11-13T09:00:00Z']}},
    {'type':['h-entry'],'properties':{'url':['http://localhost:8765/posts/like'],'like-of':['https://example.com/article'],'published':['2026-11-12T09:00:00Z']}},
    {'type':['h-event'],'properties':{'url':['http://localhost:8765/posts/party'],'name':['Party'],'start':['2026-12-01T19:00:00-05:00'],'published':['2026-11-11T09:00:00Z']}},
]
# A made-up archive for the Otso API (/api/v1), for the archive screens. Sample data only.
ENTRIES=[
    {'id':1,'source':'notes','type':'note','title':'Sourdough starter, day 4','snippet':'Fed the <mark>starter</mark> at 9 and it doubled by noon','date':'2021-11-29T15:00:00.000Z','url':None},
    {'id':2,'source':'safari','type':'visit','title':'Bread hydration calculator','snippet':'baker’s percentages for a 75% <mark>dough</mark>','date':'2019-11-29T20:12:00.000Z','url':'https://example.com/hydration'},
    {'id':3,'source':'photos','type':'photo','title':'Prospect Park, first snow','snippet':'','date':'2019-11-29T17:40:00.000Z','url':None},
]
DAY_ENTRIES=[
    {'source':'notes','type':'note','title':'Starter feeding schedule','snippet':'Bump hydration to 78% and feed at 9pm','url':None},
    {'source':'music','type':'play','title':'Quiet Rivers','snippet':'The Northern Tides','url':None},
    {'source':'safari','type':'visit','title':'Analog Notebooks','snippet':'','url':'https://example.org/notebooks'},
    {'source':'music','type':'play','title':'Slow Light','snippet':'The Northern Tides','url':None},
]
SOURCES=[
    {'name':'notes','label':'Notes','category':'Notes','total':4210,'undated':0,'firstDate':'2012-02-01','lastDate':'2026-11-28','archived':False,'lastSync':{'at':'2026-11-29T03:00:00Z','ok':True,'device':'studio-mac'}},
    {'name':'safari','label':'Safari','category':'Browsing','total':48211,'undated':12,'firstDate':'2014-12-03','lastDate':'2026-11-28','archived':False,'lastSync':{'at':'2026-11-29T03:00:00Z','ok':False,'error':'Full Disk Access is off','device':'studio-mac'}},
    {'name':'old-blog','label':'Old blog','category':'Reading','total':312,'undated':0,'firstDate':'2008-05-01','lastDate':'2013-07-09','archived':True},
]
# The sync started from the app, and the Mac's schedule. Made up, like the rest.
SYNC={}
SCHEDULE={'supported':True,'installed':True,'everyMinutes':60,'sources':[],'index':None}
def now(): return datetime.now(timezone.utc).isoformat().replace('+00:00','Z')
def public(run): return {k:v for k,v in run.items() if k!='until'}|{'sources':[]}
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def reply(self,data,status=200,headers=None):
        body=json.dumps(data).encode(); self.send_response(status)
        self.send_header('Content-Type','application/json')
        for key,value in (headers or {}).items(): self.send_header(key,value)
        self.end_headers(); self.wfile.write(body)
    def otso(self,method):
        path=urlparse(self.path).path; query=parse_qs(urlparse(self.path).query)
        if path=='/.well-known/otso': self.reply({'otso':{'api':'http://localhost:8765/api/v1','versions':[1]}}); return
        if self.headers.get('Authorization')!='Bearer otso_fixture': self.reply({'error':{'code':'unauthorized','message':'Unknown token'}},401); return
        if path=='/api/v1': self.reply({'version':1,'server':'otso-search','features':['search','documents','timeline','on-this-day','day','sources','archive','capture','capture-media','sync','schedule'],'token':{'id':'fixture1','name':'Phone','scopes':['read','archive','capture','sync']}})
        elif path=='/api/v1/sync' and method=='POST':
            SYNC.update({'running':True,'startedAt':now(),'finishedAt':None,'ok':None,'output':[],'until':time.time()+3})
            self.reply({'sync':public(SYNC)},202)
        elif path=='/api/v1/sync':
            if SYNC.get('running') and time.time()>SYNC['until']: SYNC.update({'running':False,'finishedAt':now(),'ok':True,'output':['✓ notes: 3 new','✓ safari: 41 new']})
            self.reply({'sync':public(SYNC) if SYNC else None})
        elif path=='/api/v1/schedule' and method=='PUT':
            every=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))) or b'{}').get('everyMinutes')
            SCHEDULE.update({'installed':every is not None,'everyMinutes':every})
            self.reply({'schedule':SCHEDULE})
        elif path=='/api/v1/schedule': self.reply({'schedule':SCHEDULE})
        elif path=='/api/v1/search':
            q=query.get('q',[''])[0].lower(); hits=[e for e in ENTRIES if q in (e['title']+e['snippet']).lower()]
            facets=[{'source':s,'count':sum(1 for e in hits if e['source']==s)} for s in sorted({e['source'] for e in hits})]
            sources=[s for s in query.get('sources',[''])[0].split(',') if s]
            if sources: hits=[e for e in hits if e['source'] in sources]
            if 'from' in query: hits=[e for e in hits if e['date'][:7]>=query['from'][0]]
            if 'to' in query: hits=[e for e in hits if e['date'][:7]<=query['to'][0]]
            if query.get('sort',[''])[0] in ('newest','oldest'): hits=sorted(hits,key=lambda e:e['date'],reverse=query['sort'][0]=='newest')
            self.reply({'query':query.get('q',[''])[0],'results':hits,'facets':facets,'total':len(hits),'nextOffset':None})
        elif path=='/api/v1/timeline':
            q=query.get('q',[''])[0].lower(); hits=[e for e in ENTRIES if q in (e['title']+e['snippet']).lower()]
            months=sorted({(e['date'][:7],e['source']) for e in hits})
            buckets=[{'month':m,'source':s,'count':sum(1 for e in hits if e['date'][:7]==m and e['source']==s)} for m,s in months]
            self.reply({'months':buckets,'first':months[0][0] if months else None,'last':months[-1][0] if months else None,'totals':[]})
        elif path.startswith('/api/v1/documents/'):
            e=next((e for e in ENTRIES if str(e['id'])==path.rsplit('/',1)[1]),None)
            self.reply({**e,'content':e['title']+'\n\nSample entry from the fixture server.','metadata':{'tags':['baking']}} if e else {'error':{'code':'not_found','message':'No entry'}},200 if e else 404)
        elif path=='/api/v1/on-this-day':
            years=sorted({int(e['date'][:4]) for e in ENTRIES})
            self.reply({'date':query.get('date',[''])[0],'tzOffset':0,'years':[{'year':y,'count':sum(1 for e in ENTRIES if e['date'].startswith(str(y))),'entries':[e for e in ENTRIES if e['date'].startswith(str(y))]} for y in years]})
        elif path=='/api/v1/day':
            # Today and yesterday get made-up records at fixed times, so the Vault home has something to show.
            date=query.get('date',[''])[0]; tz=int(query.get('tzOffset',['0'])[0])
            today=(datetime.now(timezone.utc)+timedelta(minutes=tz)).date()
            entries=[e for e in ENTRIES if e['date'][:10]==date]
            if date in (today.isoformat(),(today-timedelta(days=1)).isoformat()):
                entries=[{**e,'id':100+i if date==today.isoformat() else 200+i,'date':f'{date}T{h:02d}:00:00.000Z'} for i,(e,h) in enumerate(zip(DAY_ENTRIES,(13,15,17,19)))]
            total=len(entries)
            limit=int(query.get('limit',['200'])[0]); around=query.get('around',[None])[0]
            if around:
                at=datetime.fromtimestamp(int(around),timezone.utc)
                when=lambda e: abs((datetime.fromisoformat(e['date'].replace('Z','+00:00'))-at).total_seconds())
                keep={id(e) for e in sorted(entries,key=when)[:limit]}; entries=[e for e in entries if id(e) in keep]
            else:
                offset=int(query.get('offset',['0'])[0])
                entries=entries[-limit:] if query.get('latest',['0'])[0]=='1' else entries[offset:offset+limit]
            self.reply({'date':date,'total':total,'sources':[{'source':s,'count':sum(1 for e in entries if e['source']==s)} for s in sorted({e['source'] for e in entries})],'entries':entries,'tzOffset':tz})
        elif path=='/api/v1/sources': self.reply({'sources':SOURCES})
        elif path.startswith('/api/v1/sources/') and path.endswith('/archived') and method=='PUT':
            name=path.split('/')[4]; value=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))) or b'{}').get('archived',False)
            for s in SOURCES:
                if s['name']==name: s['archived']=value
            self.reply({'name':name,'archived':value})
        elif path=='/api/v1/capture' and method=='POST' and self.headers.get('Content-Type','').startswith('multipart/form-data'):
            raw=self.rfile.read(int(self.headers.get('Content-Length',0)))
            form=email.parser.BytesParser(policy=email.policy.HTTP).parsebytes(b'Content-Type: '+self.headers['Content-Type'].encode()+b'\r\n\r\n'+raw)
            fields={}; media=None
            for part in form.iter_parts():
                name=part.get_param('name',header='content-disposition')
                if part.get_filename(): media={'kind':'audio' if part.get_content_type().startswith('audio/') else 'photo','contentType':part.get_content_type(),'size':len(part.get_payload(decode=True) or b'')}
                else: fields[name]=part.get_content().strip()
            with LOG.open('a') as log: log.write(json.dumps({'path':path,'body':fields,'media':media})+'\n')
            cid=fields.get('id','fixture')
            self.reply({'capture':{'id':cid,'source':'capture','type':('photo' if media['kind']=='photo' else 'voice-note') if media else 'note','title':fields.get('title'),'text':fields.get('text'),'url':fields.get('url'),'date':fields.get('date'),'media':{**media,'url':f'/api/v1/capture/{cid}/media'} if media else None}},201)
        elif path=='/api/v1/capture' and method=='POST':
            body=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))) or b'{}')
            with LOG.open('a') as log: log.write(json.dumps({'path':path,'body':body})+'\n')
            if not body.get('text') and not body.get('url'): self.reply({'error':{'code':'bad_request','message':'A capture needs text or a url.'}},400); return
            self.reply({'capture':{'id':body.get('id','fixture'),'source':'capture','type':'bookmark' if body.get('url') else 'note','title':body.get('title'),'text':body.get('text'),'url':body.get('url'),'date':body.get('date')}},201)
        else: self.reply({'error':{'code':'not_found','message':'No such route'}},404)
    def do_PUT(self): self.otso('PUT')
    def do_GET(self):
        if urlparse(self.path).path.startswith(('/api/v1','/.well-known/otso')): self.otso('GET'); return
        query=parse_qs(urlparse(self.path).query)
        if urlparse(self.path).path=='/photo.jpg':
            body=(Path(__file__).resolve().parents[1]/'Otso/Assets.xcassets/AppIcon.appiconset/AppIcon.png').read_bytes()
            self.send_response(200); self.send_header('Content-Type','image/png'); self.end_headers(); self.wfile.write(body); return
        if query.get('q')==['config']:
            # FIXTURE_SOCIAL=1 adds made-up Bluesky and Mastodon targets with thread support, to show the social text editor.
            social=os.environ.get('FIXTURE_SOCIAL')=='1'
            targets=[{'uid':'social','name':'Social test'}]+([{'uid':'http://localhost:8765/syndication/bluesky','name':'Bluesky'},{'uid':'http://localhost:8765/syndication/mastodon','name':'Mastodon'}] if social else [])
            thread={'syndication-thread':{'property':'syndication-thread','photo-property':'syndication-photo-post','max-posts':20,'max-photos-per-post':4,'limits':{'bluesky':{'characters':300,'link-length':'actual'},'mastodon':{'characters':500,'link-length':23}},'target-properties':{t['uid']:'syndication-thread-'+t['name'].lower() for t in targets[1:]},'link-placeholder':'{link}'}} if social else {}
            self.reply({**thread,'media-endpoint':'http://localhost:8765/media','syndicate-to':targets,'channels':['notes','events'],'visibility':['public','unlisted','private'],'post-types':[{'type':kind,'name':kind.title()} for kind in ['note','photo','reply','article','bookmark','like','repost','event','review','itinerary','code','weight','exercise']]})
        elif query.get('q')==['source'] and 'url' not in query:
            page=0 if 'after' not in query else int(query['after'][0])
            items=POSTS[page*2:page*2+2]
            self.reply({'items':items,**({'paging':{'after':str(page+1)}} if page*2+2<len(POSTS) else {})})
        elif query.get('q')==['source']:
            match=[p for p in POSTS if p['properties']['url'][0]==query['url'][0]]
            self.reply(match[0] if match else {'type':['h-entry'],'properties':{'like-of':['https://example.com/article']}})
        else: self.reply({'ok':True})
    def do_POST(self):
        if urlparse(self.path).path.startswith('/api/v1'): self.otso('POST'); return
        if self.headers.get('Authorization')!='Bearer fixture-token': self.reply({'error':'unauthorized'},401); return
        body=self.rfile.read(int(self.headers.get('Content-Length',0)))
        with LOG.open('a') as log: log.write(json.dumps({'path':self.path,'type':self.headers.get('Content-Type'),'body':body.decode(errors='replace')})+'\n')
        if self.path=='/media': self.reply({},201,{'Location':'http://localhost:8765/photo.jpg'})
        else: self.reply({},201,{'Location':'http://localhost:8765/posts/test'})
if __name__=='__main__':
    print('Otso fixture listening on http://localhost:8765',flush=True)
    ThreadingHTTPServer(('127.0.0.1',8765),Handler).serve_forever()

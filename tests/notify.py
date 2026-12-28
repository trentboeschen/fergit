"""Notifications, from signing up to the tap: with a stand-in for the push service, and the browser's own crypto to read what it got."""
from playwright.sync_api import sync_playwright
import atexit,base64,datetime,glob,http.server,json,os,shutil,sqlite3,subprocess,sys,tempfile,threading,time
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
T=tempfile.mkdtemp(); S=T+'/app'; bad=[]
shutil.copytree(ROOT,S,ignore=shutil.ignore_patterns('.git','tests','config.php','*.sqlite','.lock','.cron'))
open(S+'/config.php','w').write("<?php const SETUP_CODE = 'correct-horse-battery'; const ALLOW_PRIVATE_LINKS = true;")
srv=subprocess.Popen(['php','-S','127.0.0.1:8097'],cwd=S,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
atexit.register(lambda:(srv.kill(),shutil.rmtree(T)))
U='http://127.0.0.1:8097/'; got=[]; answer=[201]
class Service(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body=self.rfile.read(int(self.headers['Content-Length'])); got.append((dict(self.headers),body)); self.send_response(answer[0]); self.send_header('Content-Length','0'); self.end_headers()
    def log_message(self,*a): pass
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1',8096),Service).serve_forever,daemon=True).start()
def ck(n,c):
    print('PASS' if c else 'FAIL',n)
    if not c: bad.append(n)
# Signing up with a real push service isn't possible here, so the page makes the keys a browser would.
FAKE="""(()=>{const b=a=>btoa(String.fromCharCode(...new Uint8Array(a))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');let sub=null;
PushManager.prototype.getSubscription=async()=>sub;
PushManager.prototype.subscribe=async o=>{window.keys=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);window.auth=crypto.getRandomValues(new Uint8Array(16));
 const p256dh=b(await crypto.subtle.exportKey('raw',keys.publicKey)),k=o.applicationServerKey.replace(/-/g,'+').replace(/_/g,'/');
 return sub={options:{applicationServerKey:Uint8Array.from(atob(k),c=>c.charCodeAt(0)).buffer},unsubscribe:async()=>{sub=null;return true},toJSON:()=>({endpoint:'http://127.0.0.1:8096/to/me',keys:{p256dh,auth:b(auth)}})}}})()"""
OPEN="""async([body,authz,aud])=>{const un=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0)),te=new TextEncoder,d=un(body);
 const salt=d.slice(0,16),n=d[20],as=d.slice(21,21+n),sealed=d.slice(21+n),ua=new Uint8Array(await crypto.subtle.exportKey('raw',keys.publicKey));
 const secret=await crypto.subtle.deriveBits({name:'ECDH',public:await crypto.subtle.importKey('raw',as,{name:'ECDH',namedCurve:'P-256'},false,[])},keys.privateKey,256);
 const hkdf=async(k,salt,info,len)=>new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},await crypto.subtle.importKey('raw',k,'HKDF',false,['deriveBits']),len*8));
 const ikm=await hkdf(secret,auth,new Uint8Array([...te.encode('WebPush: info\\0'),...ua,...as]),32);
 const key=await crypto.subtle.importKey('raw',await hkdf(ikm,salt,te.encode('Content-Encoding: aes128gcm\\0'),16),'AES-GCM',false,['decrypt']);
 const text=new TextDecoder().decode(new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:await hkdf(ikm,salt,te.encode('Content-Encoding: nonce\\0'),12)},key,sealed)));
 const [,t,k]=authz.match(/^vapid t=([^,]+), k=(.+)$/),[h,c,s]=t.split('.'),claims=JSON.parse(new TextDecoder().decode(un(c)));
 const signed=await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},await crypto.subtle.importKey('raw',un(k),{name:'ECDSA',namedCurve:'P-256'},false,['verify']),un(s),te.encode(h+'.'+c));
 return {end:text.charCodeAt(text.length-1),note:JSON.parse(text.slice(0,-1)).notification,signed,ok:claims.aud===aud&&claims.exp>Date.now()/1000+3600&&claims.exp<Date.now()/1000+86400&&/^http/.test(claims.sub)}}"""
def cron():
    del got[:]; r=subprocess.run(['php',S+'/api/cron.php'],cwd=T,capture_output=True,text=True); return r
def sql(q,*a):
    c=sqlite3.connect(glob.glob(S+'/data/db-*.sqlite')[0],timeout=10); r=c.execute(q,a).fetchall(); c.commit(); c.close(); return r
with sync_playwright() as p:
    b=p.chromium.launch(channel='chromium'); errs=[]   # the lighter headless one never allows notifications
    c=b.new_context(viewport={'width':390,'height':844},device_scale_factor=2,has_touch=True,reduced_motion='reduce',locale='en-US'); g=c.new_page(); g.set_default_timeout(8000); g.on('pageerror',lambda e:errs.append(str(e)))
    g.add_init_script(FAKE); c.grant_permissions(['notifications']); g.goto(U); g.wait_for_selector('.rows')
    shot=lambda n:os.environ.get('SHOTS') and g.screenshot(path=os.environ['SHOTS']+'/'+n+'.png')
    def read(): return [g.evaluate(OPEN,[base64.urlsafe_b64encode(d).decode(),h['Authorization'],'http://127.0.0.1:8096']) for h,d in got]
    def due(day=None): sql('UPDATE pushes SET day=?',day or g.evaluate('dayPlus(-1)')); r=cron(); return r,read()
    def step(ms=60): g.wait_for_timeout(ms)
    def till(js):
        for _ in range(80):
            if g.evaluate(js): return
            step(100)
        raise SystemExit('Waited too long for '+js)
    def synced(): g.evaluate('sync()'); till("![...recs.values()].some(r=>r.dirty)")
    def put(js): g.evaluate('commit(['+js+']);0'); synced()
    ck('cron waits for a first device',cron().returncode==1)
    g.goto(U+'#/settings'); step(); ck('only for paired devices',g.locator('h2:has-text("Notifications")').count()==0)
    g.fill('main form input >> nth=0','correct-horse-battery'); g.click('text="Pair device"'); g.wait_for_selector('text="Heading out"')
    # signing up
    g.goto(U+'#/settings'); shot('off'); g.click('text="Turn on"'); g.wait_for_selector('input[type=time]')
    ck('on, at nine',g.input_value('input[type=time]')=='09:00' and sql('SELECT at FROM pushes')==[('09:00',)])
    line=g.input_value('[aria-label="Line for cron"]'); ck('says cron is missing, with the line to add',line.startswith('*/5 * * * * php /') and line.endswith('/app/api/cron.php')); g.locator('h2:has-text("Notifications")').scroll_into_view_if_needed(); shot('cron')
    ck('not from the web',g.request.get(U+'api/cron.php').status==404)
    g.click('text="Send a test"'); g.wait_for_selector('#toast:has-text("Sent")'); t=read()[0]
    ck('test arrives, readable only with the device\'s key',t['note']['title']=='Fergit can reach you' and t['end']==2 and got[0][0]['Content-Encoding']=='aes128gcm' and int(got[0][0]['TTL'])>0); ck('signed',t['signed'] and t['ok'])
    first=got[0][0]['Authorization']; answer[0]=403; g.click('text="Send a test"'); g.wait_for_selector('#toast:has-text("403")'); ck('a refusal is told',True); ck('token is used again',got[-1][0]['Authorization']==first); answer[0]=201
    g.fill('input[type=time]','00:00'); till("meta.push==='00:00'"); ck('time changes',sql('SELECT at FROM pushes')==[('00:00',)]); ck('zone is known',sql('SELECT zone FROM pushes')[0][0]==g.evaluate('zone()'))
    ck('nothing on the day it is turned on, for what is past',sql('SELECT day FROM pushes')[0][0]==g.evaluate('dayPlus(0)') or datetime.datetime.now().hour<9)
    # what is due
    r,n=due(); ck('nothing due, nothing said',not n and r.stdout==r.stderr=='' and r.returncode==0)
    g.goto(U+'#/'); g.goto(U+'#/settings'); g.wait_for_selector('text="Send a test"'); step(300); ck('cron is seen',g.locator('[aria-label="Line for cron"]').count()==0); g.locator('h2:has-text("Notifications")').scroll_into_view_if_needed(); shot('on')
    g.goto(U+'#/')
    put("{...newItem(null,'Call https://www.example.com/a/b?c=1 back',{until:dayPlus(0)}),id:'n1'},{...newItem(null,'Tomorrow',{until:dayPlus(1)}),id:'n2'},{...newItem(null,'Stays',{until:''}),id:'n3'},{...newItem(null,'Quiet one',{until:dayPlus(0),quiet:true}),id:'n4'},{...newItem(null,'Done one',{until:dayPlus(0),done:1}),id:'n5'},{...newItem(null,'Put away',{until:dayPlus(0),archived:1}),id:'n6'}")
    r,n=due(); ck('a note, on its last day '+str(n),[(x['note']['title'],x['note']['body'],x['note']['navigate']) for x in n]==[('Call example.com/a/b back','Inbox \u00b7 today',U+'#/at/n1')])
    cron(); ck('only once a day',not got)
    ck('not before its time',(sql("UPDATE pushes SET at='23:59',day=?",g.evaluate('dayPlus(-1)')),cron(),not got)[2] or datetime.datetime.now().strftime('%H:%M')=='23:59'); sql("UPDATE pushes SET at='00:00'")
    put("{...recs.get('n1'),quiet:true},{...newList('stash','Sam\u2019s birthday',{date:'1999'+dayPlus(0).slice(4),yearly:true}),id:'l1'},{...newList('stash','Trip',{date:'1999'+dayPlus(0).slice(4),yearly:false}),id:'l2'},{...newItem('l1','Chess set',{until:''}),id:'i1'},{...newItem('l1','Old idea',{done:1}),id:'i2'}")
    r,n=due(); ck('a yearly date',[(x['note']['title'],x['note']['body'],x['note']['navigate']) for x in n]==[('Sam\u2019s birthday','Today, 1 idea saved',U+'#/l/l1')])
    sv="kind:'service',list:'c1',miles:0,extras:[],note:'',"
    put("{...recs.get('l1'),quiet:true},{...newList('car','Subaru'),id:'c1'},{id:'s1',"+sv+"what:'oil',day:'2026-01-01',next:dayPlus(-1),created:1},{id:'s2',"+sv+"what:'tires',day:'2026-01-01',next:dayPlus(0),created:1},{id:'s3',"+sv+"what:'tires',day:'2026-02-01',next:dayPlus(90),created:2}")
    r,n=due(); ck('a settled service is quiet, yesterday\u2019s was told yesterday',not n)
    r,n=due(g.evaluate('dayPlus(-3)')); ck('a service from while cron was down',len(n)==1 and n[0]['note']['title']=='Oil change' and n[0]['note']['body'].startswith('Subaru \u00b7 was due '))
    put("{...recs.get('s1'),next:dayPlus(0)}"); r,n=due(); ck('a service on its day',[(x['note']['title'],x['note']['body']) for x in n]==[('Oil change','Subaru \u00b7 due today')])
    # trouble on the way
    answer[0]=503; due(); ck('busy service: kept',len(sql('SELECT * FROM outbox'))==1); answer[0]=201; cron(); ck('sent by the next run',len(got)==1 and not sql('SELECT * FROM outbox'))
    put(','.join("{...newItem(null,'Thing %d',{until:dayPlus(0)}),id:'t%d'}"%(k,k) for k in range(7))); r,n=due(); ck('many arrive as one',len(n)==1 and n[0]['note']['title']=='8 things for today' and n[0]['note']['body'].endswith('and 2 more'))
    put(','.join("{...recs.get('t%d'),archived:1}"%k for k in range(7)))
    # the switch on each thing, where its date is set
    g.goto(U+'#/'); step(); g.click('[aria-label="Edit Tomorrow"]'); box=g.locator('dialog .bell input'); ck('on unless turned off',box.is_checked()); shot('note')
    g.click('dialog >> text="Keep"'); ck('only with a day',not box.is_visible()); g.click('dialog >> text="Today"'); box.uncheck(); g.click('dialog >> text="Save"'); step(); ck('note turned off',g.evaluate("recs.get('n2').quiet")is True)
    g.goto(U+'#/l/c1'); step(); g.click('[data-r=oil] .go'); shot('service'); g.click('dialog >> text="None"'); ck('no reminder, no switch',not g.locator('dialog .bell').is_visible()); g.keyboard.press('Escape')
    g.click('[data-r=History] .go:has-text("Oil change")'); g.locator('dialog .bell input').uncheck(); g.click('dialog >> text="Save"'); step(); ck('service turned off',g.evaluate("recs.get('s1').quiet")is True)
    g.goto(U+'#/l/l1'); step(); g.click('[aria-label="Edit list"]'); ck('list keeps its choice',not g.locator('dialog .bell input').is_checked()); g.locator('dialog .bell input').check(); shot('list'); g.click('dialog >> text="Save"'); step(); ck('list turned on again',g.evaluate("recs.get('l1').quiet")is False)
    synced(); r,n=due(); ck('the switches count',[x['note']['title'] for x in n]==['Sam\u2019s birthday'])
    # showing one and tapping it
    g.goto(U+'#/settings'); g.evaluate('navigator.serviceWorker.ready.then(()=>1)'); w=c.service_workers[0]
    cd=c.new_cdp_session(g); regs=[]; cd.on('ServiceWorker.workerRegistrationUpdated',lambda e:regs.extend(e['registrations'])); cd.send('ServiceWorker.enable'); step(300)
    body=json.dumps({'web_push':8030,'notification':{'title':'Stays','body':'Inbox \u00b7 today','navigate':U+'#/at/n3','tag':'n3'}})
    cd.send('ServiceWorker.deliverPushMessage',{'origin':U.rstrip('/'),'registrationId':regs[-1]['registrationId'],'data':body}); step(400)
    ck('shown',g.evaluate("navigator.serviceWorker.ready.then(r=>r.getNotifications()).then(n=>n.map(x=>x.title+'|'+x.body))")==['Stays|Inbox \u00b7 today'])
    w.evaluate("async()=>{const [n]=await registration.getNotifications();dispatchEvent(new NotificationEvent('notificationclick',{notification:n}))}"); step(400)
    ck('a tap opens the note',g.evaluate("[location.hash,document.activeElement.dataset.k].join()")=='#/,tn3'); g.goto(U+'#/at/i1'); step(); ck('or its list',g.evaluate("location.hash")=='#/l/l1'); g.goto(U+'#/at/nowhere'); step(); ck('or home',g.evaluate("location.hash")=='#/')
    # opening again signs up again, gone and off
    sql('DELETE FROM pushes'); g.reload(); g.wait_for_selector('.rows'); till("signedUp!==''"); step(400); ck('signs up again by itself',sql('SELECT at FROM pushes')==[('00:00',)])
    answer[0]=410; g.goto(U+'#/settings'); g.click('text="Send a test"'); g.wait_for_selector('#toast:has-text("410")'); ck('a gone address is dropped',not sql('SELECT * FROM pushes')); answer[0]=201
    g.reload(); g.wait_for_selector('text="Turn off"'); till("signedUp!==''"); step(400); g.click('text="Turn off"'); g.wait_for_selector('text="Turn on"'); ck('turned off',not sql('SELECT * FROM pushes') and g.evaluate("meta.push")=='')
    g.goto(U+'#/'); step(); g.click('[aria-label="Edit Tomorrow"]'); ck('says it is off here','off on this device' in g.inner_text('dialog'))
    ck('no page errors '+str(errs or ''),not errs)
sys.exit(bool(bad))

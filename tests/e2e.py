"""End-to-end check: two simulated devices, pairing, sync, offline, undo, backups."""
from playwright.sync_api import Page,sync_playwright
import atexit,glob,http.server,json,os,re,shutil,subprocess,sys,tempfile,threading,time,urllib.error,urllib.request
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
T=tempfile.mkdtemp(); S=T+'/app'; bad=[]
shutil.copytree(ROOT,S,ignore=shutil.ignore_patterns('.git','tests','config.php','*.sqlite','.lock'))
open(S+'/config.php','w').write("<?php const SETUP_CODE = 'correct-horse-battery'; const ALLOW_PRIVATE_LINKS = true;")
srv=subprocess.Popen(['php','-S','127.0.0.1:8099'],cwd=S,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
atexit.register(lambda:(srv.kill(),shutil.rmtree(T)))
time.sleep(1)
U='http://127.0.0.1:8099/'
PAGES={'/og':(200,'<head><title>Plain | Site</title><meta content="Tom &amp; Ann\u2019s caf\u00e9, reviewed" property="og:title"></head>'),'/wall-of-text':(200,'<title>Just a moment...</title>'),'/gone-for-good':(404,'<title>Nope</title>'),'/busy-right-now':(503,''),'/kettle':(200,'<meta property="og:site_name" content="Pots &amp; Pans"><title>Pots &amp; Pans: Kettle - steel | Pots &amp; Pans | Shop</title>'),'/title':(200,'<title>\n Only  a title </title>')}
class Web(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path=self.path.split('?')[0]
        if path=='/hop': self.send_response(302); self.send_header('Location','/og'); self.end_headers(); self.wfile.write(b'<head><title>Moved</title></head><body>'+b'x'*50000); return
        code,body=PAGES.get(path,(404,'')); self.send_response(code); self.send_header('Content-Type','text/html; charset=utf-8'); self.end_headers(); self.wfile.write(body.encode())
    def log_message(self,*a): pass
web=http.server.ThreadingHTTPServer(('127.0.0.1',8098),Web); threading.Thread(target=web.serve_forever,daemon=True).start()
W='http://127.0.0.1:8098'
def raw(do,b,t=''):
    r=urllib.request.Request(U+'api/index.php?do='+do,json.dumps(b).encode(),{'X-Device-Token':t})
    try: return 200,json.load(urllib.request.urlopen(r))
    except urllib.error.HTTPError as e: return e.code,json.load(e)
def fill(g,q,t,**k):   # as a person would: the quill first, when the box is put away
    if q=='#box':
        g.wait_for_timeout(30)   # the tap before may just be closing it
        if g.locator('#quill').is_visible(): g.click('#quill')
    return real_fill(g,q,t,**k)
real_fill,Page.fill=Page.fill,fill
def ck(n,c):
    print('PASS' if c else 'FAIL',n)
    if not c: bad.append(n)
def till(g,done):
    for _ in range(90):
        if done(): return
        g.wait_for_timeout(100)
    raise SystemExit('Waited too long')
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    calm=dict(reduced_motion='reduce')   # rows that are leaving would still be counted, so motion has its own part at the end
    def dev(**k):
        c=b.new_context(**{**calm,**k}); g=c.new_page(); g.on('pageerror',lambda e:errs.append(str(e))); g.on('console',lambda m:m.type=='error' and errs.append(m.text)); g.goto(U); g.wait_for_selector('.rows'); return c,g
    ph=dict(viewport={'width':390,'height':844},device_scale_factor=2,has_touch=True)
    ca,A=dev(**ph); cb,B=dev(viewport={'width':1100,'height':800},color_scheme='dark')
    def add(g,t): g.fill('#box',t); g.press('#box','Enter'); g.wait_for_timeout(60)
    main=lambda g:g.inner_text('#main')
    ck('unpaired sync refused',raw('sync',{'since':0})[0]==401)
    add(A,'groceries: milk, eggs, bread'); ck('split','3 things' in A.inner_text('#toast'))
    add(A,'gift sam: wireless headphones, the red ones'); ck('gift list','Gifts for Sam' in main(A))
    add(A,'gift sam: chess set'); add(A,'Call the dentist'); ck('inbox','Call the dentist' in main(A))
    add(A,'heading out: sunscreen'); ck('next time','next time' in A.inner_text('#toast'))
    add(A,'Meet at 7:30, bring https://x.com/a'); A.click('text=Keep as one'); A.wait_for_timeout(60); ck('keep as one','Meet at 7:30, bring x.com/a' in main(A))
    A.fill('#box','batteries'); A.click('.chip:has-text("Groceries")'); A.click('.row .go:has-text("Groceries")')
    A.wait_for_timeout(80)
    ck('chip files',all(x in main(A) for x in('Milk'.lower(),'batteries')))
    A.click('text=milk'); ck('unticked',A.locator('[role=checkbox]:has-text("milk")').get_attribute('aria-checked')=='false'); A.click('[aria-label=Back]'); A.wait_for_timeout(50)
    add(A,'Milk'); ck('known wakes','Groceries' in A.inner_text('#toast')); 
    # pair
    A.goto(U+'#/settings'); A.fill('form input >> nth=0','wrong'); A.click('text="Pair device"'); A.wait_for_selector('.err:has-text("wrong or")')
    A.fill('main form input >> nth=0','correct-horse-battery'); A.click('text="Pair device"'); A.wait_for_selector('text=Inbox')
    A.goto(U+'#/settings'); A.click('text=Pair another device'); A.wait_for_selector('.code'); 
    code=A.inner_text('.code'); A.click('text="Close"'); A.click('[aria-label=Back]')
    B.goto(U+'#/pair/'+code); B.click('text="Pair device"'); B.wait_for_selector('text=Gifts for Sam')
    ck('B has everything','Call the dentist' in main(B)); ck('no duplicate seeds',B.locator('.row:has-text("Heading out")').count()==1)
    ck('code single use',raw('pair',{'code':code})[0]==403)
    # kit across devices
    B.click('[aria-label="Start Heading out"]'); B.wait_for_timeout(100); add(B,'Swimsuit'); B.click('text=Phone'); B.wait_for_timeout(700)
    A.wait_for_selector('text=Swimsuit',timeout=9000); A.wait_for_timeout(300)
    ck('kit synced', '5 left' in main(A)); ck('sunscreen joined','sunscreen' in main(A))
   
    ck('nothing in /icons/, which Apache takes for itself',not os.path.exists(S+'/icons') and not any('icons/' in open(S+'/'+f).read() for f in ('index.html','manifest.webmanifest','sw.js')))
    # offline, conflict
    A.wait_for_timeout(500); ca.set_offline(True); A.reload(); A.wait_for_selector('text=Swimsuit'); ck('offline reload',True)
    add(A,'groceries: butter'); A.wait_for_timeout(700); ck('offline badge','Offline' in A.inner_text('#top'))
    ca.set_offline(False); A.evaluate("dispatchEvent(new Event('online'))"); B.goto(U+'#/'); B.click('.row .go:has-text("Groceries")'); B.wait_for_selector('text=butter',timeout=9000); ck('offline catches up',True)
    # finish + undo, delete+undo
    A.click('.plain'); A.click('text="Finish"'); A.wait_for_timeout(100); ck('extras gone','Swimsuit' not in main(A))
    A.click('.row .go:has-text("Heading out")'); ck('extra not in usual','Swimsuit' not in main(A)); A.click('[aria-label=Back]')
    # often-add
    for k in range(3):
        A.click('[aria-label="Start Heading out"]'); A.wait_for_timeout(60); add(A,'Umbrella'); msg=A.inner_text('#toast')
        if k<2: A.click('text="Finish"'); A.wait_for_timeout(80)
    ck('offers permanent','Always include' in msg); A.click('text=Always include it'); A.wait_for_timeout(60); A.click('text="Finish"'); A.wait_for_timeout(60)
    A.click('.row .go:has-text("Heading out")'); A.wait_for_timeout(80); ck('now usual','Umbrella' in main(A)); A.click('[aria-label=Back]')
    # date
    A.click('.row .go:has-text("Gifts for Sam")'); A.click('[aria-label="Edit list"]'); d=A.evaluate("(()=>{const d=new Date(Date.now()+12*864e5);return [2001,d.getMonth()+1,d.getDate()].map(x=>String(x).padStart(2,'0')).join('-')})()")
    A.fill('dialog input[type=date]',d); A.click('text="Save"'); A.wait_for_timeout(80); ck('date','In 12 days' in main(A)); A.click('[aria-label=Back]'); A.wait_for_timeout(50); ck('coming up','In 12 days, 2 ideas' in main(A))
    A.wait_for_timeout(4500)
    A.click('text="New list"'); A.keyboard.press('Escape')
    A.click('[aria-label="Edit Call the dentist"]'); A.click('dialog >> text="Archive"'); A.wait_for_timeout(60); ck('archived','dentist' not in main(A)); A.click('text="Undo"'); A.wait_for_timeout(60); ck('undo','dentist' in main(A))
    # export/import
    A.goto(U+'#/settings')
    with A.expect_download() as dl: A.click('text="Export"')
    dl.value.save_as(T+'/x.json'); A.goto(U+'#/'); A.click('[aria-label="Edit Call the dentist"]'); A.click('dialog >> text="Archive"'); A.goto(U+'#/settings'); A.set_input_files('input[type=file]',T+'/x.json'); A.wait_for_timeout(200); A.goto(U+'#/'); A.wait_for_timeout(60); ck('import','dentist' in main(A))
    # photos: drawn here with a note in it, then marked as lying on its side like a phone camera does
    A.goto(U+'#/'); A.wait_for_timeout(60)
    jpg=bytes(A.evaluate("""async()=>{const c=document.createElement('canvas');c.width=4000;c.height=3000;const x=c.getContext('2d');x.fillStyle='#eee';x.fillRect(0,0,4000,3000);x.fillStyle='#c00';x.fillRect(0,0,2000,3000);x.fillStyle='#111';x.font='200px sans-serif';for(let i=0;i<12;i++)x.fillText('Wifi password: tulip-'+i,200,250+i*220);
      return [...new Uint8Array(await (await new Promise(k=>c.toBlob(k,'image/jpeg',.95))).arrayBuffer())]}"""))
    exif=b'Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0'
    pic=dict(name='IMG_1.jpg',mimeType='image/jpeg',buffer=jpg[:2]+b'\xff\xe1'+(len(exif)+2).to_bytes(2,'big')+exif+jpg[2:])
    files=lambda:glob.glob(S+'/data/photo-*')
    ck('photos need pairing',raw('photo',{'id':'a'*24})[0]==401 and raw('photo-save&id='+'a'*24,{})[0]==401)
    A.fill('#box','gift sam: router label, back room')
    with A.expect_file_chooser() as fc: A.click('#snap')
    fc.value.set_files(pic); A.wait_for_selector('#toast:has-text("router label, back room added to Gifts for Sam")')
    rec=A.evaluate("(()=>{const r=[...recs.values()].find(r=>r.photo);return {id:r.id,photo:r.photo,thumb:r.thumb.length,size:JSON.stringify(r).length}})()")
    ck('turned upright and made smaller '+str(rec),rec['photo']=={'w':1500,'h':2000} and rec['thumb']<14000)
    till(A,files)
    sent=open(files()[0],'rb').read(); ck(f'compressed {len(pic["buffer"])} to {len(sent)}',len(files())==1 and len(sent)<len(jpg)/2 and b'Exif' not in sent)
    B.goto(U+'#/'); B.click('.row .go:has-text("Gifts for Sam")'); B.wait_for_selector('.thumb',timeout=9000); B.click('.thumb')
    till(B,lambda:B.evaluate("document.querySelector('.photo img').naturalHeight===2000")); ck('photo on the other device',B.evaluate('document.activeElement.className')=='photo')
    B.click('.photo'); ck('tap for full size',B.evaluate("document.querySelector('.photo').scrollHeight")>=2000); B.click('.photo')
    ck('text can be selected',B.evaluate("getComputedStyle(document.querySelector('.photo img')).userSelect")=='text')
    cb.grant_permissions(['clipboard-read','clipboard-write']); B.evaluate("navigator.clipboard.writeText('Wifi password:\\ntulip-7')"); B.click('text="Paste text"'); till(B,lambda:B.evaluate("document.querySelector('dialog textarea').value.includes('tulip')"))
    if os.environ.get('SHOTS'): B.screenshot(path=os.environ['SHOTS']+'/desk.png')
    B.click('text="Save"'); B.wait_for_timeout(1200); A.evaluate("sync()"); A.wait_for_timeout(500)
    A.fill('#box','tulip'); ck('finds by the text in it',A.locator('#main .row:has-text("router label")').count()==1); A.press('#box','Escape')
    A.wait_for_timeout(300); ca.set_offline(True); A.set_input_files('#shot',[pic,pic]); A.wait_for_selector('#toast:has-text("2 photos added to Inbox")'); A.reload(); A.wait_for_selector('.thumb'); A.click('.thumb >> nth=0')
    till(A,lambda:A.evaluate("document.querySelector('.photo img').naturalHeight===2000")); ck('opens offline',len(files())==1)
    if os.environ.get('SHOTS'): A.screenshot(path=os.environ['SHOTS']+'/phone.png')
    ck('photo sheet fits',A.evaluate("sheet.scrollWidth<=sheet.clientWidth")); A.keyboard.press('Escape'); ca.set_offline(False); A.evaluate("dispatchEvent(new Event('online'))")
    till(A,lambda:len(files())==3)
    ck('sent when back online',len(files())==3)
    A.set_input_files('#shot',dict(name='x.heic',mimeType='image/heic',buffer=b'nope')); A.wait_for_selector('#toast:has-text("can’t open that picture")'); ck('bad file adds nothing',A.locator('.thumb').count()==2)
    ck('refuses other files',raw('photo-save&id='+'a'*24,{'x':1},A.evaluate('meta.token'))[0]==400 and raw('photo-save&id=../../x',{},A.evaluate('meta.token'))[0]==400 and raw('photo',{'id':'b'*24},A.evaluate('meta.token'))[0]==404)
    # Apple Shortcut: the setup sheet gives an address, and a form sent there becomes a photo note
    A.goto(U+'#/settings'); A.click('text="Set up the Shortcut"'); A.click('text="Make my address"'); A.wait_for_selector('.f input[readonly]'); addr=A.input_value('.f input[readonly]')
    if os.environ.get('SHOTS'): A.screenshot(path=os.environ['SHOTS']+'/shortcut.png')
    ck('shortcut sheet fits',addr.startswith(U+'api/index.php?do=add&key=add-') and A.evaluate("sheet.scrollWidth<=sheet.clientWidth")); A.click('text="Close"'); key=addr.split('key=')[1]
    def form(url,photo=None,**fields):
        body=b''.join(b'--zz\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n'%(k.encode(),v.encode()) for k,v in fields.items())
        if photo: body+=b'--zz\r\nContent-Disposition: form-data; name="photo"; filename="a.jpeg"\r\nContent-Type: image/jpeg\r\n\r\n'+photo+b'\r\n'
        try: r=urllib.request.urlopen(urllib.request.Request(url,body+b'--zz--\r\n',{'Content-Type':'multipart/form-data; boundary=zz'})); return r.status,r.read().decode()
        except urllib.error.HTTPError as e: return e.code,e.read().decode()
    ck('key can only add',all(raw(d,{'since':0},key)[0]==401 for d in('sync','devices','key','code','photo')))
    ck('add needs its key',form(U+'api/index.php?do=add&key=add-nope',text='x')[0]==401 and form(U+'api/index.php?do=add&key='+A.evaluate('meta.token'),text='x')[0]==401)
    ck('bad forms explained',form(addr)==(400,'Nothing arrived. Check the photo and words fields.') and form(addr,photo=b'nope')[0]==400)
    ck('photo from a shortcut',form(addr,photo=pic['buffer'],words='\nBoiler manual\nModel: caf\u00e9-9')==(200,'Photo added to Inbox')); ck('note from a script',form(addr,text='Ring the plumber')==(200,'Added to Inbox'))
    A.goto(U+'#/'); A.evaluate('sync()'); A.wait_for_selector('.thumb[aria-label="Open photo Boiler manual"] img[src^="data:"]',timeout=9000); ck('named by its text, note too','Ring the plumber' in main(A))
    mine="[...recs.values()].find(r=>(r.words||'').startsWith('Boiler'))"; at=S+'/data/photo-'+A.evaluate(mine+'.id')+'.jpg'
    ck('preview made upright',A.evaluate(mine+'.photo')=={'w':1500,'h':2000}); till(A,lambda:b'Exif' not in open(at,'rb').read()); ck('tidied copy sent back',True)
    A.fill('#box','model boiler'); ck('found by its text',A.locator('#main .row').count()==1); A.press('#box','Escape'); A.wait_for_timeout(300)
    # server wiped -> repair keeps data
    ck('backup made',len(glob.glob(S+'/data/backup-*'))==1)
    A.wait_for_timeout(800)
    for f in glob.glob(S+'/data/*.sqlite')+files(): os.remove(f)
    A.reload(); A.wait_for_selector('text=Not paired'); A.goto(U+'#/settings'); A.fill('main form input >> nth=0','correct-horse-battery'); A.click('text="Pair device"'); A.wait_for_selector('text=Inbox')
    A.wait_for_timeout(300); ck('wiped server refilled','Not paired' not in A.inner_text('#top') and not A.evaluate('[...recs.values()].some(r=>r.dirty)'))
    till(A,lambda:len(files())==4)
    ck('new server gets the photos again',len(files())==4)
    for i in range(11): last=raw('pair',{'code':'nope'})[0]
    ck('lockout',last==429)
    for v in (320,390,1100): A.set_viewport_size({'width':v,'height':700}); ck(f'no overflow {v}',A.evaluate('document.documentElement.scrollWidth<=innerWidth'))
    # links
    A.set_viewport_size({'width':390,'height':844}); A.goto(U+'#/'); A.wait_for_timeout(60)
    ck('titles need pairing',raw('title',{'url':W+'/og'})[0]==401)
    names=A.evaluate('''[
      'https://www.nytimes.com/2026/12/25/style/winter-coats-guide.html?smid=x','https://www.amazon.com/Apple-AirPods-Pro/dp/B0D1XD1ZV3/ref=sr_1_1','https://www.google.com/search?q=best+soup',
      'https://www.google.com/maps/place/Eiffel+Tower/@48.8584,2.2945,17z','https://github.com/trentboeschen/fergit','https://youtu.be/dQw4w9WgXcQ','https://example.com/%E0%A4%A','https://fr.wikipedia.org/wiki/Caf%C3%A9_de_Flore'].map(u=>nameOf(u).join('|'))''')
    ck('names from addresses '+str(names),names==['Winter coats guide|nytimes.com','Apple AirPods Pro|amazon.com','best soup|google.com','Eiffel Tower|google.com','github.com/trentboeschen/fergit|','youtu.be/dQw4w9WgXcQ|','example.com/%E0%A4%A|','Café de Flore|fr.wikipedia.org'])
    ck('commas in addresses',A.evaluate("split('soap, https://maps.google.com/@1.5,-2.5,abc, tea').join('|')")=='soap|https://maps.google.com/@1.5,-2.5,abc|tea')
    ck('punctuation stays out',A.evaluate("JSON.stringify(pieces('See (https://a.com/b_(c)). Ok'))")=='["See (",{"url":"https://a.com/b_(c)"},"). Ok"]')
    add(A,W+'/hop'); ck('link saved at once','127.0.0.1/hop' in main(A) and 'http' not in main(A))
    A.wait_for_selector('a:has-text("Tom & Ann’s café, reviewed")',timeout=9000); ck('title arrives',True)
    link=A.locator('a:has-text("Tom & Ann")'); ck('link target',link.get_attribute('href')==W+'/hop' and link.get_attribute('rel')=='noopener noreferrer')
    with ca.expect_page() as pop: link.click()
    pop.value.close(); ck('opening does not check off','Tom & Ann' in main(A))
    A.fill('#box','reviewed'); ck('finds by title',A.locator('#main .row').count()==1); A.press('#box','Escape')
    for path in('/wall-of-text','/gone-for-good'): add(A,W+path)
    add(A,W+'/title'); A.wait_for_selector('a:has-text("Only a title")',timeout=9000)
    ck('bot checks and errors ignored','Wall of text' in main(A) and 'Gone for good' in main(A) and 'Just a moment' not in main(A) and 'Nope' not in main(A))
    ck('site name comes off',raw('title',{'url':W+'/kettle'},A.evaluate('meta.token'))[1]=={'title':'Kettle - steel','later':False})
    ck('busy site tried again later',raw('title',{'url':W+'/busy-right-now'},A.evaluate('meta.token'))[1]=={'title':'','later':True})
    A.wait_for_timeout(900); A.screenshot(path=os.environ.get('SHOT',T+'/links.png'))
    A.click('[role=checkbox][aria-label="Only a title"]'); A.wait_for_timeout(60); ck('row checks off','Only a title' not in main(A))
    A.goto(U+'?title=A%20page,%20with%20commas&text=https://example.com/p/1'); A.wait_for_selector('.rows'); ck('shared link',A.input_value('#box')=='https://example.com/p/1'); A.press('#box','Enter'); A.wait_for_timeout(60); ck('shared title kept','A page, with commas' in main(A))
    # look and feel
    A.goto(U+'#/settings'); A.click('text=Pair another device'); A.wait_for_selector('.code')
    fonts=A.evaluate("[...new Set([...document.querySelectorAll('body, body *')].map(n=>getComputedStyle(n).fontFamily))]")
    ck('only sans fonts '+str(fonts),all(f.endswith('sans-serif') and 'mono' not in f for f in fonts)); A.click('text="Close"'); A.click('[aria-label=Back]')
    A.click('[aria-label="Start Heading out"]'); A.click('text=Phone'); ck('nothing moves when asked for less motion',A.evaluate('document.getAnimations().length')==0); A.click('text="Finish"')
    # find
    A.fill('#box','head'); ck('finds lists and items','wireless headphones' in main(A) and 'Heading out' in main(A) and 'Inbox' not in main(A))
    A.fill('#box','sam chess'); ck('finds by list and text',A.locator('#main .row').count()==1)
    A.press('#box','ArrowDown'); A.keyboard.press('Enter'); A.wait_for_timeout(60)
    ck('match opens its list',A.inner_text('h1')=='Gifts for Sam' and A.input_value('#box')=='' and 'chess set' in A.evaluate('document.activeElement.innerText'))
    A.click('[aria-label=Back]'); A.wait_for_timeout(60); A.evaluate('document.activeElement.blur()'); A.keyboard.type('dentist'); ck('typing anywhere finds',A.locator('#main .row').count()==1)
    A.keyboard.press('Escape'); ck('escape clears',A.input_value('#box')=='' and 'New list' in main(A))
    A.keyboard.type('dentist bill'); A.keyboard.press('Enter'); A.wait_for_timeout(60); ck('enter always saves','dentist bill' in main(A) and 'Lists' in main(A))
    # how long notes stay: its own device, with a clock that can be moved
    cc=b.new_context(**calm,**ph,timezone_id='America/New_York'); C=cc.new_page(); C.on('pageerror',lambda e:errs.append(str(e))); C.clock.install(time='2027-03-02T15:00:00-05:00'); C.goto(U); C.wait_for_selector('.rows')
    tag=lambda t:C.locator('.row:has-text("%s") .until'%t).inner_text() if C.locator('.row:has-text("%s") .until'%t).count() else ''
    shot=lambda n:os.environ.get('SHOTS') and C.screenshot(path=os.environ['SHOTS']+'/'+n+'.png')
    def put(t,*picks):
        C.fill('#box',t)
        if picks:
            C.click('.chip.life'); shot('choices'); ck('choices fit',C.evaluate('chips.scrollWidth<=chips.clientWidth'))
            for x in picks: C.click('.chip:text-is("%s")'%x)
        C.press('#box','Enter'); C.wait_for_timeout(30)
    ck('no extra chip until typing',C.locator('.chip.life').count()==0)
    C.fill('#box','Call the vet'); shot('typing'); put('Call the vet'); ck('today unless changed',tag('Call the vet')=='Today' and 'for today' in C.inner_text('#toast'))
    put('Gate code 4417'); C.click('#toast >> text="Keep"'); ck('kept from the toast',tag('Gate code')=='' and 'Gate code' in main(C))
    put('Water the plants','3 days'); ck('a few days',tag('Water the plants')=='Fri'); put('Shoe size 43','Keep'); ck('kept from the chip',tag('Shoe size')==''); put('Next one'); ck('choice is for one note',tag('Next one')=='Today')
    C.fill('#box','Return the jacket'); C.click('.chip.life'); C.fill('.chip.date input','2027-04-10'); ck('date on the chip',C.inner_text('.chip.life')=='Apr 10'); C.press('#box','Enter'); C.wait_for_timeout(30); ck('chosen date',tag('Return the jacket')=='Apr 10')
    C.click('[role=checkbox]:has-text("Next one")'); put('gift ann: scarf'); C.click('.row .go:has-text("Gifts for Ann")'); C.wait_for_timeout(30); ck('ideas stay',tag('scarf')=='' and 'scarf' in main(C)); C.click('[aria-label=Back]'); C.wait_for_timeout(30)
    put('Lunch idea for ann'); C.click('[aria-label="Edit Lunch idea for ann"]'); C.click('dialog button:text-is("Gifts for Ann")'); C.click('text="Save"'); C.wait_for_timeout(30)
    ck('filed notes stay',C.evaluate("[...recs.values()].find(r=>r.text==='Lunch idea for ann').until")=='')
    C.click('[aria-label="Edit Water the plants"]'); C.wait_for_timeout(50); shot('edit'); ck('edit sheet fits',C.evaluate("sheet.scrollWidth<=sheet.clientWidth")); C.keyboard.press('Escape'); C.clock.run_for(8000); shot('home')
    top=main(C); ck('dated notes first',top.index('Return the jacket')<top.index('Gate code'))
    n=C.evaluate('recs.size')
    C.clock.pause_at('2027-03-03T03:30:00-05:00'); C.clock.run_for(25000); ck('still there late at night',tag('Call the vet')=='Today')
    C.clock.run_for(40*60000); ck('gone in the morning','Call the vet' not in main(C) and 'Water the plants' in main(C) and 'Gate code' in main(C))
    C.fill('#box','vet'); ck('not in results',C.locator('h2:text-is("Found")').count()==0); C.press('#box','Escape')
    C.clock.fast_forward(3*86400000); ck('few days over','Water the plants' not in main(C) and 'jacket' in main(C))
    C.click('.row .go:has-text("Gifts for Ann")'); C.click('[aria-label="Edit list"]'); C.click('text="Archive list"'); C.wait_for_timeout(30); ck('list put away','Gifts for Ann' not in main(C) and 'scarf' not in main(C))
    C.click('[aria-label=Settings]'); C.click('text="Open archive"'); C.wait_for_timeout(50); t=main(C); C.clock.run_for(8000); shot('archive')
    ck('all in the archive',all(x in t for x in('Call the vet','Water the plants','Next one','Gifts for Ann')) and 'Expired Tue, Mar 2' in t and 'Done Tue, Mar 2' in t and 'scarf' not in t)
    C.fill('.dig','scarf'); ck('digs inside lists',C.locator('#main .row').count()==1); C.fill('.dig','')
    C.click('[aria-label="Restore Gifts for Ann"]'); C.click('[aria-label="Restore Call the vet"]'); C.click('.row .go:has-text("Water the plants")'); C.wait_for_timeout(50); C.click('dialog >> text="Restore"'); C.wait_for_timeout(30)
    ck('restored ones leave the archive',C.locator('#main .row').count()==1); C.click('[aria-label=Back]'); C.click('[aria-label=Back]'); C.wait_for_timeout(50)
    ck('back to stay',tag('Call the vet')=='' and all(x in main(C) for x in('Call the vet','Water the plants','Gifts for Ann')))
    ck('nothing deleted',C.evaluate('recs.size')==n and not C.evaluate('[...recs.values()].some(r=>r.deleted)'))
    # shopping: category, store, everything by how often it was checked. A clock that can be moved, then a second device
    cd=b.new_context(**calm,**ph,timezone_id='America/New_York'); D=cd.new_page(); D.on('pageerror',lambda e:errs.append(str(e))); D.clock.install(time='2027-03-02T15:00:00-05:00'); D.goto(U); D.wait_for_selector('.rows')
    order=lambda g:g.locator('[role=checkbox]').evaluate_all("a=>a.map(n=>n.innerText.trim().replace(/\\s+/g,' ')+(n.ariaChecked==='true'?' on':''))")
    snap=lambda n:os.environ.get('SHOTS') and D.screenshot(path=os.environ['SHOTS']+'/'+n+'.png')
    count=lambda t:D.evaluate("t=>times([...recs.values()].find(r=>r.kind==='item'&&r.list!=='seed-shop'&&norm(r.text)===t))",t)
    tap=lambda t:(D.click('[role=checkbox]:has-text("%s")'%t),D.wait_for_timeout(20))
    go=lambda t:(D.click('.row .go:has-text("%s")'%t),D.wait_for_timeout(30))
    back=lambda:(D.click('[aria-label=Back]'),D.wait_for_timeout(30))
    D.click('text="New list"'); D.fill('dialog input >> nth=0','Costco'); D.fill('dialog input >> nth=1','Shopping'); snap('newlist'); D.click('text="Create list"'); D.wait_for_timeout(50)
    add(D,'eggs, coffee, paper towels, salmon'); ck('added are ticked, newest first',order(D)==['salmon on','paper towels on','coffee on','eggs on'])
    tap('salmon'); ck('slip not counted',order(D)[0]=='salmon'); tap('salmon'); ck('ticked again',order(D)[0]=='salmon on')
    D.click('.chip:has-text("To get 4")'); tap('coffee'); ck('got stays in place',order(D).count('coffee on')==1 and len(order(D))==4 and 'To get 3' in D.inner_text('#chips'))
    tap('coffee'); ck('got taken back','To get 4' in D.inner_text('#chips')); D.click('text="Got everything"'); D.wait_for_timeout(30); ck('all got','That’s everything' in main(D))
    D.reload(); D.wait_for_selector('.rows'); ck('to get survives a reload',D.locator('.chip.on').inner_text()=='To get')
    for day in range(3):
        D.clock.fast_forward(86400000); D.goto(U+'#/'); D.wait_for_timeout(30); go('Shopping'); go('Costco')
        if not day: ck('fresh next time',all(not x.endswith(' on') for x in order(D)))
        first=order(D)[0]; tap('coffee'); tap('eggs') if day else None
        ck('rows hold still',order(D)[0].split()[0]==first.split()[0]); D.click('.chip:has-text("To get")'); ck('only what is needed',len(order(D))==(2 if day else 1)); D.click('text="Got everything"'); D.wait_for_timeout(30)
    D.clock.fast_forward(86400000); back(); ck('back to the category',D.inner_text('h1')=='Shopping'); go('Costco'); ck('most checked first '+str(order(D)),order(D)[:2]==['coffee','eggs'] and len(order(D))==4 and [count('coffee'),count('eggs')]==[4,3]); ck('count is not shown','×' not in main(D) and not any(c.isdigit() for c in main(D)))
    tap('salmon'); D.clock.fast_forward(86400000); tap('salmon'); ck('unticked days later still counts','salmon' in order(D) and count('salmon')==2)
    D.click('[aria-label="Edit coffee"]'); D.click('dialog >> text="Archive"'); add(D,'Coffee'); ck('history survives the archive','coffee on' in order(D) and count('coffee')==5)
    # quantities
    q=lambda t:D.evaluate("t=>[...recs.values()].find(r=>r.kind==='item'&&r.text===t).qty||1",t); N=lambda t:D.locator('.row:has-text("%s") .qty b'%t).inner_text() if D.locator('.row:has-text("%s") .qty b'%t).is_visible() else ''
    ck('plus only on what is ticked',D.locator('[aria-label="More coffee"]').is_visible() and not D.locator('[aria-label="More eggs"]').is_visible())
    h=D.evaluate("$('main').lastElementChild.offsetHeight+'|'+[...document.querySelectorAll('.row')].map(r=>r.offsetTop)"); D.click('[aria-label="More coffee"]'); D.click('[aria-label="More coffee"]'); D.wait_for_timeout(30)
    ck('three coffees, still one check',N('coffee')=='3' and q('coffee')==3 and count('coffee')==5 and 'coffee on' in order(D)); D.click('[aria-label="Fewer coffee"]'); D.wait_for_timeout(30); ck('one fewer',N('coffee')=='2')
    ck('rows stay put',D.evaluate("$('main').lastElementChild.offsetHeight+'|'+[...document.querySelectorAll('.row')].map(r=>r.offsetTop)")==h); snap('qty')
    D.click('.chip:has-text("To get")'); D.wait_for_timeout(30); ck('shown in to get',N('coffee')=='2'); snap('qtyget'); tap('coffee'); ck('got keeps the number, not the buttons',N('coffee')=='2' and not D.locator('[aria-label="More coffee"]').is_visible())
    ck('purchase knows how many',D.evaluate("lastCheck([...recs.values()].find(r=>r.text==='coffee')).qty")==2); tap('coffee'); D.click('.chip:has-text("All items")')
    add(D,'coffee x4'); ck('typed amount changes it',q('coffee')==4 and count('coffee')==5 and 'coffee ×4 on Costco' in D.inner_text('#toast')); add(D,'2x Butter, 7 Up, 2x4 lumber, Pens X3')
    ck('typed amounts',[q(x) for x in('Butter','7 Up','2x4 lumber','Pens')]==[2,1,1,3]); D.click('text="Undo"'); D.wait_for_timeout(30); ck('undone','Pens on' not in order(D))
    D.click('[aria-label="Edit eggs"]'); D.fill('dialog input[type=number]','12'); D.click('dialog [aria-label=More]'); D.wait_for_timeout(300); snap('qtyedit'); ck('sheet fits',D.evaluate('sheet.scrollWidth<=sheet.clientWidth')); D.click('text="Save"'); D.wait_for_timeout(30); ck('set in the sheet',q('eggs')==13 and N('eggs')=='')
    tap('eggs'); ck('kept for next time',N('eggs')=='13'); tap('eggs')
    D.set_viewport_size({'width':320,'height':700}); ck('fits a small phone',D.evaluate("$('main').scrollWidth<=$('main').clientWidth")); D.set_viewport_size({'width':390,'height':844})
    add(D,'heading out: Socks x3'); ck('on a checklist',q('Socks')==3)
    # typing on a list offers what is on any list
    rows=lambda:D.locator('section:has(h2:text-is("Add to Costco")) .go').evaluate_all("a=>a.map(n=>n.innerText.replace(/\\n+/g,'|'))")
    add(D,'groceries: Cocoa, eggs, limes'); add(D,'gift ann: coconut soap, the big one'); D.fill('#box','co'); snap('options')
    ck('offers from every list '+str(rows()),rows()==['Cocoa|Groceries','coconut soap, the big one|Gifts for Ann'])
    ck('already here is only found',D.locator('section:has(h2:text-is("Found")) .go:has-text("coffee")').count()==1)
    D.fill('#box','e'); ck('one letter is enough, own items too '+str(rows()),rows()==['eggs|Groceries, Costco']); D.fill('#box','phone'); ck('from checklists',rows()==['Phone|Heading out'])
    D.fill('#box','kiwis, coconut'); D.click('.go:has-text("coconut soap")'); D.wait_for_timeout(30); o=order(D)
    ck('tap adds it whole '+str(o[:3]),'coconut soap, the big one on' in o and 'kiwis on' in o and D.input_value('#box')=='' and D.evaluate('document.activeElement.id')=='box')
    D.fill('#box','egg'); D.press('#box','ArrowDown'); D.keyboard.press('Enter'); D.wait_for_timeout(30); ck('own item is ticked, not doubled',[x for x in order(D) if 'eggs' in x]==['eggs on'])
    D.fill('#box','lim'); D.press('#box','Enter'); D.wait_for_timeout(30); ck('enter still saves what was typed','lim on' in order(D))
    back(); back(); D.fill('#box','limes'); ck('home only finds',rows()==[]); D.fill('#box','costco: lime'); ck('offers after a list name',rows()==['limes|Groceries']); D.press('#box','Escape')
    D.click('.chip:text-is("Costco")'); D.fill('#box','lime'); ck('offers with a chip picked',rows()==['limes|Groceries']); D.press('#box','Escape'); go('Shopping'); go('Costco')
    D.clock.fast_forward(8000); snap('costco'); D.click('.chip:has-text("To get")'); snap('toget'); back(); snap('shopping'); D.click('text="New list"'); D.wait_for_timeout(30); ck('category filled in',D.input_value('dialog input >> nth=1')=='Shopping'); D.fill('dialog input >> nth=0','Safeway'); D.click('text="Create list"'); D.wait_for_timeout(30); add(D,'limes'); back()
    ck('stores in it',all(x in main(D) for x in('Costco','Safeway'))); D.click('[aria-label="Edit category"]'); D.fill('dialog input','Stores'); D.click('text="Save"'); D.wait_for_timeout(30); ck('category renamed',D.inner_text('h1')=='Stores'); back(); snap('homegroup')
    ck('home shows only the category','Stores' in main(D) and 'Costco' not in main(D)); D.fill('#box','stor'); ck('category can be found',D.locator('#main .row').count()==1); D.press('#box','Escape')
    # an older server takes no check-offs, so they wait; a current one gets them, and counts from two devices add up
    A.goto(U+'#/'); A.evaluate("""()=>{const real=window.api;window.held=[];window.api=async(w,b)=>{const r=await real(w,w==='sync'?{...b,changes:b.changes.filter(c=>['list','item'].includes(c.kind)||(held.push(c.kind),false))}:b);if(w==='sync')delete r.kinds;return r};kinds=['list','item']}""")
    A.click('.row .go:has-text("Groceries")'); A.click('[aria-label="Edit list"]'); A.fill('dialog input >> nth=1','Shopping'); A.click('text="Save"'); A.wait_for_timeout(50)
    if A.locator('[role=checkbox]:has-text("eggs")').get_attribute('aria-checked')=='true': A.click('[role=checkbox]:has-text("eggs")')
    A.click('[role=checkbox]:has-text("eggs")'); A.wait_for_timeout(900); ck('waits for a newer server',A.evaluate("held.length===0&&[...recs.values()].some(r=>r.dirty&&r.kind==='check')&&![...recs.values()].some(r=>r.dirty&&kinds.includes(r.kind))"))
    A.reload(); A.wait_for_selector('.rows'); till(A,lambda:not A.evaluate('[...recs.values()].some(r=>r.dirty)')); ck('then sends them',True)
    n=lambda g:g.evaluate("times([...recs.values()].find(r=>r.text==='eggs'))"); was=n(A)
    tok=A.evaluate('meta.token'); two=b.new_context(**calm,**ph); E=two.new_page(); E.goto(U); E.wait_for_selector('.rows'); E.evaluate("async t=>{meta.token=t;await sync()}",tok); till(E,lambda:n(E)==was)
    for g in(A,E): g.evaluate("()=>{const i=[...recs.values()].find(r=>r.text==='eggs');commit([check(i,{got:Date.now()})])}")
    A.wait_for_timeout(700); E.evaluate('sync()'); A.evaluate('sync()'); till(A,lambda:n(A)==was+2 and n(E)==was+2); ck('counts from two devices add up',True)
    ck('category on the other device',E.locator('.row .go:has-text("Shopping")').count()==1)
    # motion: the page is final at once, what left is out of reach until it has closed, and nothing is left behind
    cm=b.new_context(**ph); M=cm.new_page(); M.on('pageerror',lambda e:errs.append(str(e))); M.goto(U); M.wait_for_selector('.rows')
    live=lambda t:M.locator('#main .row:not([inert], [inert] *):has-text("%s")'%t).count(); gone=lambda:M.locator('#main [inert]').count(); rest=lambda:till(M,lambda:M.evaluate('document.getAnimations().length')==0 and not gone())
    slow=lambda on:M.evaluate("on=>{const real=Element.prototype.real||(Element.prototype.real=Element.prototype.animate);Element.prototype.animate=on?function(f,o){const a=real.call(this,f,o);a.pause();return a}:real;if(!on)document.getAnimations().forEach(a=>a.play())}",on)
    for t in('One','Two','Three'): M.fill('#box',t); M.press('#box','Enter')
    ck('fast typing keeps everything',all(live(t)==1 for t in('One','Two','Three')) and M.input_value('#box')==''); rest()
    slow(True); M.click('[role=checkbox]:has-text("Two")'); ck('leaving row is struck, in place and out of reach',live('Two')==0 and gone()==1 and M.locator('.inbox.row').all_inner_texts()[1].startswith('Two') and M.locator('[inert].on').count()==1)
    M.evaluate('render()'); ck('another draw keeps it closing',gone()==1 and M.locator('.inbox.row').all_inner_texts()[1].startswith('Two'))
    M.click('#toast >> text="Undo"'); ck('undo brings back one',live('Two')==1 and gone()==0); slow(False); rest()
    for t in('One','Two','Three'): M.click('[role=checkbox]:has-text("%s"):not([inert] *)'%t)
    ck('fast tapping checks off each',not any(live(t) for t in('One','Two','Three'))); rest(); ck('section closed','Inbox' not in M.inner_text('#main'))
    M.fill('#box','groceries: milk'); M.press('#box','Enter'); ck('its list lights up',M.evaluate("document.querySelector('[data-r=seed-shop]').getAnimations().length")==1); rest()
    M.fill('#box','milk'); M.click('.go:has-text("milk")'); M.wait_for_timeout(30); ck('found item lights up',M.evaluate("document.querySelector('.restock.row').getAnimations().length")==1 and M.evaluate("main.getAnimations().length")==1); rest()
    M.fill('#box','Milk'); M.press('#box','Enter'); ck('already there lights up',live('milk')==1 and M.evaluate("document.querySelector('.restock.row').getAnimations().length")==1); rest()
    M.click('[aria-label=Back]'); rest(); M.click('[aria-label="Start Heading out"]'); M.wait_for_selector('.bar'); rest(); slow(True); M.click('text=Phone'); ck('bar grows from where it was',M.evaluate("document.querySelector('.bar i').offsetWidth")==0); slow(False); rest(); ck('bar ends right',M.evaluate("document.querySelector('.bar i').offsetWidth")>50)
    # between screens: the next one works at once, the old one moves off as a copy, and nothing is left behind
    x=lambda q:M.evaluate("q=>new DOMMatrix(getComputedStyle(document.querySelector(q)).transform).m41",q); left=lambda:M.locator('.was,.was-top,.was-dock,.going').count()
    if M.locator('.plain').count()==0: M.click('[aria-label=Back]')
    rest(); M.evaluate("commit([...Array(30).keys()].map(n=>newItem(null,'Note '+n)))"); rest(); M.evaluate("main.scrollTop=9999"); y=M.evaluate("main.scrollTop"); slow(True)
    M.click('.row .go:has-text("Groceries")'); M.wait_for_selector('.was'); ck('next screen comes from the right',x('#main')==390 and x('.was')==0 and M.inner_text('#top h1')=='Groceries')
    ck('old one stays where it was scrolled',M.evaluate("document.querySelector('.was').scrollTop")==y and M.evaluate("document.querySelector('.was').inert"))
    M.evaluate("document.getAnimations().forEach(a=>a.currentTime=60)"); half=x('#main'); ck('quick off the mark '+str(half),0<half<200)
    M.evaluate("location.hash='#/'"); M.wait_for_selector('.was.over'); ck('turning back halfway goes on from there',abs(x('.was')-half)<1 and x('#main')<0 and M.locator('.was').count()==1)
    slow(False); rest(); ck('back to the same spot, copies gone',left()==0 and M.evaluate("main.scrollTop")==y)
    M.click('[aria-label=Settings]'); M.wait_for_selector('.was'); ck('box leaves with the screen',M.evaluate("dock.inert&&!dock.hidden")); rest(); ck('box gone',left()==0 and M.evaluate("dock.hidden&&!dock.inert"))
    M.click('[aria-label=Back]'); M.wait_for_selector('.was.over'); M.fill('#box','quick note'); M.press('#box','Enter'); ck('typing works while it turns',live('quick note')==1); rest(); ck('box is back',left()==0 and M.evaluate("!dock.hidden&&!dock.inert"))
    for n in range(4): M.evaluate("n=>location.hash=n%2?'#/':'#/settings'",n); M.wait_for_timeout(40)
    rest(); ck('fast turns end clean',left()==0 and not M.evaluate("dock.hidden||dock.inert") and M.inner_text('#top h1')=='Fergit' and M.evaluate("app.scrollLeft")==0)
    # the quill opens the box, which goes away again once it is empty and left
    shown=lambda:M.evaluate("['box','add','quill'].map(i=>!!$(i).offsetWidth).join()"); shut='false,false,true'; opened='true,true,false'; at=lambda:M.evaluate('document.activeElement.id'); bits=lambda:M.locator('.paper,.pen,.above,.opening').count()
    M.reload(); M.wait_for_selector('.rows'); ck('only the quill at first',shown()==shut and at()!='box')
    slow(True); M.click('#quill'); ck('quill opens the box at once',shown()==opened and at()=='box' and bits()==3); M.keyboard.type('zebra'); ck('typing works while it opens',M.input_value('#box')=='zebra'); slow(False); rest(); ck('opened clean',bits()==0)
    M.click('#top h1'); M.wait_for_timeout(60); ck('text keeps it open',shown()==opened); M.press('#box','Enter'); ck('stays open for the next one',shown()==opened and at()=='box' and live('zebra')==1); rest()
    M.evaluate('main.scrollTop=9999'); last=M.locator('.inbox.row [role=checkbox]').last; said=last.inner_text().split('\n')[0]; last.click(); M.wait_for_timeout(60); ck('the tap that closes it still counts',shown()==shut and live(said)==0); rest(); ck('closed clean',bits()==0)
    M.click('#quill'); M.press('#box','Enter'); M.wait_for_timeout(60); ck('done with nothing typed closes it',shown()==shut)
    M.click('#quill'); M.keyboard.type('zz'); M.keyboard.press('Escape'); ck('escape clears first',shown()==opened and M.input_value('#box')==''); M.keyboard.press('Escape'); ck('then closes',shown()==shut and at()=='quill')
    M.keyboard.type('q'); ck('typing anywhere opens it',shown()==opened and M.input_value('#box')=='q'); M.keyboard.press('Escape'); M.keyboard.press('Escape')
    M.click('.chip:text-is("Groceries")'); ck('a list chip opens it for that list',shown()==opened and M.locator('.chip.on').inner_text()=='Groceries')
    M.evaluate("for(let n=0;n<7;n++)unfold(!isOpen())"); rest(); ck('fast switching ends clean',bits()==0 and shown()==shut)
    M.wait_for_timeout(800); M.evaluate("Object.defineProperty(PopStateEvent.prototype,'hasUAVisualTransition',{get:()=>true})"); M.evaluate("location.hash='#/settings'"); M.wait_for_selector('h1:text-is("Settings")'); ck('a swipe is not moved twice',left()==0)
    # look and motion: follow the device until forced, from the first paint on, and tell other tabs
    for scheme,reduce,mode,motion in(('light','no-preference','Dark','Off'),('dark','reduce','Light','On')):
        cl=b.new_context(**ph,color_scheme=scheme,reduced_motion=reduce); L=cl.new_page(); L.on('pageerror',lambda e:errs.append(str(e))); L.goto(U+'#/settings'); K=cl.new_page(); K.goto(U+'#/settings')
        ck('settings cards '+scheme,L.evaluate("[...document.querySelectorAll('#main > section')].every(s=>s.querySelector('h2 .badge svg').childElementCount) && [...document.querySelectorAll('.part .pick')].every(p=>new Set([...p.children].map(b=>b.offsetTop)).size===1)"))
        now=lambda g:g.evaluate("[getComputedStyle(document.body).backgroundColor==='rgb(14, 23, 21)',getComputedStyle(document.documentElement).colorScheme==='dark',document.querySelector('meta[name=theme-color]').content==='#0E1715',!moves()]")
        pick=lambda g,what,t:g.click('[data-look=%s] >> text="%s"'%(what,t)); on=lambda g:g.locator('[data-look] [aria-pressed=true]').all_inner_texts()
        dark,calm=scheme=='dark',reduce=='reduce'; ck('follows the device '+scheme,now(L)==[dark]*3+[calm] and on(L)==['Same as device']*2)
        pick(L,'mode',mode); pick(L,'motion',motion); ck('forced '+mode+', motion '+motion,now(L)==[not dark]*3+[not calm] and on(L)==[mode,motion])
        till(K,lambda:on(K)==[mode,motion]); L.bring_to_front(); ck('other tab follows',now(K)[:3]==[not dark]*3 and K.evaluate('look.still')==(not calm))
        L.route('**/app.js',lambda r:r.abort()); L.reload(); ck('kept, and there before the app starts',L.evaluate("[document.documentElement.classList.contains('dark'),look.still]")==[not dark,not calm]); L.unroute('**/app.js'); L.reload(); L.wait_for_selector('[data-look]')
        L.click('[aria-label=Back]'); L.click('text="New list"'); ck('sheet motion '+motion,L.evaluate("getComputedStyle(sheet).animationName")==('rise' if motion=='On' else 'none')); L.keyboard.press('Escape'); L.click('[aria-label=Settings]')
        for what in('mode','motion'): pick(L,what,'Same as device')
        ck('back to the device',now(L)==[dark]*3+[calm] and L.evaluate('localStorage.length')==0); L.emulate_media(color_scheme='light' if dark else 'dark'); till(L,lambda:now(L)[:3]==[not dark]*3); ck('device change shows without a reload',True); cl.close()
    # every icon asked for by name is in lucide.js, and nothing in it is unused
    code=open(S+'/app.js').read(); have=set(b.new_page().evaluate("src=>{Function(src)();return Object.keys(LUCIDE)}",open(S+'/lucide.js').read()))
    ck('icons all there '+str([x for x in re.findall(r"(?:\bicon|btnIcon)\('([\w-]+)'",code) if x not in have] or ''),all(x in have for x in re.findall(r"(?:\bicon|btnIcon)\('([\w-]+)'",code)))
    ck('icons all used '+str([x for x in have if "'"+x+"'" not in code] or ''),all("'"+x+"'" in code for x in have))
    ck('icons are drawn',A.locator('svg.i').count()>5 and A.locator('svg.i:not(:has(*))').count()==0)
    # new files on the server reach an open app by themselves, but never in the middle of something
    cu=b.new_context(reduced_motion='reduce',**ph); N=cu.new_page(); N.on('pageerror',lambda e:errs.append(str(e))); N.goto(U); N.wait_for_selector('.rows'); N.evaluate('navigator.serviceWorker.ready.then(()=>1)')
    till(N,lambda:N.evaluate("caches.open('fergit-files').then(c=>c.keys()).then(k=>k.length)")==10 and N.evaluate('!!navigator.serviceWorker.controller'))
    src=open(S+'/app.js').read()
    def ver():
        try: return N.evaluate('window.ver||0')
        except Exception: return 0   # asked just as it was starting again
    def ship(n): open(S+'/app.js','w').write(src+f'\nwindow.ver={n};')
    kept=lambda n:N.evaluate("caches.open('fergit-files').then(c=>c.match('app.js')).then(r=>r.text())").endswith(f'window.ver={n};')
    hide=lambda h:N.evaluate("h=>{Object.defineProperty(document,'hidden',{value:h,configurable:true});document.dispatchEvent(new Event('visibilitychange'))}",h)
    def later(): N.wait_for_timeout(5200); N.evaluate("sessionStorage.removeItem('renewed')")   # past the pause between checks, and between fresh starts
    N.evaluate('window.first=1'); N.wait_for_timeout(300); ck('first visit stays put',N.evaluate('window.first')==1)
    later(); ship(1); N.reload(); N.wait_for_selector('.rows'); till(N,lambda:ver()==1); ck('new files on launch',True)
    later(); N.keyboard.type('half a no'); ship(2); N.evaluate('checkFiles()'); till(N,lambda:kept(2)); N.wait_for_timeout(300)
    ck('typing is not interrupted',ver()==1 and N.input_value('#box')=='half a no'); hide(True); N.wait_for_timeout(300); ck('unfinished note is safe',ver()==1 and N.input_value('#box')=='half a no')
    hide(False); N.press('#box','Enter'); N.evaluate("$('toast').hidden=true"); hide(True); till(N,lambda:ver()==2); N.wait_for_selector('.rows'); ck('switches once out of sight',N.locator('.row:has-text("half a no")').count()==1)
    later(); ship(3); hide(True); hide(False); till(N,lambda:ver()==3); ck('new files on coming back',True)
    later(); os.rename(S+'/app.css',S+'/app.off'); ship(4); N.reload(); N.wait_for_selector('.rows'); N.wait_for_timeout(600); ck('half an upload is left alone',ver()==3 and kept(3)); os.rename(S+'/app.off',S+'/app.css')
    later(); open(S+'/app.js','w').write('('); N.reload(); N.wait_for_timeout(600); later(); N.reload(); N.wait_for_timeout(300); dead=not N.locator('.rows').count()
    later(); ship(6); N.reload(); N.wait_for_timeout(600); N.reload(); N.wait_for_selector('.rows'); ck('a broken release can be replaced',dead and ver()==6)
    cu.set_offline(True); N.reload(); N.wait_for_selector('.rows'); ck('still opens offline',ver()==6); cu.close(); open(S+'/app.js','w').write(src)
    errs=[e for e in errs if not any(x in e for x in ('403','401','INTERNET_DISCONNECTED','Unexpected end of input'))]
    ck('no page errors '+str(errs or ''),not errs)
sys.exit(bool(bad))

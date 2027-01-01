# erzeugt Icons (Pillow) und sw.js mit vollständiger Dateiliste
import os,hashlib,json
from PIL import Image,ImageDraw
def icon(n,mask):
    S=1024;im=Image.new('RGBA',(S,S),(0,0,0,0));d=ImageDraw.Draw(im)
    d.rectangle([0,0,S,S],fill='#12324a') if mask else d.rounded_rectangle([40,40,984,984],200,fill='#12324a')
    k=.72 if mask else 1;p=lambda x,y:(512+(x-512)*k,512+(y-512)*k);w=int(92*k)
    for pts,c in(([(390,290),(200,512),(390,734)],'#2bb3c0'),([(634,290),(824,512),(634,734)],'#2bb3c0'),([(580,250),(444,774)],'#ffb454')):
        q=[p(*a) for a in pts];d.line(q,fill=c,width=w,joint='curve')
        for x,y in q:d.ellipse([x-w/2,y-w/2,x+w/2,y+w/2],fill=c)
    return im.resize((n,n),Image.LANCZOS)
icon(192,0).save('docs/icon-192.png');icon(512,0).save('docs/icon-512.png');icon(512,1).save('docs/icon-mask.png');icon(256,0).save('app.ico',sizes=[(16,16),(32,32),(48,48),(256,256)])
fs=sorted(os.path.relpath(os.path.join(a,f),'docs').replace(os.sep,'/') for a,_,c in os.walk('docs') for f in c if f not in('sw.js','.nojekyll'))
h=hashlib.sha1()
for f in fs:h.update(open('docs/'+f,'rb').read())
open('docs/sw.js','w').write('const V="codewerk-%s",F=%s;\n'%(h.hexdigest()[:10],json.dumps(['./']+[f for f in fs if f!='index.html']))+'''self.addEventListener("install",e=>e.waitUntil(caches.open(V).then(c=>c.addAll(F.map(u=>new Request(u,{cache:"reload"})))).then(()=>skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith("codewerk-")&&x!==V).map(x=>caches.delete(x)))).then(()=>clients.claim())));
// Netz zuerst, damit Updates sofort da sind; ohne Helfer aus dem Cache
self.addEventListener("fetch",e=>{const u=new URL(e.request.url);if(e.request.method!=="GET"||u.origin!==location.origin||u.pathname.includes("/api/"))return;
e.respondWith(fetch(e.request).catch(()=>caches.open(V).then(c=>c.match(e.request.mode==="navigate"?"./":e.request,{ignoreSearch:true})).then(r=>r||Response.error())));});
''')

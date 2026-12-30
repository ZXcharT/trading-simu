const CACHE_NAME = 'trading-simu-v24-quantiles';
const CORE = [
  './assets/share/share-core.js',
  './assets/share/share-core.css',
  './assets/share/tool-share.js',
  './assets/share/tool-share.css',
  './','./index.html','./styles.css','./family.css','./init-theme.js','./manifest.json','./icons/icon-192.png','./icons/icon-512.png',
  './assets/brand/onechart-favicon.svg','./assets/brand/onechart-lockup-horizontal-black.svg','./assets/brand/onechart-lockup-horizontal-white.svg','./assets/brand/onechart-og.png',
  './vendor/echarts.min.js',
  './js/app.mjs','./js/charts.mjs','./js/engine.mjs','./js/quantiles.mjs','./js/random.mjs','./js/kelly-sync.mjs','./js/simulation.worker.mjs'
];

self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE_NAME).then(async cache=>{
    // JS is sufficient offline. A blocked or unavailable Wasm file must
    // not prevent installation of the rest of the app.
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(), 3000);
    const optional = cache.add(new Request('./js/quantiles.wasm', {cache:'reload',signal:controller.signal}))
      .catch(()=>{}).finally(()=>clearTimeout(timeout));
    // A new CacheStorage name does not invalidate the HTTP cache.
    // Refresh the entire shell together, including the module worker.
    const fresh = CORE.map(path => new Request(path, {cache:'reload'}));
    await Promise.all([cache.addAll(fresh),optional]);
    await self.skipWaiting();
  }));
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const names = await caches.keys();
    const old = names.filter(name=>name!==CACHE_NAME && /^(trading-simu-v|one-simu-com-)/.test(name));
    await Promise.all(old.map(name=>caches.delete(name)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch',event=>{
  if(event.request.method!=='GET')return;
  event.respondWith((async()=>{
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(event.request);
    if(cached)return cached;
    const response = await fetch(event.request);
    if(response.ok && new URL(event.request.url).origin===self.location.origin){
      await cache.put(event.request,response.clone()).catch(()=>{});
    }
    return response;
  })());
});

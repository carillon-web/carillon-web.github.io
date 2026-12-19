'use strict';
var base = self.registration.scope;
var prefix = 'carillon-windows-web:' + base + ':';
var name = prefix + '31';
var page = new URL('index.html', base).href;
var chime = new URL('test-chime.mp3', base).href;
var manifest = new URL('manifest.webmanifest', base).href;
var script = new URL('app.js', base).href;
var css = new URL('style.css', base).href;
var files = [page, chime, manifest, script, css].concat(['languages.css','workspace-layout.css','email-layout.css','settings-layout.css','assets/translation-selector.js','schedule.js','overnight.js','icon-192.png','overnight.html','playlist.html','database.html','library-store.js','database.js','schema.sql','sql-asm.js','clock-face.webp','clock.js','calendar.js','operator-tools.js','report.js','email.js','email-setup.js','administration.js','system.html','administration.html','v9-editor.js','song-scroll.js','songs.html','music-relink.js'].map(function(file){return new URL(file,base).href;}));
const languages='ar bg bn cs de el en es fa fi tl fr he hi hr hu id it ja ko pl ps pt ro ru sk sr sv th tr uk ur vi zh-CN zh-TW'.split(' ');
files.push(new URL('schedule-alarm.js',base).href);
for(const code of languages)files.push(new URL('languages/'+code+'.json',base).href);
self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(name).then(function(cache){
    return cache.addAll(files.map(function(url){return new Request(url,{cache:"reload"});}));
  }).then(function(){return self.skipWaiting();}));
});
self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key.indexOf(prefix) === 0 && key !== name; }).map(function (key) { return caches.delete(key); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('message', function (event) {
  if (event.data !== 'check' || !event.ports[0]) return;
  event.waitUntil(caches.open(name).then(function (cache) {
    return Promise.all(files.map(function(url){return cache.match(url);}));
  }).then(function (assets) { event.ports[0].postMessage({songScroll: true, v9Admin: true, systemTabs: true, operator: true, database: true, playlist: true, overnight: true, ready: assets.every(function (item) { return !!item; })}); }));
});
self.addEventListener('fetch', function (event) {
  var req = event.request, url = req.url;
  if (req.method !== 'GET') return;
  if(req.mode==='navigate')url=url.split('?')[0];
  var atHome = req.mode === 'navigate' && (url.split('?')[0] === base || url.split('?')[0] === page);
  if (!atHome && files.indexOf(url) === -1) return;
  event.respondWith(caches.open(name).then(function (cache) {
    return cache.match(atHome ? page : url);
  }).then(function (res) {
    if (!res) return fetch(req);
    var range = req.headers.get('Range');
    if (url !== chime || !range) return res;
    return res.arrayBuffer().then(function (bytes) {
      var match = /^bytes=(\d*)-(\d*)$/.exec(range), last = bytes.byteLength - 1, start, end;
      if (match && match[1]) {
        start = Number(match[1]); end = match[2] ? Math.min(Number(match[2]), last) : last;
      } else if (match && match[2]) {
        start = Math.max(0, bytes.byteLength - Number(match[2])); end = last;
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start > last)
        return new Response(null, {status:416,headers:{'Content-Range':'bytes */' + bytes.byteLength}});
      return new Response(bytes.slice(start,end + 1), {status:206,headers:{
        'Content-Type':'audio/mpeg','Accept-Ranges':'bytes',
        'Content-Range':'bytes ' + start + '-' + end + '/' + bytes.byteLength,
        'Content-Length':String(end - start + 1)
      }});
    });
  }));
});

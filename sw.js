/* ============================================================
   꾸물꾸물 색칠 스튜디오 — Service Worker (v9.1)
   · 앱 껍데기(HTML·manifest·아이콘): 캐시 우선 + 뒤에서 조용히 새 버전 확인
   · 문서(index.html): 캐시 즉시 실행(0.2초 목표) → 온라인일 때 새 내용이면
     캐시 교체 + 열린 페이지에 "새 버전 준비됨" 알림
   · 한자 MP3(/seoyul-media/hanja-audio/*): 이미 캐시에 있으면 캐시에서 즉시(0ms),
     아직 없으면 평소처럼 네트워크로 (응답을 가로채지 않음 → 외부 요청/모의 라우트 그대로 동작)
   · 새 버전 배포 시: sw.js 안 VERSION 이 바뀌면 install → skipWaiting →
     activate 에서 옛 shell 캐시 삭제 → clients.claim (고착 버그 방지)
   ============================================================ */
'use strict';
var VERSION = '9.1.0';
var SHELL_PREFIX = 'seoyul-coloring-shell-v';
var SHELL = SHELL_PREFIX + VERSION;
var HANJA = 'seoyul-hanja-audio-v1';
var HANJA_PATH = '/seoyul-media/hanja-audio/';
var SHELL_FILES = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './icon.svg'];

/* 캐시에 들어 있는 한자 MP3 주소 집합 — fetch 핸들러에서 '동기적으로' 판단하기 위해 메모리에 둔다 */
var HANJA_CACHED = new Set();
function loadHanjaSet() {
  return caches.open(HANJA).then(function (c) { return c.keys(); }).then(function (ks) {
    ks.forEach(function (r) { try { HANJA_CACHED.add(r.url); } catch (e) { /* ignore */ } });
  }).catch(function () { /* ignore */ });
}
loadHanjaSet();

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(SHELL).then(function (c) {
    return Promise.all(SHELL_FILES.map(function (u) {
      // 설치 때는 항상 새 사본(HTTP 캐시 무시)으로 받아 둔다
      return c.add(new Request(u, { cache: 'reload' })).catch(function () { /* 개별 실패는 무시 */ });
    }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) {
      return k.indexOf(SHELL_PREFIX) === 0 && k !== SHELL;
    }).map(function (k) { return caches.delete(k); }));
  }).then(loadHanjaSet).then(function () { return self.clients.claim(); }));
});

self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d.type === 'hanja-cached' && d.url) HANJA_CACHED.add(d.url);
  else if (d.type === 'hanja-cached-list' && d.urls && d.urls.length) d.urls.forEach(function (u) { HANJA_CACHED.add(u); });
  else if (d.type === 'skip-waiting') self.skipWaiting();
  else if (d.type === 'ping' && e.source) e.source.postMessage({ type: 'pong', version: VERSION });
});

function isHanja(url) {
  try { return new URL(url).pathname.indexOf(HANJA_PATH) === 0; } catch (err) { return false; }
}

self.addEventListener('fetch', function (ev) {
  var req = ev.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }

  /* ---- 1) 한자 MP3/인덱스: 캐시에 '이미 있으면'만 캐시에서 응답, 없으면 일반 네트워크로 ---- */
  if (isHanja(req.url)) {
    if (HANJA_CACHED.has(req.url)) {
      ev.respondWith(caches.open(HANJA).then(function (c) {
        return c.match(req.url, { ignoreVary: true }).then(function (hit) {
          return hit || fetch(req);
        });
      }).catch(function () { return fetch(req); }));
    }
    return; // 캐시에 없으면 respondWith 안 함 → 평소처럼 네트워크 요청
  }

  if (url.origin !== self.location.origin) return; // 외부 요청은 건드리지 않음

  /* ---- 2) 문서(HTML): 캐시 즉시 + 뒤에서 새 버전 확인 ---- */
  var isDoc = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  if (isDoc) {
    ev.respondWith(caches.open(SHELL).then(function (c) {
      return c.match('./index.html').then(function (cached) {
        var netP = fetch(req, { cache: 'no-cache' }).then(function (res) {
          if (!res || !res.ok) return res;
          var copy = res.clone();
          c.put('./index.html', copy).catch(function () { /* ignore */ });
          if (cached) {
            Promise.all([res.clone().arrayBuffer(), cached.clone().arrayBuffer()]).then(function (bufs) {
              if (bufs[0].byteLength !== bufs[1].byteLength && self.clients && self.clients.matchAll) {
                self.clients.matchAll({ type: 'window' }).then(function (cs) {
                  cs.forEach(function (cl) { cl.postMessage({ type: 'seoyul-updated', version: VERSION }); });
                });
              }
            }).catch(function () { /* ignore */ });
          }
          return res;
        }).catch(function () { return null; });
        if (cached) { ev.waitUntil(netP); return cached; }
        return netP.then(function (res) { return res || Response.error(); });
      });
    }));
    return;
  }

  /* ---- 3) 같은 주소의 정적 파일(아이콘·manifest 등): 캐시 우선 + 뒤에서 갱신 ---- */
  ev.respondWith(caches.open(SHELL).then(function (c) {
    return c.match(req).then(function (hit) {
      var netP = fetch(req).then(function (res) {
        if (res && res.ok) c.put(req, res.clone()).catch(function () { /* ignore */ });
        return res;
      }).catch(function () { return null; });
      if (hit) { ev.waitUntil(netP); return hit; }
      return netP.then(function (res) { return res || Response.error(); });
    });
  }));
});

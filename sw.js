// 캐시 이름 정의
const CACHE_NAME = 'subnote-v2';

// 서비스 워커 설치
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

// 서비스 워커 활성화
self.addEventListener('activate', (event) => {
  event.waitUntil(clients.claim());
});

// 네트워크 요청 처리 (기본 캐시 패스스루)
// 페이지(index.html) 요청은 브라우저 HTTP 캐시(GitHub Pages는 10분)를 거치지 않고 서버에 새로 확인한다.
// 실내 모델(.glb)·자료(.json)도 같다: 로컬 python http.server는 캐시 시간을 안 줘서 더 오래 예전 것을 쓴다.
// 바뀌지 않았으면 304라 가볍다 (2026-12-12 모델 교체 후 예전 모델이 보였다).
// 그러지 않으면 설치한 앱이 푸시 후에도 한동안 예전 코드·예전 모델로 열린다.
const REVALIDATE_RE = /\.(glb|json)$/i;

// 노선도 확대용 조각(metro-tiles/<버전>/…)은 경로에 버전이 있어 바뀌지 않는다 → 한 번 받으면 저장해 두고 바로 쓴다(오프라인에서도).
// 새 버전 조각을 처음 저장할 때 예전 버전 조각은 지운다 (2026-12-16)
const TILE_CACHE = 'subnote-metro-tiles';
const TILE_RE = /\/metro-tiles\/([^/]+)\//;
let tileVersionChecked = null;
async function tileResponse(req, ver) {
  const cache = await caches.open(TILE_CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    if (tileVersionChecked !== ver) {
      tileVersionChecked = ver;
      for (const k of await cache.keys()) if (!k.url.includes(`/metro-tiles/${ver}/`)) cache.delete(k);
    }
    cache.put(req, res.clone());
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  const ours = url.origin === self.location.origin;
  const tile = ours && req.method === 'GET' && url.pathname.match(TILE_RE);
  if (tile) { event.respondWith(tileResponse(req, tile[1])); return; }
  const fresh = req.mode === 'navigate' ? fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
    : (ours && req.method === 'GET' && REVALIDATE_RE.test(url.pathname)) ? fetch(req, { cache: 'no-cache' })
    : fetch(req);
  event.respondWith(fresh.catch(() => caches.match(req)));
});

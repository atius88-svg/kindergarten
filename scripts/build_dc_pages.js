// 어린이집 기관별 정적 페이지(검색엔진용) d/{id}.html — 앱 상세 화면(index.html의 openDetail)을 그대로 찍어낸다.
//   node scripts/build_dc_pages.js            (저장소 루트, src/build.py 다음에 실행. jsdom 필요: npm install --no-save jsdom)
//   node scripts/build_dc_pages.js --only c11290000170,c11110000013   (몇 곳만 시험)
// 앱 화면을 바꾸면 다음 빌드 때 d/ 페이지도 같이 바뀐다. 화면 CSS는 index.html의 <style>을 d/app.css 한 파일로 빼서 함께 쓴다.
// - 보완 권고(dc_tips.json)·영역별 평가 전문(ev/{id}.json)은 앱이 열 때 받는 것을 미리 채워 넣는다(접힌 상태).
// - 비교함·공유 버튼(자바스크립트 필요)은 '지도에서 주변과 비교하기' 링크로 바꾸고, 반경 1km 가까운 어린이집 목록을 덧붙인다.
// - sitemap.xml: build_pages.py가 쓴 것(첫 화면·k/)에서 d/ 줄만 바꿔 넣는다.
// - 명단에서 빠진 곳의 옛 페이지는 지운다(한꺼번에 20% 넘으면 멈추고 알림, 일부러면 --prune).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://kindermap.kr/';
const DIR = path.join(ROOT, 'd');
const KAKAO_KEY = '0688a80cbe72ae0757d555b93dc48ab9';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const ONLY = arg('--only') ? new Set(arg('--only').split(',')) : null;

const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const DC = JSON.parse(fs.readFileSync(path.join(ROOT, 'dc.json'), 'utf8'));
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- 앱을 가짜 지도로 띄움 ----------
function readLocal(u) {
  const p = String(u).replace(/^https?:\/\/[^/]+\//, '').replace(/^\.?\//, '').split(/[?#]/)[0];
  const f = path.join(ROOT, decodeURIComponent(p));
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}
const dom = new JSDOM(html, {
  url: 'https://kindermap.kr/', runScripts: 'dangerously', pretendToBeVisual: true,
  beforeParse(w) {
    w.localStorage.setItem('kg-mode', 'dc');
    const LL = function (a, b) { this.getLat = () => a; this.getLng = () => b; };
    const B = () => ({ getSouthWest: () => new LL(36.8, 126.3), getNorthEast: () => new LL(38.4, 127.9) });
    const Ov = function (o) { this.setMap = () => {}; this.getMap = () => null; this.setPosition = () => {}; this.setZIndex = () => {}; this.setContent = () => {}; this.getPosition = () => o.position; this.getContent = () => o.content; };
    const Map = function () { Object.assign(this, { setCenter() {}, getCenter: () => new LL(37.56, 126.97), setLevel() {}, getLevel: () => 5, panTo() {}, relayout() {}, setBounds() {}, addControl() {}, setDraggable() {}, setZoomable() {}, getBounds: B }); };
    w.kakao = { maps: { load: (f) => f(), LatLng: LL, Map, CustomOverlay: Ov, Marker: function () { this.setMap = () => {}; }, ZoomControl: function () {}, ControlPosition: {},
      Circle: function () { Object.assign(this, { setMap() {}, setPosition() {}, setRadius() {}, setOptions() {}, getBounds: B }); },
      LatLngBounds: function () { this.extend = () => {}; }, event: { addListener: () => {} },
      services: { Status: { OK: 'OK' }, Places: function () {}, Geocoder: function () { this.addressSearch = (q, cb) => cb([], 'ZERO_RESULT'); } } } };
    w.fetch = (u) => { const t = readLocal(u); return Promise.resolve(t == null ? { ok: false, status: 404, json: () => Promise.reject(new Error('404')) } : { ok: true, status: 200, json: () => Promise.resolve(JSON.parse(t)), text: () => Promise.resolve(t) }); };
    w.matchMedia = (q) => ({ matches: /reduce/.test(q), addListener() {}, addEventListener() {} });  // 움직임 줄이기 → 숫자 올라가는 효과 없이 바로 최종값
    w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
    w.navigator.geolocation = undefined;
  },
});
const w = dom.window;
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------- 페이지 ----------
const R = DC.rows.map((r) => Object.fromEntries(DC.cols.map((c, i) => [c, r[i]])));
const FIX = new Set((DC.fix || []).map(([i]) => i));
const GRID = new Map();
for (const o of R) if (o.위도 && o.경도 && !FIX.has(o.id)) { const k = `${Math.floor(o.위도 * 100)},${Math.floor(o.경도 * 100)}`; (GRID.get(k) || GRID.set(k, []).get(k)).push(o); }
const dist = (a, b) => { const p = Math.PI / 180, h = Math.sin((b.위도 - a.위도) * p / 2) ** 2 + Math.cos(a.위도 * p) * Math.cos(b.위도 * p) * Math.sin((b.경도 - a.경도) * p / 2) ** 2; return 12742000 * Math.asin(Math.sqrt(h)); };
function nearby(r, n = 5) {
  if (!r.위도 || FIX.has(r.id)) return [];
  const y = Math.floor(r.위도 * 100), x = Math.floor(r.경도 * 100), v = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const o of GRID.get(`${y + dy},${x + dx}`) || []) if (o.id !== r.id) { const d = dist(r, o); if (d <= 1000) v.push([d, o]); }
  return v.sort((a, b) => a[0] - b[0] || (a[1].id < b[1].id ? -1 : 1)).slice(0, n);
}
const gg = (r) => (r.주소 || '').startsWith('경기');
const kind = (r) => ({ 국공립: '국공립', 민간: '민간', 가정: '가정' }[r.유형] || r.설립유형 || '직장·법인');

function lead(r) {
  const L = [`${r.구}에 있는 ${kind(r)} 어린이집이에요.`];
  if (r.정원) L.push(`정원 ${r.정원}명 중 ${r.원아수}명이 다녀요.`);
  if (r.대기) L.push(r.대기[7] ? `입소를 기다리는 아이가 ${r.대기[7]}명이에요.` : '지금 입소를 기다리는 아이가 없어요.');
  if (r.평가완료 && r.평가연월) L.push(r.평가보완 === 0 ? `${r.평가연월} 평가에서 보완 권고가 없었어요.` : r.평가보완 ? `${r.평가연월} 평가에서 보완 권고가 ${r.평가보완}건 있었어요.` : `${r.평가연월}에 평가를 받았어요.`);
  if (r.연장반) L.push(`저녁 7시 반 이후 연장보육반 ${r.연장반}개를 운영해요.`);
  return L.join(' ');
}

async function body(r) {
  const b = w.document.getElementById('d-body');
  w.location.hash = 'k' + r.id;
  w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  for (let i = 0; i < 4 && !b.querySelector('.dcards'); i++) await tick();
  if (w.document.getElementById('d-title').textContent !== r.유치원명) throw new Error('상세가 안 열림');
  for (const det of b.querySelectorAll('details[data-full]')) await w.eval('loadEvFull')(det);  // 영역별 평가 전문을 미리 채움(접힌 채로)
  for (let i = 0; i < 3; i++) await tick();  // 보완 권고(dc_tips.json)
  const c = b.cloneNode(true);
  c.querySelectorAll('.d-sub span').forEach((s) => { if (/기준 위치/.test(s.textContent)) s.remove(); });
  const act = c.querySelector('.actions');
  if (act) act.outerHTML = `<a class="dcta" href="../#k${r.id}">지도에서 주변 어린이집과 비교하기</a>`;
  const near = nearby(r);
  if (near.length) {
    const wv = (o) => o.대기 ? `대기 ${o.대기[7]}명` : '';
    const rows = near.map(([d, o]) => `<a class="crow nr" href="${o.id}.html"><div class="ck"><div><span class="k">${esc(o.유치원명)}</span><span class="sub">${Math.round(d / 10) * 10}m · ${esc(kind(o))} · ${o.원아수}/${o.정원}명</span></div></div><div class="cv"><span class="pl">${wv(o)}</span></div></a>`).join('');
    const ul = c.querySelector('.facts');
    (ul || c).insertAdjacentHTML(ul ? 'beforebegin' : 'beforeend', `<div class="ccard"><div class="ct">가까운 어린이집 (반경 1km)</div>${rows}</div>`);
  }
  return c.innerHTML;
}

function page(r, inner, css_v) {
  const title = `${r.유치원명} 입소 대기·평가·정원 | ${r.구} 어린이집 | 킨더맵`;
  const desc = lead(r).slice(0, 150);
  const ld = { '@context': 'https://schema.org', '@type': 'ChildCare', name: r.유치원명,
    address: { '@type': 'PostalAddress', addressRegion: gg(r) ? '경기도' : '서울특별시', addressLocality: r.구, addressCountry: 'KR', ...(r.주소 ? { streetAddress: r.주소 } : {}) },
    ...(r.위도 && !FIX.has(r.id) ? { geo: { '@type': 'GeoCoordinates', latitude: r.위도, longitude: r.경도 } } : {}), ...(r.전화 ? { telephone: r.전화 } : {}) };
  const q = encodeURIComponent(`${r.유치원명},${r.위도},${r.경도}`);
  const map = r.위도 && !FIX.has(r.id)
    ? `<div class="ccard dmap"><div id="map"></div><div class="mlinks"><a href="https://map.kakao.com/link/map/${q}">카카오맵에서 보기</a> · <a href="https://map.kakao.com/link/to/${q}">길찾기</a></div></div>
<script src="https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KAKAO_KEY}&autoload=false"></script>
<script>kakao.maps.load(function(){var p=new kakao.maps.LatLng(${r.위도},${r.경도});new kakao.maps.StaticMap(document.getElementById("map"),{center:p,level:3,marker:{position:p}})})</script>`
    : r.주소 ? `<div class="ccard dmap"><div class="mlinks"><a href="https://map.kakao.com/?q=${encodeURIComponent(r.주소)}">카카오맵에서 주소 찾기</a></div></div>` : '';
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${SITE}d/${r.id}.html">
<meta property="og:type" content="website">
<meta property="og:site_name" content="킨더맵">
<meta property="og:title" content="${esc(r.유치원명)} · ${esc(r.구)} 어린이집 입소 대기·평가">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${SITE}d/${r.id}.html">
<meta property="og:image" content="${SITE}og-dc.png?v=${OG_V}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="../favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="../apple-touch-icon.png">
<link href="https://fonts.googleapis.com/css2?family=Jua&display=swap" rel="stylesheet">
<link rel="stylesheet" href="app.css?v=${css_v}">
<!-- 방문 통계: Google 애널리틱스 4 (킨더맵 웹 스트림) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-Q93M007YBJ"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-Q93M007YBJ');</script>
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head><body data-mode="dc"><div class="sheet dpage"><div class="panel">
<div class="bar"><a class="iconbtn" href="../dc/" aria-label="킨더맵 지도로 가기">${w.eval('ICON.back')}</a><div class="tt"><a class="svc" href="../dc/"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M5 19 20 6l15 13" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 17v17h22V17" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><circle cx="20" cy="25" r="3.5" fill="currentColor"/></svg><span class="nm">킨더맵</span><span>서울·경기 어린이집 비교 지도</span></a><h1>${esc(r.유치원명)}</h1></div></div>
<div class="body">
<p class="dlead">${esc(lead(r))}</p>
${inner}
${map}
</div></div></div></body></html>
`;
}

const OG_V = crypto.createHash('md5').update(fs.readFileSync(path.join(ROOT, 'og-dc.png'))).digest('hex').slice(0, 8);

(async () => {
  for (let i = 0; i < 50 && !w.document.querySelector('#map'); i++) await tick();
  await w.eval('loadDC()');
  await w.eval('start()');
  await tick();
  // CSS: 앱 <style> 그대로 + 정적 페이지용 덧칠
  const css = [...w.document.querySelectorAll('style')].map((s) => s.textContent).join('\n') + `
/* ---- d/ 정적 페이지(scripts/build_dc_pages.js) ---- */
html, body { height: auto; } body { display: block; }
.sheet.dpage { position: static; display: block; background: var(--bg); inset: auto; z-index: auto; }
.sheet.dpage .panel { margin: 0 auto; height: auto; min-height: 100vh; overflow: visible; animation: none; }
.sheet.dpage .bar h1 { margin: 0; font-family: "Jua", -apple-system, "Apple SD Gothic Neo", sans-serif; font-weight: 400; font-size: 20px; line-height: 1.25; color: #fff; }
.sheet.dpage .bar a { text-decoration: none; }
.dlead { margin: 0; padding: 12px 14px; border-radius: 14px; background: var(--bg); font-size: 14px; }
.dcta { display: flex; align-items: center; justify-content: center; height: 52px; border-radius: 14px; background: var(--brand); color: #fff; font-size: 15px; font-weight: 600; text-decoration: none; }
a.crow.nr { color: inherit; text-decoration: none; } a.crow.nr .k { color: var(--fg); font-weight: 500; text-decoration: underline; text-decoration-color: var(--line); }
.dmap #map { height: 200px; border-radius: 10px; background: #e6ece8; }
.dmap .mlinks { margin-top: 8px; font-size: 13px; } .dmap .mlinks a { color: var(--brand); }
`;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'app.css'), css);
  const css_v = crypto.createHash('md5').update(css).digest('hex').slice(0, 8);

  const sel = ONLY ? R.filter((r) => ONLY.has(r.id)) : R;
  const fail = [];
  const t0 = Date.now();
  for (const r of sel) {
    try {
      fs.writeFileSync(path.join(DIR, `${r.id}.html`), page(r, await body(r), css_v));
    } catch (e) { fail.push(r.id); console.error(`  페이지 오류 ${r.id} ${r.유치원명} (예전 파일 유지): ${e.message}`); }
  }
  console.log(`${sel.length - fail.length} pages -> d/ (${((Date.now() - t0) / 1000).toFixed(0)}초)${fail.length ? ` (오류 ${fail.length}곳: ${fail.slice(0, 10)})` : ''}`);
  if (!ONLY) {
    const keep = new Set(sel.map((r) => `${r.id}.html`));
    const stale = fs.readdirSync(DIR).filter((f) => f.endsWith('.html') && !keep.has(f)).sort();
    if (stale.length && (stale.length <= Math.max(10, sel.length * 0.2) || process.argv.includes('--prune'))) {
      stale.forEach((f) => fs.unlinkSync(path.join(DIR, f)));
      console.log(`명단에서 빠진 옛 페이지 ${stale.length}개 지움: ${stale.slice(0, 10)}`);
    } else if (stale.length) { console.error(`명단에서 빠진 옛 페이지가 ${stale.length}개라 지우지 않음(데이터 이상일 수 있음). 일부러 줄였으면 --prune`); fail.push('stale'); }
    const sm = path.join(ROOT, 'sitemap.xml');
    if (fs.existsSync(sm)) {
      const today = new Date().toISOString().slice(0, 10);
      const have = new Set(fs.readdirSync(DIR));
      const lines = fs.readFileSync(sm, 'utf8').split('\n').filter((l) => l.includes('<url>') && !l.includes(`${SITE}d/`))
        .concat(sel.filter((r) => have.has(`${r.id}.html`)).map((r) => `<url><loc>${SITE}d/${r.id}.html</loc><lastmod>${today}</lastmod></url>`));
      fs.writeFileSync(sm, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${lines.join('\n')}\n</urlset>\n`);
      console.log('sitemap.xml', lines.length, '주소');
    }
  }
  w.close();
  process.exit(fail.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

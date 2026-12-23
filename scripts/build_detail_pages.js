// 기관별 정적 페이지(검색엔진용) — 앱 상세 화면(index.html의 openDetail)을 그대로 찍어낸다.
//   유치원 k/{id}.html(운영 중인 곳), 어린이집 d/{id}.html
//   node scripts/build_detail_pages.js                 (저장소 루트, src/build.py 다음에 실행. jsdom 필요: npm install --no-save jsdom@26)
//   node scripts/build_detail_pages.js --only 769,c11290000170   (몇 곳만 시험, sitemap·옛 페이지 정리는 안 함)
// 앱 화면을 바꾸면 다음 빌드 때 이 페이지들도 같이 바뀐다. 화면 CSS는 index.html의 <style>을 k/app.css·d/app.css로 빼서 같이 쓴다.
// - 앱이 상세를 열 때 따로 받는 것(어린이집 보완 권고·영역별 평가 전문, 유치원 특성화 프로그램)은 미리 채워 넣는다.
// - 비교함·공유 버튼(자바스크립트 필요)은 '지도에서 주변과 비교하기' 링크로 바꾸고, 반경 1km 가까운 곳 목록과 카카오 정적 지도를 덧붙인다.
// - sitemap.xml: 첫 화면 + k/ + d/ 를 새로 쓴다.
//   → 이 스크립트 다음에 node scripts/build_area_pages.js 를 실행해야 지역 목록 링크와 area/ 주소가 다시 붙는다.
// - 대상에서 빠진 곳의 옛 페이지는 지운다(한꺼번에 20% 넘으면 멈추고 알림, 일부러면 --prune).
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { JSDOM } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://kindermap.kr/';
const KAKAO_KEY = '0688a80cbe72ae0757d555b93dc48ab9';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const ONLY = arg('--only') ? new Set(arg('--only').split(',')) : null;
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex').slice(0, 8);
const tick = () => new Promise((r) => setTimeout(r, 0));
const won = (n) => n >= 10000 ? `${Math.round(n / 1000) / 10}만원` : `${n.toLocaleString()}원`;

// ---------- 앱을 가짜 지도로 띄움(mode: 'kg' 유치원 / 'dc' 어린이집) ----------
function readLocal(u) {
  const p = String(u).replace(/^https?:\/\/[^/]+\//, '').replace(/^\.?\//, '').split(/[?#]/)[0];
  const f = path.join(ROOT, decodeURIComponent(p));
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
}
async function openApp(mode) {
  const w = new JSDOM(html, {
    url: 'https://kindermap.kr/', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w) {
      w.localStorage.setItem('kg-mode', mode);
      const LL = function (a, b) { this.getLat = () => a; this.getLng = () => b; };
      const B = () => ({ getSouthWest: () => new LL(36.8, 126.3), getNorthEast: () => new LL(38.4, 127.9) });
      const Ov = function (o) { this.setMap = () => {}; this.getMap = () => null; this.setPosition = () => {}; this.setZIndex = () => {}; this.setContent = () => {}; this.getPosition = () => o.position; this.getContent = () => o.content; };
      const Map = function () { Object.assign(this, { setCenter() {}, getCenter: () => new LL(37.56, 126.97), setLevel() {}, getLevel: () => 5, panTo() {}, relayout() {}, setBounds() {}, addControl() {}, setDraggable() {}, setZoomable() {}, getBounds: B }); };
      w.kakao = { maps: { load: (f) => f(), LatLng: LL, Map, CustomOverlay: Ov, Marker: function () { this.setMap = () => {}; }, ZoomControl: function () {}, ControlPosition: {},
        Circle: function () { Object.assign(this, { setMap() {}, setPosition() {}, setRadius() {}, setOptions() {}, getBounds: B }); },
        LatLngBounds: function () { this.extend = () => {}; }, event: { addListener: () => {} },
        services: { Status: { OK: 'OK' }, Places: function () {}, Geocoder: function () { this.addressSearch = (q, cb) => cb([], 'ZERO_RESULT'); } } } };
      w.fetch = (u) => { const t = readLocal(u); return Promise.resolve(t == null ? { ok: false, status: 404, json: () => Promise.reject(new Error('404')) } : { ok: true, status: 200, json: () => Promise.resolve(JSON.parse(t)), text: () => Promise.resolve(t) }); };
      w.matchMedia = (q) => ({ matches: /reduce/.test(q), addListener() {}, addEventListener() {} });  // 움직임 줄이기 → 숫자 올라가는 효과 없이 최종값
      w.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
      w.navigator.geolocation = undefined;
    },
  }).window;
  if (mode === 'dc') await w.eval('loadDC()');
  await w.eval('start()');
  await tick();
  return w;
}

// ---------- 가까운 곳(반경 1km, 0.01도 칸) ----------
const dist = (a, b) => { const p = Math.PI / 180, h = Math.sin((b.위도 - a.위도) * p / 2) ** 2 + Math.cos(a.위도 * p) * Math.cos(b.위도 * p) * Math.sin((b.경도 - a.경도) * p / 2) ** 2; return 12742000 * Math.asin(Math.sqrt(h)); };
function nearFinder(rows, fix) {
  const G = new Map();
  for (const o of rows) if (o.위도 && o.경도 && !fix.has(String(o.id))) { const k = `${Math.floor(o.위도 * 100)},${Math.floor(o.경도 * 100)}`; (G.get(k) || G.set(k, []).get(k)).push(o); }
  return (r, n = 5) => {
    if (!r.위도 || fix.has(String(r.id))) return [];
    const y = Math.floor(r.위도 * 100), x = Math.floor(r.경도 * 100), v = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const o of G.get(`${y + dy},${x + dx}`) || []) if (o.id !== r.id) { const d = dist(r, o); if (d <= 1000) v.push([d, o]); }
    return v.sort((a, b) => a[0] - b[0] || (String(a[1].id) < String(b[1].id) ? -1 : 1)).slice(0, n);
  };
}

// ---------- 유치원·어린이집별 다른 부분 ----------
const KINDS = {
  kg: {
    dir: 'k', og: 'og.png', noun: '유치원', home: '../', ld: 'Preschool',
    rows: (w) => w.eval('ROWS').filter((r) => r.상태 == null),  // 운영 중인 곳만(예전 build_pages.py와 같음)
    fix: (w) => new Set((w.eval('RAW.fix') || []).map(([i]) => String(i))),
    gg: (r) => r.시도 === 41,
    addr: (w, r) => { const d = w.eval('DET')[r.id]; const a = d && d[0]; return a ? (a.startsWith('경기') ? a : `서울특별시 ${a}`) : ''; },
    tel: (w, r) => { const d = w.eval('DET')[r.id]; return (d && d[1]) || ''; },
    kind: (r) => (r.유형 === '국공립' ? '국공립' : '사립'),
    title: (r) => `${r.유치원명} 원비·정원·내년 빈자리 | ${r.구} 유치원 | 킨더맵`,
    ogt: (r) => `${r.유치원명} · ${r.구} 유치원 원비·정원·내년 빈자리`,
    lead(w, r) {
      const L = [`${r.구}에 있는 ${this.kind(r)} 유치원이에요.`];
      if (r.원아수 != null) L.push(r.학급당원아 != null ? `올해 ${r.원아수}명이 다니고 한 반 평균은 ${Math.round(r.학급당원아)}명이에요.` : `올해 ${r.원아수}명이 다녀요.`);
      return L.join(' ');
    },
    nearSub(w, o, d) { const c = w.eval('COST')[o.id], t = c && c[2] != null ? c[2] + (c[5] || 0) : null; return [`${Math.round(d / 10) * 10}m · ${this.kind(o)} · ${o.원아수 ?? '-'}명`, t == null ? '' : `만5세 ${t === 0 ? '0원' : won(t)}`]; },
    src: '출처: 유치원알리미 정보공시, 유보통합포털 모집요강.',
  },
  dc: {
    dir: 'd', og: 'og-dc.png', noun: '어린이집', home: '../dc/', ld: 'ChildCare',
    rows: (w) => w.eval('DROWS'),
    fix: (w) => new Set((w.eval('DC_FIX') || []).map(([i]) => String(i))),
    gg: (r) => (r.주소 || '').startsWith('경기'),
    addr: (w, r) => r.주소 || '',
    tel: (w, r) => r.전화 || '',
    kind: (r) => ({ 국공립: '국공립', 민간: '민간', 가정: '가정' }[r.유형] || r.설립유형 || '직장·법인'),
    title: (r) => `${r.유치원명} 입소 대기·평가·정원 | ${r.구} 어린이집 | 킨더맵`,
    ogt: (r) => `${r.유치원명} · ${r.구} 어린이집 입소 대기·평가`,
    lead(w, r) {
      const L = [`${r.구}에 있는 ${this.kind(r)} 어린이집이에요.`];
      if (r.정원) L.push(`정원 ${r.정원}명 중 ${r.원아수}명이 다녀요.`);
      if (r.대기) L.push(r.대기[7] ? `입소를 기다리는 아이가 ${r.대기[7]}명이에요.` : '지금 입소를 기다리는 아이가 없어요.');
      if (r.평가완료 && r.평가연월) L.push(r.평가보완 === 0 ? `${r.평가연월} 평가에서 보완 권고가 없었어요.` : r.평가보완 ? `${r.평가연월} 평가에서 보완 권고가 ${r.평가보완}건 있었어요.` : `${r.평가연월}에 평가를 받았어요.`);
      if (r.연장반) L.push(`오후 4시~7시 반 연장보육반 ${r.연장반}개를 운영해요.`);
      return L.join(' ');
    },
    nearSub(w, o, d) { return [`${Math.round(d / 10) * 10}m · ${this.kind(o)} · ${o.원아수}/${o.정원}명`, o.대기 ? `대기 ${o.대기[7]}명` : '']; },
    src: '출처: 어린이집정보공개포털(보육통합정보시스템) OPEN API·기관별 공개 화면·평가결과서.',
  },
};

async function body(w, K, r, near) {
  const b = w.document.getElementById('d-body');
  w.location.hash = 'k' + r.id;
  w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  for (let i = 0; i < 4 && !b.querySelector('.dcards'); i++) await tick();
  if (w.document.getElementById('d-title').textContent !== r.유치원명) throw new Error('상세가 안 열림');
  for (const det of b.querySelectorAll('details[data-full]')) await w.eval('loadEvFull')(det);  // 어린이집 영역별 평가 전문(접힌 채로)
  for (let i = 0; i < 3; i++) await tick();  // 보완 권고·특성화 프로그램
  const c = b.cloneNode(true);
  c.querySelectorAll('.d-sub span').forEach((s) => { if (/기준 위치/.test(s.textContent)) s.remove(); });
  const act = c.querySelector('.actions');
  if (act) act.outerHTML = `<a class="dcta" href="../#k${r.id}">지도에서 주변 ${K.noun}과 비교하기</a>`;
  if (near.length) {
    const rows = near.map(([d, o]) => { const [sub, p] = K.nearSub(w, o, d); return `<a class="crow nr" href="${o.id}.html"><div class="ck"><div><span class="k">${esc(o.유치원명)}</span><span class="sub">${esc(sub)}</span></div></div><div class="cv">${p ? `<span class="pl">${esc(p)}</span>` : ''}</div></a>`; }).join('');
    const ul = c.querySelector('.facts');
    (ul || c).insertAdjacentHTML(ul ? 'beforebegin' : 'beforeend', `<div class="ccard"><div class="ct">가까운 ${K.noun} (반경 1km)</div>${rows}</div>`);
  }
  return c.innerHTML;
}

function page(w, K, r, inner, v, fix) {
  const addr = K.addr(w, r), tel = K.tel(w, r), lead = K.lead(w, r), desc = lead.slice(0, 150), url = `${SITE}${K.dir}/${r.id}.html`;
  const good = r.위도 && !fix.has(String(r.id));
  const ld = { '@context': 'https://schema.org', '@type': K.ld, name: r.유치원명,
    address: { '@type': 'PostalAddress', addressRegion: K.gg(r) ? '경기도' : '서울특별시', addressLocality: r.구, addressCountry: 'KR', ...(addr ? { streetAddress: addr } : {}) },
    ...(good ? { geo: { '@type': 'GeoCoordinates', latitude: r.위도, longitude: r.경도 } } : {}), ...(tel ? { telephone: tel } : {}) };
  const q = encodeURIComponent(`${r.유치원명},${r.위도},${r.경도}`);
  const map = good
    ? `<div class="ccard dmap"><div id="map"></div><div class="mlinks"><a href="https://map.kakao.com/link/map/${q}">카카오맵에서 보기</a> · <a href="https://map.kakao.com/link/to/${q}">길찾기</a></div></div>
<script src="https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KAKAO_KEY}&autoload=false"></script>
<script>kakao.maps.load(function(){var p=new kakao.maps.LatLng(${r.위도},${r.경도});new kakao.maps.StaticMap(document.getElementById("map"),{center:p,level:3,marker:{position:p}})})</script>`
    : addr ? `<div class="ccard dmap"><div class="mlinks"><a href="https://map.kakao.com/?q=${encodeURIComponent(addr)}">카카오맵에서 주소 찾기</a></div></div>` : '';
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(K.title(r))}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="킨더맵">
<meta property="og:title" content="${esc(K.ogt(r))}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE}${K.og}?v=${v.og}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="../favicon.svg" type="image/svg+xml"><link rel="apple-touch-icon" href="../apple-touch-icon.png">
<link href="https://fonts.googleapis.com/css2?family=Jua&display=swap" rel="stylesheet">
<link rel="stylesheet" href="app.css?v=${v.css}">
<!-- 방문 통계: Google 애널리틱스 4 (킨더맵 웹 스트림) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-Q93M007YBJ"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-Q93M007YBJ');</script>
<script type="application/ld+json">${JSON.stringify(ld)}</script>
</head><body data-mode="${K === KINDS.dc ? 'dc' : 'kg'}"><div class="sheet dpage"><div class="panel">
<div class="bar"><a class="iconbtn" href="${K.home}" aria-label="킨더맵 지도로 가기">${w.eval('ICON.back')}</a><div class="tt"><a class="svc" href="${K.home}"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M5 19 20 6l15 13" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 17v17h22V17" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><circle cx="20" cy="25" r="3.5" fill="currentColor"/></svg><span class="nm">킨더맵</span><span>서울·경기 ${K.noun} 비교 지도</span></a><h1>${esc(r.유치원명)}</h1></div></div>
<div class="body">
<p class="dlead">${esc(lead)}</p>
${inner}
${map}
</div></div></div></body></html>
`;
}

const EXTRA_CSS = `
/* ---- 기관별 정적 페이지 k/·d/ (scripts/build_detail_pages.js) ---- */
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

async function build(mode) {
  const K = KINDS[mode], w = await openApp(mode), DIR = path.join(ROOT, K.dir);
  const rows = K.rows(w), fix = K.fix(w), near = nearFinder(rows, fix);
  const css = [...w.document.querySelectorAll('style')].map((s) => s.textContent).join('\n') + EXTRA_CSS;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, 'app.css'), css);
  const v = { css: md5(css), og: md5(fs.readFileSync(path.join(ROOT, K.og))) };
  const sel = ONLY ? rows.filter((r) => ONLY.has(String(r.id))) : rows;
  const fail = [], t0 = Date.now();
  for (const r of sel) {
    try { fs.writeFileSync(path.join(DIR, `${r.id}.html`), page(w, K, r, await body(w, K, r, near(r)), v, fix)); }
    catch (e) { fail.push(r.id); console.error(`  페이지 오류 ${r.id} ${r.유치원명} (예전 파일 유지): ${e.message}`); }
  }
  console.log(`${sel.length - fail.length} pages -> ${K.dir}/ (${((Date.now() - t0) / 1000).toFixed(0)}초)${fail.length ? ` (오류 ${fail.length}곳: ${fail.slice(0, 10)})` : ''}`);
  if (!ONLY) {
    const keep = new Set(sel.map((r) => `${r.id}.html`));
    const stale = fs.readdirSync(DIR).filter((f) => f.endsWith('.html') && !keep.has(f)).sort();
    if (stale.length && (stale.length <= Math.max(10, sel.length * 0.2) || process.argv.includes('--prune'))) {
      stale.forEach((f) => fs.unlinkSync(path.join(DIR, f)));
      console.log(`대상에서 빠진 옛 페이지 ${stale.length}개 지움: ${stale.slice(0, 10)}`);
    } else if (stale.length) { console.error(`대상에서 빠진 옛 페이지가 ${stale.length}개라 지우지 않음(데이터 이상일 수 있음). 일부러 줄였으면 --prune`); fail.push('stale'); }
  }
  w.close();
  return { fail, urls: fs.readdirSync(DIR).filter((f) => f.endsWith('.html')).sort().map((f) => `${SITE}${K.dir}/${f}`) };
}

(async () => {
  const pick = ONLY ? ['kg', 'dc'].filter((m) => [...ONLY].some((id) => (id[0] === 'c') === (m === 'dc'))) : ['kg', 'dc'];
  const res = [];
  for (const m of pick) res.push(await build(m));
  const fail = res.flatMap((x) => x.fail);
  if (!ONLY) {
    const today = new Date().toISOString().slice(0, 10);
    const urls = [SITE, ...res.flatMap((x) => x.urls)];
    fs.writeFileSync(path.join(ROOT, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `<url><loc>${u}</loc><lastmod>${today}</lastmod></url>`).join('\n')}\n</urlset>\n`);
    console.log('sitemap.xml', urls.length, '주소');
  }
  process.exit(fail.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

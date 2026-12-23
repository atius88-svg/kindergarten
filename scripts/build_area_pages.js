// 지역별 목록 페이지(검색엔진용) — 구·시·군마다 유치원·어린이집 전체 목록을 만든다.
//   node scripts/build_area_pages.js     (저장소 루트, scripts/build_detail_pages.js 다음에 실행. 설치할 것 없음)
// 하는 일
// - k/*.html·d/*.html 에서 이름·지역·첫 설명을 읽어 area/k/{지역}.html, area/d/{지역}.html, area/index.html 을 쓴다.
// - 기관 페이지마다 첫 설명 아래에 '{지역} 유치원(어린이집) 전체 보기' 링크를 넣는다(이미 있으면 바꿔 쓴다).
// - sitemap.xml 에 area/ 주소를 더한다(build_detail_pages.js가 sitemap을 새로 쓰므로 그다음에 실행).
// 처음 화면 → area/ → 지역 목록 → 기관 페이지로 링크가 이어져서, 구글이 sitemap에만 있던 페이지도 따라 들어온다.
const fs = require('fs'), path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE = 'https://kindermap.kr/';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const unesc = (s) => String(s).replace(/&(amp|lt|gt|quot);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"' }[c]));
const slug = (g) => g.replace(/\s+/g, '-');
const href = (g) => encodeURIComponent(slug(g)) + '.html';
const isSeoul = (g) => /구$/.test(g) && !/\s/.test(g);  // 경기는 '성남 분당구'처럼 시 이름이 붙거나 시·군으로 끝남

const KINDS = {
  k: { noun: '유치원', mode: 'kg', what: '원비·정원·내년 빈자리', obj: '를', home: '../../' },
  d: { noun: '어린이집', mode: 'dc', what: '입소 대기·평가·정원', obj: '을', home: '../../dc/' },
};
const MARK_A = '<!--area-->', MARK_B = '<!--/area-->';

// ---------- 기관 페이지 읽기 ----------
function readKind(dir, K) {
  const D = path.join(ROOT, dir), rows = [];
  for (const f of fs.readdirSync(D).filter((x) => x.endsWith('.html'))) {
    const t = fs.readFileSync(path.join(D, f), 'utf8');
    const m = t.match(new RegExp(`<h1>([^<]*)</h1>`)), g = t.match(new RegExp(`<title>[^<]*\\| ([^|<]+) ${K.noun} \\| 킨더맵</title>`));
    const lead = (t.match(/<p class="dlead">([^<]*)<\/p>/) || [])[1] || '';
    if (!m || !g) { console.error(`  읽지 못함 ${dir}/${f}`); continue; }
    rows.push({ f, name: unesc(m[1]), gu: unesc(g[1].trim()), lead: unesc(lead), text: t });
  }
  return rows;
}

// 첫 설명에서 '{지역}에 있는 '를 떼고 짧게
const sub = (r) => { const s = r.lead.replace(/^.*?에 있는 /, ''); return s.length > 80 ? s.slice(0, 78) + '…' : s; };

// ---------- 페이지 틀(기관 페이지와 같은 CSS) ----------
function shell({ title, desc, url, h1, css, home, noun, body, mode }) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="킨더맵">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}">
<link rel="icon" href="${home}favicon.svg" type="image/svg+xml">
<link href="https://fonts.googleapis.com/css2?family=Jua&display=swap" rel="stylesheet">
<link rel="stylesheet" href="${css}">
<!-- 방문 통계: Google 애널리틱스 4 (킨더맵 웹 스트림) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-Q93M007YBJ"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','G-Q93M007YBJ');</script>
<style>.alist a.crow.nr{color:inherit;text-decoration:none}.alist .k{color:var(--fg);font-weight:500;text-decoration:underline;text-decoration-color:var(--line)}.agrid{display:flex;flex-wrap:wrap;gap:6px 12px;font-size:14px}.agrid a{color:var(--brand)}.aswitch{font-size:13px}.aswitch a{color:var(--brand)}</style>
</head><body data-mode="${mode}"><div class="sheet dpage"><div class="panel">
<div class="bar"><a class="iconbtn" href="${home}" aria-label="킨더맵 지도로 가기"><svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg></a><div class="tt"><a class="svc" href="${home}"><svg viewBox="0 0 40 40" aria-hidden="true"><path d="M5 19 20 6l15 13" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 17v17h22V17" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><circle cx="20" cy="25" r="3.5" fill="currentColor"/></svg><span class="nm">킨더맵</span><span>서울·경기 ${noun} 비교 지도</span></a><h1>${esc(h1)}</h1></div></div>
<div class="body">
${body}
</div></div></div></body></html>
`;
}

function areaPage(dir, K, gu, rows, hasOther) {
  const other = dir === 'k' ? 'd' : 'k';
  const list = rows.map((r) => `<a class="crow nr" href="../../${dir}/${r.f}"><div class="ck"><div><span class="k">${esc(r.name)}</span><span class="sub">${esc(sub(r))}</span></div></div></a>`).join('\n');
  const body = `<p class="dlead">${esc(gu)}에 있는 ${K.noun} ${rows.length}곳이에요. 이름을 누르면 ${K.what}${K.obj} 볼 수 있어요.</p>
<a class="dcta" href="${K.home}">지도에서 ${esc(gu)} ${K.noun} 비교하기</a>
<div class="ccard alist"><div class="ct">${esc(gu)} ${K.noun} 전체 (가나다순)</div>
${list}
</div>
<p class="aswitch">${hasOther ? `<a href="../${other}/${href(gu)}">${esc(gu)} ${KINDS[other].noun} 목록</a> · ` : ''}<a href="../">다른 지역 보기</a></p>`;
  return shell({
    title: `${gu} ${K.noun} ${rows.length}곳 ${K.what} | 킨더맵`,
    desc: `${gu} ${K.noun} ${rows.length}곳의 ${K.what}${K.obj} 한 페이지에서 확인하세요. ${rows.slice(0, 5).map((r) => r.name).join(', ')} 등.`.slice(0, 160),
    url: `${SITE}area/${dir}/${encodeURIComponent(slug(gu))}.html`,
    h1: `${gu} ${K.noun}`, css: `../../${dir}/app.css`, home: K.home, noun: K.noun, body, mode: K.mode,
  });
}

function indexPage(groups) {
  const sec = (dir) => {
    const gus = [...groups[dir].keys()];
    const part = (label, f) => { const g = gus.filter(f).sort((a, b) => a.localeCompare(b, 'ko')); return g.length ? `<div class="ct">${label}</div><div class="agrid">${g.map((x) => `<a href="${dir}/${href(x)}">${esc(x)} (${groups[dir].get(x).length})</a>`).join('')}</div>` : ''; };
    return `<div class="ccard"><div class="ct" style="font-size:16px">${KINDS[dir].noun}</div>${part('서울', isSeoul)}${part('경기', (g) => !isSeoul(g))}</div>`;
  };
  return shell({
    title: '지역별 유치원·어린이집 목록 (서울·경기) | 킨더맵',
    desc: '서울·경기 구·시·군별 유치원과 어린이집 전체 목록. 원비, 정원, 입소 대기, 평가를 기관별로 확인하세요.',
    url: `${SITE}area/`, h1: '지역별 유치원·어린이집', css: '../k/app.css', home: '../', noun: '유치원·어린이집', mode: 'kg',
    body: `<p class="dlead">구·시·군을 고르면 그 지역 유치원이나 어린이집 전체 목록이 나와요.</p>\n${sec('k')}\n${sec('d')}`,
  });
}

// ---------- 실행 ----------
const groups = {}, urls = [`${SITE}area/`];
let patched = 0;
for (const [dir, K] of Object.entries(KINDS)) {
  const rows = readKind(dir, K), G = new Map();
  for (const r of rows) (G.get(r.gu) || G.set(r.gu, []).get(r.gu)).push(r);
  groups[dir] = G;
}
for (const [dir, K] of Object.entries(KINDS)) {
  const out = path.join(ROOT, 'area', dir), other = dir === 'k' ? 'd' : 'k';
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  for (const [gu, rows] of groups[dir]) {
    rows.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    fs.writeFileSync(path.join(out, `${slug(gu)}.html`), areaPage(dir, K, gu, rows, groups[other].has(gu)));
    urls.push(`${SITE}area/${dir}/${encodeURIComponent(slug(gu))}.html`);
    // 기관 페이지에 지역 목록 링크
    const link = `${MARK_A}<p class="aswitch" style="margin:0;font-size:13px"><a style="color:var(--brand)" href="../area/${dir}/${href(gu)}">${esc(gu)} ${K.noun} 전체 보기</a></p>${MARK_B}`;
    for (const r of rows) {
      let t = r.text.replace(new RegExp(`${MARK_A}[\\s\\S]*?${MARK_B}\\n?`), '');
      t = t.replace(/(<p class="dlead">[^<]*<\/p>\n)/, `$1${link}\n`);
      if (t !== r.text) { fs.writeFileSync(path.join(ROOT, dir, r.f), t); patched++; }
    }
  }
  console.log(`${groups[dir].size} area pages -> area/${dir}/`);
}
fs.writeFileSync(path.join(ROOT, 'area', 'index.html'), indexPage(groups));
console.log(`기관 페이지 ${patched}곳에 지역 목록 링크`);

// sitemap에 area/ 더하기
const SM = path.join(ROOT, 'sitemap.xml');
const today = new Date().toISOString().slice(0, 10);
let sm = fs.readFileSync(SM, 'utf8').replace(/<url><loc>https:\/\/kindermap\.kr\/area\/[^<]*<\/loc>[^\n]*\n/g, '');
sm = sm.replace('</urlset>', urls.map((u) => `<url><loc>${u}</loc><lastmod>${today}</lastmod></url>`).join('\n') + '\n</urlset>');
fs.writeFileSync(SM, sm);
console.log('sitemap.xml에 area 주소', urls.length);

// 검색 페이지 k/·d/ 전부를 휴대폰 폭(390px) 크롬으로 열어 자동 점검: node scripts/check_pages.js [k|d] [시작번호] [개수]
// (워크플로는 k, d 를 차례로 돌림. 문제가 하나라도 있으면 실패로 끝나 알림 이슈가 생김. 1만 4천 쪽에 약 12분)
// - 옆으로 넘침(가로 스크롤), 화면 밖으로 나간 요소
// - 깨진 글자(undefined·NaN·null·[object), 비어 있는 카드, '불러오는 중'
// - 자바스크립트 오류(카카오 지도는 파일로 열면 도메인 때문에 안 떠서 빼고 봄)
// 결과는 /tmp/check_{k|d}.json 에 쌓고 요약을 출력한다.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');
const [dir = 'd', from = '0', count = '99999'] = process.argv.slice(2);
const files = fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.html')).sort().slice(+from, +from + +count);
const PORT = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn('google-chrome', ['--headless=new', '--no-sandbox', '--disable-gpu', `--remote-debugging-port=${PORT}`, '--window-size=390,844', '--user-data-dir=/tmp/chk-' + PORT, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let ws;
  for (let i = 0; i < 50 && !ws; i++) {
    try { const t = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); const p = t.find((x) => x.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch (e) { await sleep(200); }
  }
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0; const wait = new Map(); const errs = [];
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && wait.has(d.id)) { wait.get(d.id)(d); wait.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === 'Page.loadEventFired' && wait.has('load')) { wait.get('load')(); wait.delete('load'); }
  });
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; wait.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  // 바깥 주소(카카오·구글 글꼴·통계)는 막음 — 점검은 페이지 자체만
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['*dapi.kakao.com*', '*googletagmanager*', '*fonts.googleapis*', '*fonts.gstatic*'] });
  const probe = `(() => {
    const W = 390, out = { sw: document.documentElement.scrollWidth, W };
    out.wide = [...document.querySelectorAll('body *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > W + 1 && getComputedStyle(e).position !== 'fixed'; })
      .slice(0, 3).map((e) => e.tagName + '.' + e.className + ' right=' + Math.round(e.getBoundingClientRect().right) + ' "' + (e.textContent || '').trim().slice(0, 30) + '"');
    out.spill = [...document.querySelectorAll('body *')].filter((e) => e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflowX === 'visible' && e.getBoundingClientRect().left + e.scrollWidth > W + 1)
      .slice(0, 3).map((e) => e.tagName + '.' + e.className + ' "' + (e.textContent || '').trim().slice(0, 30) + '"');  // 글자가 칸 밖으로 화면 끝을 넘어 삐져나감
    const t = document.body.innerText;
    out.bad = (t.match(/undefined|NaN|\\bnull\\b|\\[object|불러오는 중|불러오지 못/g) || []).slice(0, 5);
    out.cards = document.querySelectorAll('.dcards .ccard').length;
    out.facts = document.querySelectorAll('.facts li').length;
    out.h1 = (document.querySelector('h1') || {}).textContent || '';
    return JSON.stringify(out);
  })()`;
  const res = [], t0 = Date.now();
  for (const [n, f] of files.entries()) {
    errs.length = 0;
    const loaded = new Promise((r) => wait.set('load', r));
    await send('Page.navigate', { url: `file://${path.join(ROOT, dir, f)}` });
    await Promise.race([loaded, sleep(5000)]);
    const v = JSON.parse((await send('Runtime.evaluate', { expression: probe })).result.result.value);
    const js = errs.filter((e) => !/kakao/.test(e));
    const prob = [];
    if (v.sw > v.W + 1) prob.push(`옆으로 넘침 ${v.sw}px`);
    if (v.wide.length) prob.push(`화면 밖 요소: ${v.wide.join(' | ')}`);
    if (v.spill.length) prob.push(`칸 밖으로 넘친 글자: ${v.spill.join(' | ')}`);
    if (v.bad.length) prob.push(`깨진 글자: ${v.bad.join(',')}`);
    if (v.cards < 3) prob.push(`카드 ${v.cards}개`);
    if (v.facts < 3) prob.push(`항목 ${v.facts}개`);
    if (!v.h1) prob.push('이름 없음');
    if (js.length) prob.push(`JS 오류: ${js.slice(0, 2).join(' / ').slice(0, 200)}`);
    if (prob.length) res.push({ f, prob });
    if (n % 1000 === 999) console.log(`  ${n + 1}/${files.length} (${((Date.now() - t0) / 1000).toFixed(0)}초) 문제 ${res.length}곳`);
  }
  const out = `/tmp/check_${dir}_${from}.json`;
  fs.writeFileSync(out, JSON.stringify(res, null, 1));
  console.log(`${dir}/ ${files.length}쪽 점검 (${((Date.now() - t0) / 1000).toFixed(0)}초) → 문제 ${res.length}곳 → ${out}`);
  res.slice(0, 20).forEach((x) => console.log(`  ${dir}/${x.f}: ${x.prob.join(' / ').slice(0, 300)}`));
  ws.close(); chrome.kill(); process.exit(res.length ? 1 : 0);
})().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });

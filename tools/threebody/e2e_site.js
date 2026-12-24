'use strict';
// 对 Jekyll 构建产物跑探针验证 —— memory 明确记过「grep 源码一致不算数，必须验脚本可执行」。
// 与源文件 E2E 的区别：这里跑的是构建后的 three_body.html（front matter 已剥离、可能被压缩）。
// 用法：node e2e_site.js   （会先自动跑一次 Jekyll 构建到 .workbuddy/tmp/threebody_site/）
const { spawn, execFileSync } = require('child_process');
const http = require('http'); const fs = require('fs'); const path = require('path');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const RUBY = process.env.RUBY || 'D:/Ruby34-x64/bin/ruby.exe';
const ROOT = path.resolve(__dirname, '../..');             // 仓库根
// 构建产物与 profile 都落回 .workbuddy/tmp/（已 gitignore）
const TMP = path.join(ROOT, '.workbuddy/tmp/threebody_site');
const SITE = path.join(TMP, '_site');
const PORT = 8761, DEBUG = 9363;

function build() {
  console.log('=== Jekyll 构建到 ' + SITE + ' ===');
  const rb = `require 'jekyll'
conf = Jekyll.configuration({'source'=>${JSON.stringify(ROOT)},'destination'=>${JSON.stringify(SITE)},'quiet'=>true})
Jekyll::Site.new(conf).process
puts 'BUILD OK'`;
  const out = execFileSync(RUBY, ['-e', rb], { cwd: ROOT, encoding: 'utf8' });
  if (!/BUILD OK/.test(out)) throw new Error('Jekyll 构建失败:\n' + out);
  console.log('BUILD OK\n');
}
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(SITE, u);
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = u => new Promise((res, rej) => http.get(u, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }).on('error', rej));
async function connect(w) {
  const ws = new WebSocket(w); await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const p = new Map(); const events = [];
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && p.has(m.id)) { const { res, rej } = p.get(m.id); p.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); } else if (m.method) events.push(m); };
  return { send: (me, pa) => new Promise((res, rej) => { const i = ++id; p.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method: me, params: pa || {} })); }), events, close: () => ws.close() };
}
(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  build();                                   // 先构建，产物落 tmp（不入库）
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${DEBUG}`,
    `--user-data-dir=${path.join(TMP, '_profile')}`, '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });
  let cdp = null;
  for (let i = 0; i < 40 && !cdp; i++) { await sleep(300); try { const l = await getJSON(`http://127.0.0.1:${DEBUG}/json`); const pg = l.find(t => t.type === 'page'); if (pg) cdp = await connect(pg.webSocketDebuggerUrl); } catch (e) {} }
  await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  const ev = async e => {
    const r = await cdp.send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  };
  let fails = 0, passes = 0;
  const check = (n, ok, d) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + '  ' + (d || '')); ok ? passes++ : fails++; };
  const nav = async q => {
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/three_body.html?${q}` });
    await sleep(1000);
    for (let i = 0; i < 60; i++) { if (await ev('!!(window.__three&&window.__three.state)').catch(() => false)) return true; await sleep(200); }
    return false;
  };
  const state = async () => JSON.parse(await ev('JSON.stringify(window.__three.state())'));

  console.log('=== 构建产物（_site/three_body.html）脚本可执行性 ===');
  const ok = await nav('preset=fig8&t=6.3259');
  check('构建产物暴露 window.__three（脚本真能执行）', ok, '');
  if (ok) {
    const s = await state();
    check('构建产物物理数值正确', s.maxDrift < 1e-8 && Math.abs(s.dMin - 0.6905) < 0.02,
      `maxDrift=${s.maxDrift.toExponential(3)} dMin=${s.dMin.toFixed(4)}`);
    check('构建产物 z 恒 0（平面预设）', s.pos.every(p => p[2] === 0), '');
    // hidden 属性在构建产物里是否仍生效
    const disp = await ev('getComputedStyle(document.getElementById("perb-level")).display');
    check('构建产物 hidden 属性生效', disp === 'none', `display=${disp}`);
    // 交互按钮
    await ev('document.getElementById("btn-vec").click()');
    await sleep(150);
    check('构建产物矢量开关可用', (await state()).showVec === true, '');
    // 质量滑块
    await ev(`(function(){var r=document.querySelectorAll('#mass input[type=range]')[0];r.value='3';r.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await sleep(200);
    const s2 = await state();
    check('构建产物质量滑块生效', Math.abs(s2.mass[0] - 3) < 1e-9, `mass=${JSON.stringify(s2.mass)}`);
    // 半径 = R_PHYS(0.05) × m^(1/3) × pxPerUnit(240)
    check('构建产物质量→半径联动', Math.abs(s2.radius[0] - 0.05 * Math.cbrt(3) * 240) < 1e-6, `radius=${s2.radius[0].toFixed(3)}`);
    check('构建产物半径 ∝ m^(1/3) 比例成立', Math.abs(s2.radius[0] / s2.radius[1] - Math.cbrt(3)) < 1e-6,
      `比值=${(s2.radius[0] / s2.radius[1]).toFixed(4)}（理论 ${Math.cbrt(3).toFixed(4)}）`);
  }
  // 预设切换
  await nav('preset=fig8&t=1.0');
  await ev('document.querySelector(\'#presets button[data-k="pyth"]\').click()');
  await sleep(300);
  const s3 = await state();
  check('构建产物预设切换可用', s3.preset === 'pyth' && s3.eps2 === 1e-2, `preset=${s3.preset} eps2=${s3.eps2}`);

  console.log('\n=== 错误 ===');
  const conErr = cdp.events.filter(e => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error');
  const exc = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  const logErr = cdp.events.filter(e => e.method === 'Log.entryAdded' && e.params.entry.level === 'error');
  const fav = e => JSON.stringify(e).includes('favicon');
  check('无 console.error', conErr.filter(e => !fav(e)).length === 0, `count=${conErr.length}`);
  check('无未捕获异常', exc.length === 0, `count=${exc.length}`);
  check('无 Log.error', logErr.filter(e => !fav(e)).length === 0, `count=${logErr.length}`);

  console.log(`\n${passes} PASS / ${fails} FAIL`);
  console.log(fails === 0 ? 'ALL PASS' : 'HAS FAILURES');
  cdp.close(); proc.kill(); server.close();
  process.exit(fails === 0 ? 0 : 1);
})().catch(e => { console.log('FATAL', e.message); process.exit(1); });

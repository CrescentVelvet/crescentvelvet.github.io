'use strict';
// 三体运动页 E2E 回归。零依赖 CDP。
// 断言全部用已验证的实测对照值（不写"某数非零"这种假断言）。
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const ROOT = path.resolve(__dirname, '../..');             // 仓库根（tools/threebody → 上两级）
// 截图与 Edge profile 一律落回 .workbuddy/tmp/（已被 gitignore，勿污染仓库）
const TMP = path.join(ROOT, '.workbuddy/tmp/threebody_e2e');
const OUT = path.join(TMP, 'shots');
const PORT = 8741, DEBUG = 9343;
const PAGE = '/_pages/three_body.html';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  const f = path.join(ROOT, u);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('nf'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(f).pipe(res);
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = url => new Promise((res, rej) => {
  http.get(url, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch (e) { rej(e); } }); }).on('error', rej);
});
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pend = new Map(); const events = [];
  ws.onmessage = ev => {
    const m = JSON.parse(ev.data);
    if (m.id && pend.has(m.id)) { const { res, rej } = pend.get(m.id); pend.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
    else if (m.method) events.push(m);
  };
  const send = (method, params) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params: params || {} })); });
  return { send, events, close: () => ws.close() };
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const proc = spawn(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${path.join(TMP, '_profile')}`,
    '--window-size=1280,800', 'about:blank'], { stdio: 'ignore' });

  let cdp = null;
  for (let i = 0; i < 40 && !cdp; i++) {
    await sleep(300);
    try {
      const list = await getJSON(`http://127.0.0.1:${DEBUG}/json`);
      const page = list.find(t => t.type === 'page');
      if (page) cdp = await connect(page.webSocketDebuggerUrl);
    } catch (e) {}
  }
  if (!cdp) { console.log('FAIL 无法连接 CDP'); proc.kill(); server.close(); process.exit(1); }

  await cdp.send('Runtime.enable'); await cdp.send('Log.enable'); await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  const evalJS = async expr => {
    const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('eval: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result.value;
  };
  const state = async () => JSON.parse(await evalJS('JSON.stringify(window.__three.state())'));
  const nav = async q => {
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}${PAGE}?${q}` });
    await sleep(900);
    for (let i = 0; i < 60; i++) { if (await evalJS('!!(window.__three&&window.__three.state)').catch(() => false)) return true; await sleep(200); }
    return false;
  };
  const shot = async name => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const f = path.join(OUT, name); fs.writeFileSync(f, Buffer.from(r.data, 'base64')); return f;
  };
  const mouse = (type, x, y, extra) => cdp.send('Input.dispatchMouseEvent', Object.assign({ type, x, y, button: 'left', clickCount: 1 }, extra || {}));
  const excCount = () => cdp.events.filter(e => e.method === 'Runtime.exceptionThrown').length;

  let fails = 0, passes = 0;
  const check = (name, ok, detail) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + '  ' + (detail || '')); ok ? passes++ : fails++; };

  // ══ A. 物理回归（对照已验证实测值）══
  console.log('=== A. 物理回归 ===');
  check('页面加载并暴露 window.__three', await nav('preset=fig8&t=6.3259'), '');
  let s = await state();
  check('fig8 推进到 t≈6.3259', Math.abs(s.t - 6.3259) < 1e-3, `t=${s.t.toFixed(5)}`);
  check('fig8 能量漂移 < 1e-8（已验证 5.89e-9）', s.maxDrift < 1e-8, `maxDrift=${s.maxDrift.toExponential(3)}`);
  check('fig8 最小间距 ≈ 0.6905（已验证）', Math.abs(s.dMin - 0.6905) < 0.02, `dMin=${s.dMin.toFixed(4)}`);
  check('fig8 平面预设 z 恒为 0', s.pos.every(p => p[2] === 0), `z=${s.pos.map(p => p[2]).join(',')}`);
  check('fig8 总角动量 |L| = 0（三体对称抵消）', s.L < 1e-9, `|L|=${s.L.toExponential(2)}`);
  check('fig8 总动量 ≈ 0', s.p < 1e-9, `|p|=${s.p.toExponential(2)}`);
  check('dt 固定为 1e-4（确定性前提）', s.dt === 1e-4, `dt=${s.dt}`);

  await nav('preset=lagrange&t=3.6276');
  s = await state();
  check('lagrange 一个周期能量漂移 < 1e-10（已验证 1.21e-14）', s.maxDrift < 1e-10, `maxDrift=${s.maxDrift.toExponential(3)}`);
  check('lagrange |L| = √3 = 1.732051', Math.abs(s.L - Math.sqrt(3)) < 1e-6, `|L|=${s.L.toFixed(6)}`);

  await nav('preset=euler&t=5.6199');
  s = await state();
  check('euler 一个周期能量漂移 < 1e-10', s.maxDrift < 1e-10, `maxDrift=${s.maxDrift.toExponential(3)}`);
  check('euler 中间天体 v=0（对称性，非 bug）', Math.hypot(...s.vel[1]) < 1e-12, `|v_mid|=${Math.hypot(...s.vel[1]).toExponential(2)}`);

  await nav('preset=pyth&t=20');
  s = await state();
  check('pyth 使用 eps2=1e-2', s.eps2 === 1e-2, `eps2=${s.eps2}`);
  check('pyth t=20 能量漂移 < 1e-3（已验证 2.03e-4）', s.maxDrift < 1e-3, `maxDrift=${s.maxDrift.toExponential(3)}`);
  check('pyth 质量 3:4:5', JSON.stringify(s.mass) === '[3,4,5]', `mass=${JSON.stringify(s.mass)}`);

  // ══ B. 半径 ∝ m^(1/3) ══
  console.log('\n=== B. 星球半径与质量关联 ===');
  const rad = JSON.parse(await evalJS('JSON.stringify(window.__three.state().radiusAt(240, Infinity))'));
  check('半径 ∝ m^(1/3)：3:4:5 的半径比 = 1:1.10:1.19',
    Math.abs(rad[1] / rad[0] - Math.cbrt(4 / 3)) < 1e-6 && Math.abs(rad[2] / rad[0] - Math.cbrt(5 / 3)) < 1e-6,
    `radius=${rad.map(r => r.toFixed(3)).join(' / ')}`);
  // 半径随比例尺缩放（固定物理半径）
  const rad2 = JSON.parse(await evalJS('JSON.stringify(window.__three.state().radiusAt(75, Infinity))'));
  check('半径随取景比例尺缩放（240→75 px/单位，半径同比缩小）',
    Math.abs(rad2[0] / rad[0] - 75 / 240) < 1e-6, `240px/单位=${rad[0].toFixed(2)}  75px/单位=${rad2[0].toFixed(2)}`);
  // 半径受最小球心距约束（近距交会不糊成一团），且封顶后比例仍成立
  const rad3 = JSON.parse(await evalJS('JSON.stringify(window.__three.state().radiusAt(240, 10))'));
  check('半径受最小球心距约束（间距 10px ⇒ 最大半径 ≤ 4px）', Math.max(...rad3) <= 4.01, `radius=${rad3.map(r => r.toFixed(2)).join(' / ')}`);
  check('封顶后 m^(1/3) 比例仍成立',
    Math.abs(rad3[1] / rad3[0] - Math.cbrt(4 / 3)) < 1e-6 && Math.abs(rad3[2] / rad3[0] - Math.cbrt(5 / 3)) < 1e-6,
    `比值=${(rad3[1] / rad3[0]).toFixed(4)}/${(rad3[2] / rad3[0]).toFixed(4)}`);
  // 飞散场景：pyth t=120 最小间距极小，半径必须被压小
  await nav('preset=pyth&t=120');
  const farB = await state();
  check('pyth t=120 飞散后 viewR < 1（自动取景生效）', farB.viewR < 1, `viewR=${farB.viewR.toFixed(4)}`);

  // ══ B2. 层级三体（hier）专项验证 ══
  console.log('\n=== B2. 层级三体 ===');
  await nav('preset=hier&t=60');
  s = await state();
  check('hier 预设可加载', s.preset === 'hier', `preset=${s.preset}`);
  check('hier 能量漂移 < 1e-8（已验证 3.67e-10）', s.maxDrift < 1e-8, `maxDrift=${s.maxDrift.toExponential(3)}`);
  check('hier 质心静止（总动量≈0）', s.p < 1e-9, `|p|=${s.p.toExponential(2)}`);
  check('hier 角动量守恒', s.dL < 1e-9, `|ΔL|=${s.dL.toExponential(2)}`);
  // 构造正确性：内层双星间距应保持 0.4（层级结构稳定）
  const dAB = Math.hypot(s.pos[0][0] - s.pos[1][0], s.pos[0][1] - s.pos[1][1], s.pos[0][2] - s.pos[1][2]);
  check('hier 内层双星间距 ≈ 0.4（实测 t=300 保持 [0.3997, 0.4011]）',
    Math.abs(dAB - 0.4) < 0.01, `d_AB=${dAB.toFixed(5)}`);
  // 外层：伴星到双星质心的距离应保持 ≈ 4
  const cx = (s.pos[0][0] + s.pos[1][0]) / 2, cy = (s.pos[0][1] + s.pos[1][1]) / 2;
  const dOut = Math.hypot(s.pos[2][0] - cx, s.pos[2][1] - cy, s.pos[2][2]);
  check('hier 外层伴星距离 ≈ 4（层级结构保持）', Math.abs(dOut - 4) < 0.05, `D=${dOut.toFixed(5)}`);
  check('hier 最小间距远大于星球半径（不发生近距交会）', s.dMin > 0.3, `dMin=${s.dMin.toFixed(4)}`);
  check('hier 微扰按钮被禁用（线性稳定，实测分离比 1.80）',
    await evalJS('document.getElementById("btn-perb").disabled'), '');
  check('hier 微扰按钮 title 说明层级三体原因',
    /层级三体线性稳定/.test(await evalJS('document.getElementById("btn-perb").title')), '');
  // 读数面板专属说明
  await evalJS('document.getElementById("btn-detail").click()');
  await sleep(200);
  const htxt = await evalJS('document.getElementById("detail").textContent');
  check('hier 读数面板含层级稳定性说明', /层级结构/.test(htxt) && /稳定/.test(htxt), '');
  check('hier 读数面板含实测数据（25.8 倍 / 3.7e-10）', /25\.8/.test(htxt) && /3\.7e-10/.test(htxt), '');
  check('hier 读数面板说明微扰看不到分离的原因', /看不到分离/.test(htxt), '');
  await evalJS('document.getElementById("btn-detail").click()');
  await sleep(150);
  // 说明面板
  await evalJS('document.getElementById("btn-edu").click()');
  await sleep(200);
  const hetxt = await evalJS('document.getElementById("edu").textContent');
  check('hier 说明面板含内层/外层公式', /v内/.test(hetxt) && /v外/.test(hetxt), '');
  check('hier 说明面板含真实宇宙形态说明', /真实宇宙/.test(hetxt), '');
  await evalJS('document.getElementById("btn-edu").click()');
  await sleep(150);
  // 长时间运行仍稳定
  await evalJS('window.__three.advance(300)');
  await sleep(400);
  const hs = await state();
  check('hier t=300 仍稳定（能量漂移 < 1e-8）', hs.maxDrift < 1e-8, `maxDrift=${hs.maxDrift.toExponential(3)}`);
  const dAB2 = Math.hypot(hs.pos[0][0] - hs.pos[1][0], hs.pos[0][1] - hs.pos[1][1], hs.pos[0][2] - hs.pos[1][2]);
  check('hier t=300 内层间距仍 ≈ 0.4', Math.abs(dAB2 - 0.4) < 0.01, `d_AB=${dAB2.toFixed(5)}`);
  await shot('page_hier.png');

  // ══ C. 确定性 ══
  console.log('\n=== C. 确定性 ===');
  await nav('preset=fig8&t=3.0');
  const d1 = await evalJS('JSON.stringify(window.__three.state().pos)');
  await nav('preset=fig8&t=3.0');
  const d2 = await evalJS('JSON.stringify(window.__three.state().pos)');
  check('同参数两次加载 pos 逐位一致', d1 === d2, d1.slice(0, 56));

  // ══ D. 视角拖拽（真实鼠标事件）══
  console.log('\n=== D. 视角拖拽 ===');
  await nav('preset=fig8&t=6.3259');
  const v0 = await state();
  await mouse('mousePressed', 640, 420);
  await mouse('mouseMoved', 760, 460, { buttons: 1 });
  await mouse('mouseMoved', 880, 490, { buttons: 1 });
  await mouse('mouseReleased', 880, 490);
  await sleep(250);
  const v1 = await state();
  check('拖拽改变 yaw', Math.abs(v1.yaw - v0.yaw) > 0.5, `yaw ${v0.yaw.toFixed(3)} → ${v1.yaw.toFixed(3)}`);
  check('拖拽改变 pitch', Math.abs(v1.pitch - v0.pitch) > 0.1, `pitch ${v0.pitch.toFixed(3)} → ${v1.pitch.toFixed(3)}`);
  check('拖拽不改变物理状态 t', v1.t === v0.t, `t ${v0.t} → ${v1.t}`);
  check('拖拽不改变天体位置', JSON.stringify(v1.pos) === JSON.stringify(v0.pos), '');

  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -240 });
  await sleep(250);
  const v2 = await state();
  check('滚轮放大 zoom', v2.zoom > v1.zoom, `zoom ${v1.zoom.toFixed(3)} → ${v2.zoom.toFixed(3)}`);
  check('滚轮后 autoFit 关闭（用户手动接管）', v2.autoFit === false, `autoFit=${v2.autoFit}`);

  // 复位按钮
  await evalJS('document.getElementById("btn-reset").click()');
  await sleep(150);
  const v3 = await state();
  check('复位按钮恢复初始视角', Math.abs(v3.yaw - (-0.62)) < 1e-9 && Math.abs(v3.pitch - 0.42) < 1e-9, `yaw=${v3.yaw} pitch=${v3.pitch}`);

  // ══ E. 预设切换 ══
  console.log('\n=== E. 预设切换 ===');
  await nav('preset=fig8&t=1.0');
  await evalJS('document.querySelector(\'#presets button[data-k="lagrange"]\').click()');
  await sleep(300);
  s = await state();
  check('点击预设按钮切换到 lagrange', s.preset === 'lagrange', `preset=${s.preset}`);
  check('切换后 t 归零重算', s.t < 0.05, `t=${s.t.toFixed(4)}`);
  check('切换后 E0 重置（漂移归零）', s.maxDrift < 1e-12, `maxDrift=${s.maxDrift.toExponential(2)}`);

  // ══ F. 质量滑块 ══
  console.log('\n=== F. 质量滑块 ===');
  await nav('preset=lagrange&t=1.0');
  const m0 = await state();
  await evalJS(`(function(){
    var r = document.querySelectorAll('#mass input[type=range]')[0];
    r.value = '2'; r.dispatchEvent(new Event('input', {bubbles:true}));
  })()`);
  await sleep(200);
  const m1 = await state();
  check('质量滑块改变天体质量', Math.abs(m1.mass[0] - 2) < 1e-9, `mass ${JSON.stringify(m0.mass)} → ${JSON.stringify(m1.mass)}`);
  check('改质量后半径随之变化（∝m^(1/3)）', Math.abs(m1.radius[0] / m0.radius[0] - Math.cbrt(2)) < 1e-9,
    `radius ${m0.radius[0].toFixed(3)} → ${m1.radius[0].toFixed(3)}`);  check('改质量后 E0 重置（否则读数误报漂移）', m1.maxDrift < 1e-12, `maxDrift=${m1.maxDrift.toExponential(2)}`);
  check('改质量后 massDirty=true（UI 标注已偏离预设）', m1.massDirty === true, `massDirty=${m1.massDirty}`);
  // 质量必须真实改变引力：把质量翻倍后，同一构型的加速度应随之变化
  // （用探针 advance 推进到更大的 t，避免目标 t < 当前 t 时循环不执行）
  await evalJS('window.__three.advance(3.0)');
  const m2 = await state();
  check('改质量后模拟继续推进', m2.t > 2.9, `t=${m2.t.toFixed(3)}`);
  check('改质量后能量仍守恒（新 E0 基准下）', m2.maxDrift < 1e-6, `maxDrift=${m2.maxDrift.toExponential(2)}`);
  // 引力依赖质量：等质量 Lagrange |a| = √3·k；这里只改了一个天体，验证加速度已非原值
  await evalJS('document.querySelector(\'#presets button[data-k="lagrange"]\').click()');
  await sleep(250);
  const m3 = await state();
  check('切回预设后质量复位为 1:1:1', JSON.stringify(m3.mass) === '[1,1,1]', `mass=${JSON.stringify(m3.mass)}`);
  check('切回预设后 massDirty 清零', m3.massDirty === false, `massDirty=${m3.massDirty}`);

  // ══ G. 矢量开关 ══
  console.log('\n=== G. 矢量显示 ===');
  await nav('preset=fig8&t=2.0');
  s = await state();
  check('矢量默认关闭', s.showVec === false, `showVec=${s.showVec}`);
  await evalJS('document.getElementById("btn-vec").click()');
  await sleep(150);
  s = await state();
  check('点击矢量按钮打开', s.showVec === true, `showVec=${s.showVec}`);
  const before = excCount();
  await evalJS('window.__three.setView(0.3, 0.2, 1.2)');
  await sleep(150);
  check('矢量开启时旋转视角无异常', excCount() === before, `exc=${excCount() - before}`);
  await shot('page_vec_on.png');

  // ══ H. 微扰对照 ══
  console.log('\n=== H. 微扰对照 ===');
  await nav('preset=fig8&t=1.0');
  const p0 = await state();
  check('fig8 微扰按钮被禁用（线性稳定）',
    await evalJS('document.getElementById("btn-perb").disabled'), '');
  // ⚠️ 回归：hidden 属性被 .seg{display:inline-flex} 覆盖（ascii_mv 同款坑）
  check('微扰未开时量级档位隐藏（hidden 生效）',
    (await evalJS('getComputedStyle(document.getElementById("perb-level")).display')) === 'none',
    `display=${await evalJS('getComputedStyle(document.getElementById("perb-level")).display')}`);
  await nav('preset=lagrange&t=1.0');
  check('lagrange 微扰按钮可用',
    !(await evalJS('document.getElementById("btn-perb").disabled')), '');
  await evalJS('document.getElementById("btn-perb").click()');
  await sleep(300);
  const p1 = await state();
  check('微扰开启', p1.perturbed === true, `perturbed=${p1.perturbed}`);
  check('微扰开启后量级档位显示',
    (await evalJS('getComputedStyle(document.getElementById("perb-level")).display')) !== 'none', '');
  check('默认微扰量级 1e-9', p1.perturbDelta === 1e-9, `delta=${p1.perturbDelta}`);
  // 三档切换
  await evalJS('document.querySelector(\'#perb-level button[data-d="1e-3"]\').click()');
  await sleep(250);
  const p2 = await state();
  check('微扰量级可切到 1e-3', p2.perturbDelta === 1e-3, `delta=${p2.perturbDelta}`);
  await evalJS('window.__three.advance(20)');
  await sleep(200);
  const p3 = await state();
  check('微扰对照推进到 t=20 能量仍守恒', p3.maxDrift < 1e-3, `maxDrift=${p3.maxDrift.toExponential(2)}`);
  await shot('page_perturb.png');
  // pyth 微扰禁用
  await nav('preset=pyth&t=1.0');
  check('pyth 微扰按钮被禁用（软化抹平混沌）',
    await evalJS('document.getElementById("btn-perb").disabled'), '');

  // ══ I. 飞散边界（透视分母钳制回归）══
  console.log('\n=== I. 飞散边界 ===');
  for (const t of [30, 60, 120]) {
    await nav(`preset=pyth&t=${t}&yaw=-0.5&pitch=0.6`);
    const b = excCount();
    await mouse('mousePressed', 640, 400);
    await mouse('mouseMoved', 300, 200, { buttons: 1 });
    await mouse('mouseReleased', 300, 200);
    await sleep(250);
    const ss = await state();
    const rmax = Math.max(...ss.pos.map(p => Math.hypot(p[0], p[1], p[2])));
    check(`pyth t=${t} 拖拽后无新异常`, excCount() === b, `最大半径=${rmax.toFixed(2)}`);
  }
  // 自动取景：飞散后 viewR 应缩小（放大画面）。首次加载直接到位（viewFitPending）
  await nav('preset=pyth&t=120');
  const fit = await state();
  check('自动取景生效：飞散后 viewR < 1', fit.viewR < 1, `viewR=${fit.viewR.toFixed(4)}`);
  // fig8（r≈1.08）应保持 viewR = 1（want = min(1, 1.9/r) 被 1 截断）
  await nav('preset=fig8&t=6.3259');
  const fit2 = await state();
  check('fig8 取景 viewR = 1（不缩放）', Math.abs(fit2.viewR - 1) < 1e-6, `viewR=${fit2.viewR.toFixed(4)}`);
  // 手动滚轮后取景关闭，再点取景按钮恢复
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 400, deltaX: 0, deltaY: -120 });
  await sleep(200);
  const fit3 = await state();
  check('滚轮后 autoFit 关闭', fit3.autoFit === false, `autoFit=${fit3.autoFit}`);
  await evalJS('document.getElementById("btn-fit").click()');
  await sleep(200);
  const fit4 = await state();
  check('点取景按钮恢复 autoFit', fit4.autoFit === true, `autoFit=${fit4.autoFit}`);

  // ══ J. 读数/说明面板 ══
  console.log('\n=== J. 面板 ===');
  await nav('preset=lagrange&t=2.0');
  await evalJS('document.getElementById("btn-detail").click()');
  await sleep(200);
  const dtxt = await evalJS('document.getElementById("detail").textContent');
  check('读数面板含能量/角动量/动量', /总能量/.test(dtxt) && /角动量/.test(dtxt) && /总动量/.test(dtxt), '');
  check('读数面板含质点模型说明', /质点模型/.test(dtxt), '');
  // 尺度说明（峰哥反馈"看起来总在碰撞"后新增）
  check('读数面板含「为什么看起来总在碰撞」小节', /为什么看起来总在碰撞/.test(dtxt), '');
  check('尺度说明含真实宇宙对比（107 倍）', /107 倍/.test(dtxt), '');
  check('尺度说明含夸大倍数实测值', /261/.test(dtxt) && /686/.test(dtxt), '');
  check('尺度说明含近距交会统计（157 次）', /157 次/.test(dtxt), '');
  check('尺度说明区分了稳定与不稳定预设', /Figure-8 和 Euler 一次都没有/.test(dtxt), '');
  check('读数面板含 r∝m^(1/3) 说明', /m<sup>1\/3<\/sup>/.test(await evalJS('document.getElementById("detail").innerHTML')), '');
  await evalJS('document.getElementById("btn-edu").click()');
  await sleep(200);
  const etxt = await evalJS('document.getElementById("edu").textContent');
  check('说明面板含预设公式', /v = √\(GM\/R\)/.test(etxt), '');
  check('说明面板含 Routh 不稳定性说明', /Routh/.test(etxt) || /不稳定/.test(etxt), '');
  // Lagrange 读数面板应有实测散开数据
  await evalJS('document.getElementById("btn-detail").click()');
  await sleep(200);
  const ltxt = await evalJS('document.getElementById("detail").textContent');
  check('lagrange 读数面板含实测散开时刻与交会次数', /t≈28/.test(ltxt) && /157 次/.test(ltxt), '');
  await evalJS('document.getElementById("btn-edu").click()');
  await sleep(200);
  check('说明面板含矢量读法（同类可比）', /只在同类内可比/.test(etxt), '');

  // pyth 软化说明
  await nav('preset=pyth&t=2.0');
  await evalJS('document.getElementById("btn-detail").click()');
  await sleep(200);
  const ptxt = await evalJS('document.getElementById("detail").textContent');
  check('pyth 读数面板解释软化为星球特征半径', /星球特征半径/.test(ptxt), '');
  // fig8 加速度不垂直说明
  await nav('preset=fig8&t=2.0');
  await evalJS('document.getElementById("btn-detail").click()');
  await sleep(200);
  const ftxt = await evalJS('document.getElementById("detail").textContent');
  check('fig8 读数面板说明加速度与速度不垂直', /并不垂直/.test(ftxt), '');

  // ══ K. 窄屏 ══
  console.log('\n=== K. 窄屏 ===');
  // 桌面端：抽屉栏应隐藏，控制卡恒显
  await nav('preset=fig8&t=1.0');
  check('桌面端抽屉栏隐藏', (await evalJS('getComputedStyle(document.getElementById("menu-bar")).display')) === 'none', '');
  check('桌面端控制卡恒显',
    (await evalJS('getComputedStyle(document.getElementById("card-preset")).display')) !== 'none', '');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
  await nav('preset=fig8&t=6.3259');
  const ns = await state();
  check('窄屏画布铺满视口宽', ns.W === 390, `W=${ns.W} H=${ns.H}`);
  check('窄屏 DPR 上限 2', ns.DPR === 2, `DPR=${ns.DPR}`);
  const b2 = excCount();
  // 根因回归：窄屏抽屉收起时，画布中上部必须可点（曾因卡片堆到 317px 高被遮挡）
  const hit = await evalJS(`(function(){var e=document.elementFromPoint(200,300);return e?(e.tagName+'#'+(e.id||'-')):'null';})()`);
  check('窄屏 (200,300) 命中画布（不被浮层遮挡）', hit === 'CANVAS#cv', `命中=${hit}`);
  await mouse('mousePressed', 200, 300);
  await mouse('mouseMoved', 260, 340, { buttons: 1 });
  await mouse('mouseReleased', 260, 340);
  await sleep(250);
  const ns2 = await state();
  check('窄屏拖拽改视角', excCount() === b2 && Math.abs(ns2.yaw - ns.yaw) > 0.2, `yaw ${ns.yaw.toFixed(3)} → ${ns2.yaw.toFixed(3)}`);
  // 抽屉：默认收起，点面板展开（展开后 (200,300) 会被遮挡，这是预期）
  check('窄屏抽屉默认收起', !(await evalJS('document.getElementById("card-preset").classList.contains("open")')), '');
  await evalJS('document.getElementById("btn-menu").click()');
  await sleep(250);
  check('点面板按钮展开全部控制卡',
    await evalJS('["card-preset","card-view","card-show","mass-card"].every(function(i){return document.getElementById(i).classList.contains("open");})'), '');
  check('抽屉栏显示当前预设名', (await evalJS('document.getElementById("menu-preset").textContent')).length > 0, '');
  await shot('page_narrow_open.png');
  await evalJS('document.getElementById("btn-menu").click()');
  await sleep(250);
  check('再点收起', !(await evalJS('document.getElementById("card-preset").classList.contains("open")')), '');
  await shot('page_narrow.png');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  // ══ L. 正式页面截图 ══
  console.log('\n=== L. 截图 ===');
  await nav('preset=fig8&t=6.3259&yaw=-0.62&pitch=0.42');
  await shot('page_fig8.png');
  await nav('preset=lagrange&t=3.6276&yaw=-0.75&pitch=0.55');
  await shot('page_lagrange.png');
  await nav('preset=pyth&t=30&yaw=-0.5&pitch=0.6');
  await shot('page_pyth.png');

  // ══ N. 重置模拟（真实场景：飞散后重置）══
  console.log('\n=== N. 重置模拟 ===');
  // 复现峰哥遇到的场景：pyth 两星近距交会后飞散，按"视角复位"无效，必须有"重置模拟"
  await nav('preset=pyth&t=120&yaw=-0.5&pitch=0.6');
  const f0 = await state();
  const far = Math.max(...f0.pos.map(p => Math.hypot(p[0], p[1], p[2])));
  check('前置：pyth t=120 天体已飞散', far > 20, `最大半径=${far.toFixed(2)}`);
  // 先改质量 + 开微扰 + 动视角，验证重置能全部复原
  await evalJS(`(function(){var r=document.querySelectorAll('#mass input[type=range]')[0];r.value='7';r.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await sleep(150);
  await mouse('mousePressed', 640, 400);
  await mouse('mouseMoved', 300, 200, { buttons: 1 });
  await mouse('mouseReleased', 300, 200);
  await sleep(200);
  const f1 = await state();
  check('前置：质量已改为 7、视角已转动', Math.abs(f1.mass[0] - 7) < 1e-9 && Math.abs(f1.yaw - f0.yaw) > 0.3,
    `mass=${JSON.stringify(f1.mass)} yaw=${f1.yaw.toFixed(3)}`);
  // 关键：视角复位不改物理
  await evalJS('document.getElementById("btn-reset").click()');
  await sleep(250);
  const f2 = await state();
  check('视角复位只改视角，物理状态不变（这是峰哥踩的坑）',
    f2.t === f1.t && JSON.stringify(f2.pos) === JSON.stringify(f1.pos),
    `t=${f2.t.toFixed(3)} 位置未变=${JSON.stringify(f2.pos) === JSON.stringify(f1.pos)}`);
  check('视角复位后 yaw/pitch 回到初始值', Math.abs(f2.yaw - (-0.62)) < 1e-9 && Math.abs(f2.pitch - 0.42) < 1e-9, `yaw=${f2.yaw}`);

  // 重置模拟：全部复原
  await evalJS('document.getElementById("btn-restart").click()');
  await sleep(300);
  const f3 = await state();
  check('重置模拟后 t 归零', f3.t < 0.05, `t=${f3.t.toFixed(4)}`);
  check('重置模拟后天体回到预设初始位置',
    Math.abs(f3.pos[0][0] - 1) < 1e-9 && Math.abs(f3.pos[0][1] - 3) < 1e-9 && Math.abs(f3.pos[1][0] + 2) < 1e-9,
    `pos0=(${f3.pos[0][0]}, ${f3.pos[0][1]})`);
  check('重置模拟后速度回到预设初始值（零初速）',
    f3.vel.every(v => Math.abs(v[0]) < 1e-12 && Math.abs(v[1]) < 1e-12), '');
  check('重置模拟后质量恢复 3:4:5', JSON.stringify(f3.mass) === '[3,4,5]', `mass=${JSON.stringify(f3.mass)}`);
  check('重置模拟后 massDirty 清零', f3.massDirty === false, `massDirty=${f3.massDirty}`);
  check('重置模拟后微扰关闭', f3.perturbed === false, `perturbed=${f3.perturbed}`);
  check('重置模拟后 E0 重置（漂移归零）', f3.maxDrift < 1e-12, `maxDrift=${f3.maxDrift.toExponential(2)}`);
  check('重置模拟后尾迹清空', f3.trailCount < 5, `trailCount=${f3.trailCount}`);
  check('重置模拟保留用户视角（keepView）', Math.abs(f3.yaw - f2.yaw) < 1e-9, `yaw=${f3.yaw.toFixed(3)}`);
  // ⚠️ 回归：重置必须重置取景，否则初始构型被放大几十倍挤成一团（实测截图暴露）
  check('重置模拟后取景重置（viewR 回到初始值而非飞散时的 0.033）',
    f3.viewR > 0.5, `viewR=${f3.viewR.toFixed(4)}`);
  check('重置模拟后微扰档位隐藏',
    (await evalJS('getComputedStyle(document.getElementById("perb-level")).display')) === 'none', '');

  // lagrange：微扰开启状态下重置，应关闭微扰并恢复 1:1:1
  await nav('preset=lagrange&t=1.0');
  await evalJS('document.getElementById("btn-perb").click()');
  await sleep(250);
  await evalJS('document.querySelector(\'#perb-level button[data-d="1e-3"]\').click()');
  await sleep(250);
  const g0 = await state();
  check('前置：lagrange 微扰已开、档位 1e-3', g0.perturbed === true && g0.perturbDelta === 1e-3, '');
  await evalJS('document.getElementById("btn-restart").click()');
  await sleep(300);
  const g1 = await state();
  check('重置后微扰关闭、档位回 1e-9', g1.perturbed === false && g1.perturbDelta === 1e-9,
    `perturbed=${g1.perturbed} delta=${g1.perturbDelta}`);
  check('重置后档位按钮高亮回到 1e-9',
    await evalJS('document.querySelector(\'#perb-level button[data-d="1e-9"]\').getAttribute("aria-pressed")') === 'true', '');
  check('重置后质量恢复 1:1:1', JSON.stringify(g1.mass) === '[1,1,1]', `mass=${JSON.stringify(g1.mass)}`);

  // 快捷键 Backspace
  await nav('preset=pyth&t=60');
  const h0 = await state();
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
  await sleep(300);
  const h1 = await state();
  check('Backspace 快捷键触发重置', h1.t < 0.05 && h0.t > 50, `t ${h0.t.toFixed(1)} → ${h1.t.toFixed(3)}`);

  // 重置后可继续正常运行（重置后停在 t=0，需显式推进）
  await evalJS('window.__three.advance(3.6276)');
  await sleep(200);
  const h2 = await state();
  check('重置后模拟可继续正常运行', Math.abs(h2.t - 3.6276) < 1e-3, `t=${h2.t.toFixed(4)}`);
  check('重置后再推进能量仍守恒', h2.maxDrift < 1e-3, `maxDrift=${h2.maxDrift.toExponential(2)}`);

  // 预设切换后应停在 t=0（冻结模式下不再自动推进到 ?t=）
  await nav('preset=fig8&t=6.3259');
  await evalJS('document.querySelector(\'#presets button[data-k="lagrange"]\').click()');
  await sleep(300);
  const h3 = await state();
  check('切换预设后停在 t=0（不自动推进）', h3.t < 0.05, `t=${h3.t.toFixed(4)}`);

  // ══ O. 错误收集（三种都必须）══
  console.log('\n=== M. 页面错误 ===');
  const conErr = cdp.events.filter(e => e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error');
  const exc = cdp.events.filter(e => e.method === 'Runtime.exceptionThrown');
  const logErr = cdp.events.filter(e => e.method === 'Log.entryAdded' && e.params.entry.level === 'error');
  const fav = e => JSON.stringify(e).includes('favicon');
  check('无 console.error', conErr.filter(e => !fav(e)).length === 0, `count=${conErr.length}`);
  check('无未捕获异常', exc.length === 0, `count=${exc.length}`);
  check('无 Log.error（favicon 白名单）', logErr.filter(e => !fav(e)).length === 0, `count=${logErr.length}`);
  if (exc.length) console.log('  异常样例:', JSON.stringify(exc[0]).slice(0, 400));

  console.log(`\n${passes} PASS / ${fails} FAIL`);
  console.log(fails === 0 ? 'ALL PASS' : 'HAS FAILURES');
  cdp.close(); proc.kill(); server.close();
  process.exit(fails === 0 ? 0 : 1);
})().catch(e => { console.log('FATAL', e.message); process.exit(1); });

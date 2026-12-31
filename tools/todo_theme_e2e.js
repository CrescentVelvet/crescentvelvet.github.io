#!/usr/bin/env node
/* 待办清单（_pages/todo_list.html）主题与连线回归：零依赖，CDP 直驱本机 Edge/Chrome。
 *
 * 覆盖：
 *  - 五方案切换（主题值 / 节点与连线计数 / defs / aria-pressed / 横向溢出）
 *  - 星图（主题 b）：420 颗背景远星、折线顶点与连线星点坐标一致、折线有明显折角、
 *    远星静态/闪烁混合与生灭换位、根节点 b-meta 动态计数、
 *    叶子无空 b-meta、滚轮缩放时星场整层 transform + 星点 scale 反补偿
 *  - localStorage 主题持久化、390px 窄屏无横向溢出、选中节点打开编辑器、根节点折叠
 *  - 421 节点大树：连线 pathLength=1、入场动画结束 dashoffset=0、主题切换耗时记录
 *  - 清单筛选、勾选、撤销重做、折叠添加、拖拽位移、加密草稿与导出回读
 *
 * 约定：屏蔽外部字体（fonts.googleapis/gstatic）；favicon 404 白名单；
 * 错误收集含 Runtime.exceptionThrown / Log.entryAdded / Runtime.consoleAPICalled。
 *
 * 运行：node tools/todo_theme_e2e.js
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const { spawn } = require('child_process');

const REPO = path.resolve(__dirname, '..');
const OUT_DIR = path.join(REPO, '.workbuddy', 'tmp');

const BROWSERS = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
];

// ── 合成夹具（不依赖任何真实数据）──
const SMALL_JSON = JSON.stringify({
    title: '全部任务',
    children: [
        { title: '工作', children: [
            { title: '写周报', status: 'doing' },
            { title: '回邮件', status: 'done' },
        ] },
        { title: '生活', status: 'todo' },
    ],
});
function bigJson() {
    const root = { title: '全部任务', children: [] };
    for (let p = 0; p < 20; p++) {
        const parent = { title: '分组' + (p + 1), children: [] };
        for (let l = 0; l < 20; l++) {
            parent.children.push({ title: '任务' + (p + 1) + '-' + (l + 1), status: ['todo', 'doing', 'done', 'dropped'][l % 4] });
        }
        root.children.push(parent);
    }
    return JSON.stringify(root);   // 1 + 20 + 400 = 421 节点，420 条连线
}
const BIG_JSON = bigJson();
let currentFixture = SMALL_JSON;
let encryptedFixture = null;

// ── 静态服务器：页面去 front matter；密文 404 强制走明文夹具 ──
function pageHtml() {
    const raw = fs.readFileSync(path.join(REPO, '_pages', 'todo_list.html'), 'utf8');
    return raw.replace(/^---[\s\S]*?---\r?\n/, '')
        .replace(/\{\{ '([^']+)' \| relative_url \}\}/g, '$1');
}
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json' };
function startServer() {
    const srv = http.createServer((req, res) => {
        const u = decodeURIComponent(req.url.split('?')[0]);
        if (u === '/' || u === '/todo_list.html' || u === '/_pages/todo_list.html') {
            res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store' });
            return res.end(pageHtml());
        }
        if (u === '/assets/data/todo_list.json') {
            res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
            return res.end(currentFixture);
        }
        if (u === '/assets/data/todo_list.enc' || u === '/assets/data/key.envelope') {
            if (encryptedFixture) {
                res.writeHead(200, {'Cache-Control':'no-store'});
                return res.end(u.endsWith('.enc') ? encryptedFixture.data : encryptedFixture.env);
            }
            res.writeHead(404); return res.end('404');   // 强制明文模式
        }
        if (u.startsWith('/assets/js/')) {
            const f = path.join(REPO, u);
            if (f.startsWith(REPO) && fs.existsSync(f) && !fs.statSync(f).isDirectory()) {
                res.writeHead(200, { 'Content-Type': MIME['.js'], 'Cache-Control': 'no-store' });
                return res.end(fs.readFileSync(f));
            }
        }
        res.writeHead(404); res.end('404 ' + u);
    });
    return new Promise(r => srv.listen(0, '127.0.0.1', () => r({ srv, port: srv.address().port })));
}

// ── 最小 CDP 客户端（Node >= 22 内置 WebSocket）──
const sleep = ms => new Promise(r => setTimeout(r, ms));
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map(); }
    static async connect(url) {
        const ws = new WebSocket(url);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); });
        const c = new CDP(ws);
        ws.onmessage = ev => {
            const msg = JSON.parse(ev.data);
            if (msg.id && c.pending.has(msg.id)) {
                const p = c.pending.get(msg.id);
                c.pending.delete(msg.id);
                msg.error ? p.rej(new Error(msg.method + ' ' + JSON.stringify(msg.error))) : p.res(msg.result);
            } else if (msg.method) {
                (c.handlers.get(msg.method) || []).forEach(h => h(msg.params));
            }
        };
        return c;
    }
    on(method, fn) {
        if (!this.handlers.has(method)) this.handlers.set(method, []);
        this.handlers.get(method).push(fn);
    }
    send(method, params = {}) {
        const id = ++this.id;
        this.ws.send(JSON.stringify({ id, method, params }));
        return new Promise((res, rej) => {
            this.pending.set(id, { res, rej });
            setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); rej(new Error('timeout: ' + method)); } }, 60000);
        });
    }
}
async function launchBrowser() {
    const exe = BROWSERS.find(p => fs.existsSync(p));
    if (!exe) throw new Error('找不到 Edge/Chrome 可执行文件');
    const port = await new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
    const proc = spawn(exe, [
        '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
        '--disable-extensions', '--mute-audio', '--window-size=1280,900',
        '--user-data-dir=' + fs.mkdtempSync(path.join(os.tmpdir(), 'todo-e2e-')),
        '--remote-debugging-port=' + port, 'about:blank',
    ], { stdio: 'ignore' });
    let targets = null;
    for (let i = 0; i < 100; i++) {
        try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; }
        catch (e) { await sleep(200); }
    }
    if (!targets) throw new Error('无法连接浏览器 DevTools');
    const page = targets.find(t => t.type === 'page');
    const cdp = await CDP.connect(page.webSocketDebuggerUrl);
    return { proc, cdp };
}

// ── 断言辅助 ──
let failures = 0;
const notes = [];
function check(name, cond, detail) {
    if (cond) console.log('  OK   ' + name);
    else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}

// 折线顶点与连线星点坐标一致性（页面内执行，limit=抽样条数，0=全部）
const VERTEX_EXPR = `(function (limit) {
    let links = [...document.querySelectorAll('path.link[data-constellation]')];
    if (limit > 0) links = links.slice(0, limit);
    let bad = 0, total = 0;
    for (const path of links) {
        const to = path.getAttribute('data-to-id');
        const verts = path.getAttribute('d').split(/[ML]\\s+/).slice(1).map(p => p.trim().split(/\\s+/).map(Number));
        const mids = verts.slice(1, -1);
        const rs = [...path.parentNode.querySelectorAll('.b-route-star[data-to-id="' + to + '"]')];
        rs.sort((a, b) => (+a.getAttribute('data-route-index')) - (+b.getAttribute('data-route-index')));
        if (rs.length !== mids.length) { bad++; continue; }
        rs.forEach((star, i) => {
            const m = /translate\\(([-0-9.]+),([-0-9.]+)\\)/.exec(star.getAttribute('transform') || '');
            total++;
            if (!m || Math.abs(+m[1] - mids[i][0]) > 0.2 || Math.abs(+m[2] - mids[i][1]) > 0.2) bad++;
        });
    }
    return { bad, total, links: links.length };
})`;

(async () => {
    const { srv, port } = await startServer();
    const { proc, cdp } = await launchBrowser();
    const errors = [];
    cdp.on('Runtime.exceptionThrown', p => errors.push('exception: ' + ((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text)));
    cdp.on('Log.entryAdded', p => {
        const e = p.entry;
        if (e.level === 'error' && !/favicon|Failed to load resource|ERR_BLOCKED_BY_CLIENT/.test(e.text || '')) errors.push('log: ' + e.text);
    });
    cdp.on('Runtime.consoleAPICalled', p => {
        if (p.type !== 'error') return;
        const text = p.args.map(a => (a.value !== undefined ? a.value : a.description)).join(' ');
        if (/favicon|Failed to load resource|ERR_BLOCKED_BY_CLIENT/.test(text)) return;
        errors.push('console.error: ' + text);
    });
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setBlockedURLs', { urls: ['*fonts.googleapis.com*', '*fonts.gstatic.com*'] });

    const evalJs = async (expr) => {
        const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true });
        if (r.exceptionDetails) throw new Error('evaluate: ' + (r.exceptionDetails.text || '') + ' :: ' + expr.slice(0, 100));
        return r.result.value;
    };
    const waitFor = async (expr, label, timeout) => {
        const t0 = Date.now();
        while (Date.now() - t0 < (timeout || 15000)) {
            try { if (await evalJs(expr)) return; } catch (e) { /* 导航期间上下文重建，继续等 */ }
            await sleep(120);
        }
        throw new Error('waitFor 超时: ' + label);
    };
    async function click(selector) {
        const point = await evalJs(`(() => {
            const el = document.querySelector(${JSON.stringify(selector)});
            const r = el.getBoundingClientRect(), x = r.left+r.width/2, y = r.top+r.height/2;
            return el.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
        })()`);
        if (!point) throw Error('无法点击 ' + selector);
        for (const type of ['mousePressed','mouseReleased']) {
            await cdp.send('Input.dispatchMouseEvent', {type,...point,button:'left',clickCount:1});
        }
    }
    async function clickTheme(theme) {
        await click('#settings');
        await click('[data-theme-choice="' + theme + '"]');
        await click('#settings');
    }
    async function press(key, code) {
        for (const type of ['keyDown','keyUp']) {
            await cdp.send('Input.dispatchKeyEvent', {
                type,key,code:key,windowsVirtualKeyCode:code,
                text:key==='Enter' && type==='keyDown' ? '\r' : ''
            });
        }
    }
    const input = text => cdp.send('Input.insertText',{text});
    async function reload() {
        await evalJs('window.__leaving = true');
        await cdp.send('Page.reload',{});
        await waitFor('!window.__leaving && document.readyState !== "loading"', '新文档');
    }

    try {
        // ── 小夹具：五方案切换 ──
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/todo_list.html` });
        await waitFor(`document.querySelectorAll('.task-row').length === 3`, '默认未完成列表');
        check('清单按叶子汇总待办和已完成', await evalJs(`
            document.querySelector('#progressText').textContent==='2 项未完成 · 1 项已完成' &&
            !document.querySelector('.branch select') && document.querySelectorAll('.task-row:not(.branch)').length===2`));
        await click('.task-row.doing .mark');
        check('勾选后只剩生活',await evalJs("document.querySelectorAll('.task-row').length===1 && document.querySelector('.task-name').textContent==='生活'"));
        await click('#undo');
        check('撤销还原进行中',await evalJs("document.querySelector('.task-row.doing.chosen .task-name').textContent==='写周报'"));
        await click('#redo');
        check('重做后计数正确',await evalJs("document.querySelector('#progressText').textContent==='1 项未完成 · 2 项已完成'"));
        await click('#undo');
        await click('#search');
        await input('周报');
        check('搜索保留上级路径',await evalJs("Array.from(document.querySelectorAll('.task-name'),e=>e.textContent).join('/')==='工作/写周报'"));
        await press('Escape',27);
        await input('邮件');
        check('全局搜索包含已完成任务',await evalJs("document.querySelector('.task-row.done .task-name').textContent==='回邮件'"));
        await press('Escape',27);
        check('清空搜索后恢复原筛选条件',await evalJs("document.querySelector('#filter').value==='open' && !document.querySelector('.task-row.done')"));
        await click('.rail-item');
        await click('#viewMap');
        await waitFor(`document.querySelectorAll('.bubble').length === 5`, '小夹具渲染');
        await waitFor(`document.querySelector('svg.mindmap').classList.contains('ready')`, 'ready');

        for (const theme of ['a', 'b', 'c', 'd', 'original']) {
            await clickTheme(theme);
            await sleep(250);
            const s = await evalJs(`({
                theme: document.body.dataset.theme,
                nodes: document.querySelectorAll('.bubble').length,
                links: document.querySelectorAll('.link').length,
                defs: document.querySelectorAll('#mindmap defs').length,
                pressed: document.querySelector('[data-theme-choice="' + document.body.dataset.theme + '"]').getAttribute('aria-pressed'),
                overflowX: document.documentElement.scrollWidth > window.innerWidth
            })`);
            check(`主题 ${theme} 切换`, s.theme === theme && s.nodes === 5 && s.links === 4 && s.defs === 1 && s.pressed === 'true' && !s.overflowX, JSON.stringify(s));
        }

        // ── 星图专项 ──
        await clickTheme('b');
        await sleep(300);
        const b = await evalJs(`({
            linkCount: document.querySelectorAll('path.link[data-constellation]').length,
            rootMeta: (document.querySelector('.bubble.root').parentNode.querySelector(':scope > .b-meta') || {}).textContent,
            parentMetas: [...document.querySelectorAll('.node.parent')].filter(n => !n.querySelector(':scope > .bubble.root')).map(n => n.querySelector(':scope > .b-meta').textContent),
            leafMeta: document.querySelectorAll('.node.leaf .b-meta').length,
            bgStars: document.querySelectorAll('.b-bg-star').length,
            noR: [...document.querySelectorAll('.b-bg-star')].filter(c => { const m = /scale\\(([-0-9.]+)\\)/.exec(c.getAttribute('transform') || ''); return !(m && +m[1] > 0); }).length,
            nodeStars: document.querySelectorAll('.b-node-star').length,
            layerTransform: document.querySelector('.b-space-layer').getAttribute('transform')
        })`);
        check('星图星座连线数量', b.linkCount === 4, 'links=' + b.linkCount);
        check('根节点 b-meta 动态计数 PLAN / 5 STARS', b.rootMeta === 'PLAN / 5 STARS', b.rootMeta);
        check('父节点 SECTOR 标记', b.parentMetas.length === 1 && b.parentMetas[0] === 'SECTOR 01', JSON.stringify(b.parentMetas));
        check('叶子无空 b-meta', b.leafMeta === 0, 'leafMeta=' + b.leafMeta);
        check('背景远星 420 颗且均有有效 scale', b.bgStars === 420 && b.noR === 0, `stars=${b.bgStars} noR=${b.noR}`);
        check('节点星 5 颗', b.nodeStars === 5, 'nodeStars=' + b.nodeStars);
        check('星场层 transform 已建立', /translate\(/.test(b.layerTransform || '') && /scale\(/.test(b.layerTransform || ''), String(b.layerTransform));

        const vSmall = await evalJs(VERTEX_EXPR + '(0)');
        check('折线顶点与连线星点一致', vSmall.bad === 0 && vSmall.total > 0, JSON.stringify(vSmall));

        const starIn = await evalJs(`(() => {
            let outside = 0;
            document.querySelectorAll('.b-node-star').forEach(st => {
                const rect = st.parentNode.querySelector(':scope > rect.bubble');
                if (!rect) return;
                const m = /translate\\(([-0-9.]+)/.exec(st.getAttribute('transform') || 'translate(0)');
                const sx = +m[1];
                const rx = +rect.getAttribute('x'), rw = +rect.getAttribute('width');
                if (sx < rx - 0.5 || sx > rx + rw + 0.5) outside++;
            });
            return outside;
        })()`);
        check('节点星在 pill 内', starIn === 0, 'outside=' + starIn);

        // 折线必须真"折"：每个顶点偏离端点连线 >6px
        const zigzag = await evalJs(`(() => {
            let checked = 0, bent = 0;
            document.querySelectorAll('path.link[data-constellation]').forEach(p => {
                const v = p.getAttribute('d').split(/[ML]\\s+/).slice(1).map(s => s.trim().split(/\\s+/).map(Number));
                if (v.length < 3) return;
                const x1 = v[0][0], y1 = v[0][1], dx = v[v.length-1][0] - x1, dy = v[v.length-1][1] - y1;
                const len = Math.hypot(dx, dy) || 1;
                checked++;
                for (let i = 1; i < v.length - 1; i++) {
                    if (Math.abs((v[i][0] - x1) * dy - (v[i][1] - y1) * dx) / len > 6) { bent++; break; }
                }
            });
            return { checked, bent };
        })()`);
        check('折线顶点有明显折角', zigzag.checked > 0 && zigzag.bent === zigzag.checked, JSON.stringify(zigzag));

        // 远星：静态/闪烁混合 + 生灭（~0.8s 一批换位置）
        const mix = await evalJs(`({ total: document.querySelectorAll('.b-bg-star').length, statics: document.querySelectorAll('.b-bg-star.static').length })`);
        check('远星静态/闪烁混合', mix.statics > 80 && mix.statics < mix.total - 80, JSON.stringify(mix));
        const snapBefore = await evalJs(`[...document.querySelectorAll('.b-bg-star')].map(s => s.getAttribute('transform')).join('|')`);
        await sleep(2600);
        const snapAfter = await evalJs(`[...document.querySelectorAll('.b-bg-star')].map(s => s.getAttribute('transform')).join('|')`);
        check('远星生灭：部分星点已换位置', snapBefore !== snapAfter);

        // ── 滚轮缩放：整层 transform + 星点 scale 反补偿（s = 1+(zoom-1)*0.045）──
        const viewOf = `(() => {
            const star = document.querySelector('.b-bg-star');
            const m = /scale\\(([-0-9.]+)\\)/.exec(star.getAttribute('transform') || '');
            return { scale: m ? +m[1] : 0, base: +star.getAttribute('data-scale'),
                w: +document.getElementById('mindmap').getAttribute('viewBox').split(' ')[2],
                transform: document.querySelector('.b-space-layer').getAttribute('transform') };
        })()`;
        const before = await evalJs(viewOf);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 640, y: 450, deltaX: 0, deltaY: -240 });
        await sleep(300);
        const after = await evalJs(viewOf);
        const s1 = 1 + (before.w / after.w - 1) * 0.045;   // 初始 zoom=1
        check('缩放后星场 transform 更新', after.transform !== before.transform, after.transform);
        check('星点 scale 反补偿 scale=base/s', Math.abs(after.scale - after.base / s1) < 0.01,
            `scale=${after.scale} 期望~${(after.base / s1).toFixed(4)} (s=${s1.toFixed(4)})`);
        check('星点位置由层 transform 承载', after.transform.indexOf('scale(' + s1.toFixed(4) + ')') >= 0, after.transform);

        // ── localStorage 持久化 ──
        await clickTheme('d');
        await sleep(200);
        await reload();
        await waitFor(`document.body.dataset.theme === 'd' && document.querySelectorAll('.bubble').length === 5`, '主题持久化');
        check('reload 后主题持久化为 d', true);

        // ── 交互：选中打开编辑器、根节点折叠 ──
        await click('.bubble.root');
        check('单击只选中根节点',await evalJs(`document.querySelector('.bubble.root').parentNode.matches('.selected:not(.collapsed)')`));
        await click('.node.selected > .fold');
        await sleep(120);
        const it = await evalJs(`({
            selected: !!document.querySelector('.node.selected'),
            collapsed: document.querySelector('.bubble.root').closest('.node').classList.contains('collapsed'),
            editorShown: document.getElementById('editor').style.display !== 'none'
        })`);
        check('选中根节点：编辑器打开并折叠', it.selected && it.collapsed && it.editorShown, JSON.stringify(it));
        await click('.node.selected > .fold');
        await sleep(120);
        check('再次点击展开', await evalJs(`!document.querySelector('.bubble.root').closest('.node').classList.contains('collapsed')`));

        // ── 390px 窄屏 ──
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
        await sleep(150);
        for (const theme of ['original', 'a', 'b', 'c', 'd']) {
            await clickTheme(theme);
            await sleep(150);
            check(`390px 主题 ${theme} 无横向溢出`, !(await evalJs(`document.documentElement.scrollWidth > window.innerWidth`)));
        }
        await cdp.send('Emulation.clearDeviceMetricsOverride');

        // ── 421 节点大树 ──
        currentFixture = BIG_JSON;
        await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/todo_list.html` });
        await waitFor(`document.querySelectorAll('.bubble').length === 421`, '大夹具渲染', 20000);
        const t0 = performance.now();
        await clickTheme('b');
        const switchMs = performance.now()-t0;
        await waitFor(`document.querySelectorAll('.link').length === 420 && document.querySelector('svg.mindmap').classList.contains('ready')`, '大树 ready', 20000);
        await sleep(900);   // dashoffset 过渡 .7s
        const big = await evalJs(`(() => {
            const paths = [...document.querySelectorAll('path.link')];
            const layer = document.querySelector('.b-space-layer');
            return {
                nodes: document.querySelectorAll('.bubble').length,
                links: paths.length,
                bad: paths.filter(p => p.getAttribute('pathLength') !== '1' || getComputedStyle(p).strokeDashoffset !== '0px').length,
                rootMeta: (document.querySelector('.bubble.root').parentNode.querySelector(':scope > .b-meta') || {}).textContent,
                bgStars: document.querySelectorAll('.b-bg-star').length,
                transform: layer ? layer.getAttribute('transform') : null
            };
        })()`);
        check('421 节点 / 420 连线', big.nodes === 421 && big.links === 420, JSON.stringify({ nodes: big.nodes, links: big.links }));
        check('连线 pathLength=1 且入场动画完成', big.bad === 0, 'bad=' + big.bad);
        check('大树根节点 b-meta 动态计数 PLAN / 421 STARS', big.rootMeta === 'PLAN / 421 STARS', big.rootMeta);
        check('大树星场 420 颗且有 transform', big.bgStars === 420 && /scale\(/.test(big.transform || ''), `stars=${big.bgStars}`);
        const vBig = await evalJs(VERTEX_EXPR + '(80)');
        check('大树折线顶点与连线星点一致（抽样 80 条）', vBig.bad === 0, JSON.stringify(vBig));
        notes.push(`大树打开设置、切到星图、关闭设置共 ${switchMs.toFixed(0)}ms`);

        await click('#fit');
        await sleep(250);
        const rootX = () => evalJs("document.querySelector('.bubble.root').getBoundingClientRect().x");
        const startX = await rootX();
        for (const [type,x,buttons] of [['mousePressed',860,1],['mouseMoved',960,1],['mouseReleased',960,0]]) {
            await cdp.send('Input.dispatchMouseEvent',{type,x,y:360,button:'left',buttons,clickCount:1});
        }
        const movement = await rootX()-startX;
        check('大树全览横拖 100px，同步平移 100px',Math.abs(movement-100)<.5,String(movement));
        notes.push('大树横向位移 '+movement.toFixed(2)+'px');

        // 仅测试密钥和测试数据。真实密文和信封绝不由此服务器提供。
        const context = {window:{}, crypto, TextEncoder, TextDecoder, btoa, atob};
        require('node:vm').runInNewContext(fs.readFileSync(path.join(REPO,'assets/js/diary-crypto.js'),'utf8'), context);
        const lib=context.window.DiaryCrypto, key=lib.generateDek(), password=crypto.randomUUID();
        encryptedFixture={env:await lib.createEnvelope(key,password),data:await lib.encryptData(key,SMALL_JSON)};
        async function reopen() {
            await reload();
            await waitFor("document.activeElement.id==='pw'",'口令输入');
            check('解锁前未生成标题',await evalJs("!document.querySelector('.task-name,.bubble')"));
            await input(password);
            await press('Enter',13);
            await waitFor("!document.body.classList.contains('locked')",'解锁');
        }
        await click('#viewList');
        await reopen();
        await cdp.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
        await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
        await sleep(300);
        const touchPoint=await evalJs(`(() => {
            const el=document.querySelector('.task-row.doing .mark'),r=el.getBoundingClientRect();
            const x=r.left+r.width/2,y=r.top+r.height/2;
            return el.contains(document.elementFromPoint(x,y)) ? {x,y}:null;
        })()`);
        check('窄屏可直接触及任务',!!touchPoint);
        await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[touchPoint]});
        await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
        await waitFor("document.querySelectorAll('.task-row').length===1",'触屏完成');
        await click('#undo');
        await click('#quickTitle');
        for (const title of ['测试任务甲','测试任务乙']) {
            await input(title);
            await press('Enter',13);
        }
        await waitFor("document.querySelector('#saveState').textContent.includes('已保存')",'加密草稿保存');
        check('连续录入保持焦点',await evalJs("document.activeElement.id==='quickTitle' && document.querySelectorAll('.task-row').length===5"));
        const draftKey='todo.draft.enc.v1';
        await sleep(150);
        const draft=await evalJs(`localStorage.getItem('${draftKey}')`);
        const expected=JSON.parse(SMALL_JSON);
        expected.children.push({title:'测试任务甲',status:'todo'},{title:'测试任务乙',status:'todo'});
        check('本机只保存加密内容',draft.startsWith('DIARYENC1:') && await evalJs("!JSON.stringify(localStorage).includes('测试任务')"));
        const recovered=JSON.parse(await lib.decryptData(key,draft));
        check('草稿逐字回读',recovered.data===JSON.stringify(expected,null,2));
        await reopen();
        check('刷新解锁后恢复两项',await evalJs("document.querySelectorAll('.task-row').length===5 && document.querySelector('#rows').innerText.includes('测试任务乙')"));
        await cdp.send('Emulation.clearDeviceMetricsOverride');
        await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false});
        await click('#viewMap');
        await sleep(750);
        await click('#btnTogglePanel');
        await click('.node.parent:not(:has(> .bubble.root)) > .fold');
        await click('.node.selected > .bubble');
        await press('Tab',9);
        check('收起编辑栏仍可直接命名',await evalJs("document.activeElement.id==='newTitle'"));
        await input('新增子项');
        await press('Enter',13);
        await sleep(350);
        check('新增后自动展开父项',await evalJs(`
            document.querySelector('.node.selected').querySelector(':scope > .lbl').textContent==='新增子项' &&
            !document.querySelector('.node.selected').closest('.collapsed')`));
        expected.children[0].children.push({title:'新增子项',status:'todo'});
        // 拦截测试下载，在内存中回读 Blob，避免污染下载目录。
        await evalJs(`(() => {
            const make=URL.createObjectURL;
            URL.createObjectURL=blob=>{blob.text().then(t=>window.__download=t);return make.call(URL,blob)};
            HTMLAnchorElement.prototype.click=function(){window.__name=this.download};
        })()`);
        await click('#btnExport');
        await waitFor('!!window.__download','导出内容');
        const exported=await evalJs("window.__download");
        check('导出文件名和解密后 JSON 逐字一致',await evalJs("window.__name==='todo_list.enc'") &&
            await lib.decryptData(key,exported)===JSON.stringify(expected,null,2));
        await click('#btnTogglePanel');
        await click('#selTitle');
        await evalJs("window.__activeNode=document.querySelector('.node.selected')");
        await input('补充');
        check('标题输入期间保留节点',await evalJs("window.__activeNode===document.querySelector('.node.selected') && window.__activeNode.querySelector(':scope > .lbl').textContent==='新增子项'"));
        await press('Enter',13);
        check('确认后更新原节点',await evalJs("window.__activeNode===document.querySelector('.node.selected') && window.__activeNode.querySelector(':scope > .lbl').textContent===document.querySelector('#selTitle').value && document.querySelector('#selTitle').value.includes('补充')"));
        await press('3',51);
        check('状态键仅更新原节点',await evalJs("window.__activeNode===document.querySelector('.node.selected.done')"));
        await click('#viewList');
        await click('#newGroup');
        await input('演示分组');
        await click('#firstTask');
        await input('组内任务');
        await press('Enter',13);
        check('新建分组并定位到首项',await evalJs("document.querySelector('#sectionTitle').textContent==='演示分组' && document.querySelector('.task-name').textContent==='组内任务'"));
        await click('#undo');
        check('建组与首项同一步撤销',await evalJs("!document.querySelector('#groups').textContent.includes('演示分组') && !document.querySelector('#rows').textContent.includes('组内任务')"));
        check('页面错误为 0', errors.length === 0, errors.slice(0, 3).join(' | '));
    } catch (e) {
        failures++;
        console.log('  FAIL 运行异常: ' + (e && e.stack || e));
        try {
            fs.mkdirSync(OUT_DIR, { recursive: true });
            const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(OUT_DIR, 'todo_theme_e2e_fail.png'), Buffer.from(shot.data, 'base64'));
            console.log('  失败截图已保存到 .workbuddy/tmp/todo_theme_e2e_fail.png');
        } catch (_) { /* 截图失败不掩盖原始错误 */ }
    } finally {
        try { proc.kill(); } catch (_) {}
        srv.close();
    }

    notes.forEach(n => console.log('  note ' + n));
    console.log(failures === 0 ? 'ALL PASS' : `FAILURES: ${failures}`);
    process.exit(failures ? 1 : 0);
})();

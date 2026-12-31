#!/usr/bin/env node
// 蝴蝶谷逻辑回归。直接使用游戏里的纯战斗函数，不依赖浏览器或计时器。
// 运行 node tools/tower_defense_test.js
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const html = fs.readFileSync(path.resolve(__dirname, '../_pages/tower_defense.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
new Function(script);
const boundary = script.indexOf('// 画布基于固定世界单位');
assert.ok(boundary > 0, '找不到纯战斗逻辑边界');
const api = new Function(script.slice(0, boundary) +
    ';return {FAMILIES,MAPS,FOES,STEP,plan,fresh,tower,stats,makeMob,begin,shoot,sweep,tick,orderSkill,transact,wound,advanceFlights,curve,growthCost,waveGroups,practice,archerResult};')();
const {FAMILIES, MAPS, FOES, STEP, plan, fresh, tower, stats, makeMob, begin, shoot, sweep, tick,
    orderSkill, transact, wound, advanceFlights, curve, growthCost, waveGroups, practice, archerResult} = api;
let checks = 0;
function eq(actual, expected, message) {
    assert.deepEqual(actual, expected, message);
    checks++;
}
const ids = FAMILIES.flatMap(d => [d.key, ...d.branches.map(b => b.key)]);
eq(new Set(ids).size, 44);
eq(FAMILIES.map(d => d.branches.length), Array(11).fill(3));
eq(MAPS.map(m => m.waves.length), [8, 9, 10]);
for (const map of MAPS) {
    for (let i = 0; i < map.waves.length; i++) {
        const queue = plan(map, i);
        eq(queue.every((o, n) => FOES[o.key] && map.roads[o.lane] &&
            (!n || o.time >= queue[n - 1].time)), true);
    }
    eq(plan(map, map.waves.length - 1).filter(o => o.key === 'k').length, 1);
}

// 同一片五目标阵列，对照每个目标的首轮弹体全部落地与首步区域伤害快照。初始血量固定为 2000。
const firstVolley = {
    archer: '0/0/0/0/22 0/0/0/0/74 0/0/63/63/63 0/0/0/74/74',
    artillery: '0/0/61/61/61 0/228/228/228/228 126/63/267/267/267 0/0/204/204/204',
    ice: '0/0/0/0/24 0/80/80/80/80 0/0/0/0/80 39/39/39/39/39',
    tesla: '0/0/24/32/43 248/222/196/170/144 0/0/490/490/490 76/76/76/76/76',
    fire: '0/0/0/6/37 0/0/0/0/104 48/72/72/72/48 0/0/0/20/124',
    wind: '0/0/0/0/27 77/77/77/77/77 119/119/119/119/119 50/50/50/50/50',
    sheep: '0/0/0/0/43 0/0/0/0/144 144/144/144/144/144 95/95/95/95/95',
    missile: '92/92/0/0/0 240/360/360/360/240 887/887/887/887/887 958/0/0/0/0',
    laser: '0/0/0/0/22 0/0/0/0/99 0/0/0/0/73 51/51/51/0/73',
    magnet: '0/20/20/20/32 0/92/92/92/144 68/68/68/68/107 68/146/156/165/214',
    resonance: '28/28/28/47/47 94/226/226/226/226 94/158/158/158/158 94/158/158/158/158'
};
// 固定原先首击用的五个采样点，避免修改第一关道路时改变基准靶位。
const fixturePath = curve([[-12,134],[74,134],[110,119],[179,67],[235,61],[294,86],[354,130],[405,134]]);
for (const d of FAMILIES) {
    for (let branch = 0; branch <= 3; branch++) {
        const s = fresh(0);
        s.map = {...s.map, roads: [fixturePath]};
        s.number = 1;
        s.pads = [{t: tower({x: 60, y: 95}, d.i)}, {t: tower({x: 125, y: 95}, d.i)}];
        const t = s.pads[0].t;
        if (branch) {
            s.gold = 2000;
            eq(transact(s, 0, 'evolve', branch), false);
            eq(transact(s, 0, 'upgrade'), true);
            eq(transact(s, 0, 'upgrade'), true);
            eq(transact(s, 0, 'evolve', branch), true);
            eq(transact(s, 0, 'evolve', 1), false);
            eq(stats(t).key, d.branches[branch - 1].key);
            eq(s.gold + t.cost, 2000 + d.cost);
        }
        for (let i = 0; i < 5; i++) {
            const e = makeMob(s, 'm', 0, 50 + 10*i);
            e.hp = e.max = 2000;
        }
        shoot(s, t);
        const delayed = [1, 7].includes(t.f) || (t.f === 0 && branch !== 3);
        eq(s.flights.length, delayed ? (t.f === 0 && branch === 2 ? 3 : 1) : 0);
        if (delayed) {
            eq(s.mobs.map(e => e.hp), [2000, 2000, 2000, 2000, 2000]);
            for (let frame = 0; frame < 80; frame++) advanceFlights(s, STEP);
            eq(s.flights.length, 0);
        }
        sweep(s, STEP);
        eq(s.mobs.map(e => 2000 - e.hp).join('/'), firstVolley[d.key].split(' ')[branch], stats(t).key);
    }
}
for (const level of [1, 2, 3]) {
    const s = fresh(0);
    const t = tower({x: 60, y: 95}, 2);
    t.lv = level;
    const e = makeMob(s, 'g', 0, 70);
    shoot(s, t);
    eq(Math.round(100 * e.slow), [36, 42, 48][level - 1]);
}
{
    const s = fresh(0);
    eq(transact(s, 2, 'build', 0), true);
    eq(transact(s, 2, 'build', 0), false);
    eq(transact(s, 3, 'build', 7), false);
    eq(s.gold, 110);
    eq(transact(s, 2, 'sell'), true);
    eq(s.gold, 190);
    begin(s);
    eq(transact(s, 0, 'sell'), true);
    eq(s.gold, 250);
    const e = makeMob(s, 'g', 0, 210);
    wound(s, e, 9999, null);
    wound(s, e, 9999, null);
    eq(s.gold, 272);
    eq(s.mobs.map(e => e.key), ['g', 'm', 'm']);
    eq(orderSkill(s, 'guard', e), true);
    eq(orderSkill(s, 'guard', e), false);
    eq(s.guards.length, 2);
    eq(orderSkill(s, 'meteor', e), true);
    eq(orderSkill(s, 'meteor', e), false);
    eq(s.kills, 3);
}
// 导弹从离开发射架到命中前不能提前扣血，独立检查飞行时间、分裂与核爆。
for (const branch of [0, 1, 2, 3]) {
    const s = fresh(0);
    const t = tower({x: 60, y: 95}, 7);
    t.lv = branch ? 3 : 1;
    t.branch = branch;
    const target = makeMob(s, 'b', 0, 80);
    target.hp = target.max = 2000;
    shoot(s, t);
    eq(s.flights.map(m => m.key), ['missile', 'missile_cluster', 'missile_nuke', 'missile_precision'].slice(branch, branch + 1));
    const steps = [57, 30, 76, 42][branch];
    for (let frame = 1; frame < steps; frame++) advanceFlights(s, STEP);
    eq([target.hp, s.flights.length, s.zones.length], [2000, 1, 0]);
    advanceFlights(s, STEP);
    if (branch === 1) {
        eq(s.flights.map(m => m.index), [0, 1, 2, 3, 4]);
        eq(target.hp, 2000);
        for (let frame = 0; frame < 36; frame++) advanceFlights(s, STEP);
    }
    eq([target.hp, s.flights.length], [[1908, 0], [1400, 0], [1168, 0], [1042, 0]][branch]);
    if (branch === 2) {
        eq(s.fx.map(v => v.type), ['mushroom']);
        eq(s.zones.map(z => [z.kind, z.r, z.time]), [['radiation', 47, 4]]);
        sweep(s, STEP);
        eq(target.hp, 1113);
        for (let frame = 0; frame < 240; frame++) sweep(s, STEP);
        eq(s.zones.length, 0);
    }
}
{
    const s = fresh(0);
    const target = makeMob(s, 'm', 0, 80);
    const t = tower({x: 60, y: 95}, 7);
    s.pads[0].t = t;
    shoot(s, t);
    wound(s, target, 9999, null);
    eq(transact(s, 0, 'sell'), true);
    for (let i = 0; i < 57; i++) advanceFlights(s, STEP);
    eq([s.flights.length, s.kills, s.gold], [0, 1, 361]);
}

// 地图前移岔口后第三个目标进入第二座钟塔的 77 射程，单独测量新几何。
{
    const s = fresh(0);
    s.number = 1;
    s.pads = [{t: tower({x: 60, y: 95}, 10)}, {t: tower({x: 125, y: 95}, 10)}];
    for (let i = 0; i < 5; i++) {
        const e = makeMob(s, 'm', 0, 50 + 10*i);
        e.hp = e.max = 2000;
    }
    eq(s.mobs.map(e => Math.hypot(e.x - 125, e.y - 95) <= 77), [false, false, true, true, true]);
    shoot(s, s.pads[0].t);
    eq(s.mobs.map(e => 2000 - e.hp), [28, 28, 47, 47, 47]);
}
const waves = [1, 2, 3].map(i => waveGroups(MAPS[0], i)
    .map(g => [g.key, g.lane, g.count, Math.round(100 * g.time)]));
eq(waves, [
    [['m',0,15,0]],
    [['f',0,5,0],['f',1,5,58],['m',0,4,302],['m',1,4,360]],
    [['b',0,2,0],['w',1,5,58],['h',0,1,302],['g',1,1,750]]
]);
eq(plan(MAPS[0], 1).map(o => o.time), Array.from({length: 15}, (_, i) => i / 2));
for (const d of FAMILIES) {
    const t = tower({x: 0, y: 0}, d.i);
    const s = fresh(0);
    s.pads[0].t = t;
    s.gold = 2000;
    const total = growthCost(t);
    if (!d.i) eq(total, 270);
    for (const op of ['upgrade', 'upgrade', 'evolve']) {
        eq(transact(s, 0, op, 1), true);
        eq(growthCost(t), total - (2000 - s.gold));
    }
    eq(growthCost(t), 0);
    for (let b = 0; b < 4; b++) for (let form = 0; form < 3; form++) {
        const sample = practice(d.i, b, form);
        eq(sample.mobs.length, [1, 3, 5][form]);
        for (let j = 0; j < 210; j++) tick(sample);
        eq([sample.hp, sample.breaches], [12, []]);
        if (d.i === 0) eq([sample.pads[0].t.shots, sample.flights.length, sample.mobs.length], [6, 0, [1, 3, 5][form]]);
    }
}
// 同位置换成铁甲兽，验证穿透无视物理减伤，普通箭矢逐次取整。
for (const b of [1, 2, 3]) {
    const s = practice(0, b, 0);
    s.mobs[0].key = 'b';
    for (let step = 0; step < 210; step++) tick(s);
    eq([s.pads[0].t.shots, s.flights.length, s.trial.hits, 2000 - s.mobs[0].hp],
        [6, 0, 6, [4*44 + 2*178, 6*38, 6*74][b-1]]);
}
// 无甲靶独立对照：普攻 22，分支 74，多重每箭四舍五入为 63。
for (let form = 0; form < 3; form++) {
    const n = [1, 3, 5][form];
    const shots = 6 * Math.min(3, n), aligned = form === 2 ? 5 : 1;
    const results = [[132,132,6], [888,888,6], [63 * shots,378,shots], [444 * aligned,444,6 * aligned]];
    for (let b = 0; b < 4; b++) {
        const {total, primary, hits} = archerResult(b, form);
        eq([total, primary, hits], results[b]);
    }
}
// 每组从相同初态单独开波，出手计数归零。箭塔分支和预置炮塔的投入相同。
const clearSteps = [[691,655,536],[986,590,1066],[1111,1327,1172]];
for (let w = 2; w <= 4; w++) for (let b = 1; b <= 3; b++) {
    const s = fresh(0);
    s.number = w - 1;
    s.pads[0].t.lv = 3;
    s.pads[0].t.branch = b;
    begin(s);
    let steps = 0;
    while (s.phase === 'active' && steps < 5000) { tick(s); steps++; }
    eq([s.phase, steps, s.hp, s.gold - s.bonus - 190], ['ready', clearSteps[w-2][b-1], 12, [90,128,121][w-2]]);
}
{
    const s = fresh(0);
    s.pads.forEach(p => p.t = null);
    begin(s);
    for (let j = 0; j < 2000; j++) tick(s);
    eq([s.phase, s.hp, s.breaches.length], ['ready', 2, 8]);
    eq(s.breaches.map(e => [e.wave, e.key, e.lane, e.loss, Math.round(e.time * 60)]),
        [1289,1326,1364,1401,1438,1475,1711,1791].map((step,i) => [1, i < 6 ? 'm' : 'b', i < 6 ? 1 : 0, i < 6 ? 1 : 2, step]));
}
function campaign(index, evolve, opening = 0, focus = 0) {
    const s = fresh(index);
    for (let i = 0; i < s.map.waves.length; i++) {
        if (focus && i === 0) {
            eq(transact(s, 0, 'upgrade'), true);
            eq(transact(s, 0, 'upgrade'), true);
            eq([s.gold, growthCost(s.pads[0].t)], [40, 120]);
            eq(transact(s, 0, 'evolve', focus), false);
        }
        if (focus && i === 1) {
            eq(s.gold, 183);
            eq(transact(s, 0, 'evolve', focus), true);
            eq(s.gold, 63);
        }
        for (const [pad, family] of [[2,opening],[3,4],[4,3],[5,7],[6,0],[7,10]]) {
            transact(s, pad, 'build', family);
        }
        for (let rank = 0; rank < 2; rank++) {
            s.pads.forEach((p, id) => transact(s, id, 'upgrade'));
        }
        if (evolve) s.pads.forEach((p, id) => transact(s, id, 'evolve', 1));
        begin(s);
        for (let j = 0; j < 5000 && s.phase === 'active'; j++) tick(s);
        if (s.phase !== 'ready') break;
    }
    return [s.phase, s.number, s.hp, s.gold];
}
for (const b of [1, 2, 3]) eq(campaign(0, true, 0, b), ['won', 8, 12, 526]);
eq(campaign(0, false), ['won', 8, 12, 491]);
eq(campaign(0, true), ['won', 8, 12, 491]);
eq(campaign(1, true), ['won', 9, 12, 662]);
eq(campaign(2, false), ['lost', 10, 0, 1375]);
eq(campaign(2, true), ['won', 10, 11, 649]);
eq(campaign(2, true, 2), ['won', 10, 12, 765]);
console.log('蝴蝶谷逻辑回归通过，共 ' + checks + ' 项断言。');

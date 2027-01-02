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
    ';return {FAMILIES,MAPS,FOES,STEP,plan,fresh,tower,stats,makeMob,begin,shoot,sweep,tick,orderSkill,transact,wound,advanceRelays,advanceFlights,curve,growthCost,waveGroups,practice,archerResult,compareTrial,trialSteps,counters,isBoss,duel,camp,retryWave,rush,rally};')();
const {FAMILIES, MAPS, FOES, STEP, plan, fresh, tower, stats, makeMob, begin, shoot, sweep, tick,
    orderSkill, transact, wound, advanceRelays, advanceFlights, curve, growthCost, waveGroups, practice, archerResult, compareTrial, trialSteps, counters, isBoss, duel, camp, retryWave, rush, rally} = api;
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
    eq(plan(map, map.waves.length - 1).filter(o => isBoss(o)).length, 1);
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
    laser: '0/0/0/0/22 0/0/0/0/259 0/0/0/0/73 0/51/51/51/73',
    magnet: '10/10/10/32/10 92/92/92/144/92 68/68/68/68/107 136/146/156/214/165',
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
        // 固定靶先等本轮电弧、雷击、火种、羊毛弹和光束走完，再单独对照首步区域伤害。
        for (let i = 0; i < 80 && s.relays.length; i++) advanceRelays(s, STEP);
        eq(s.relays.length, 0);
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
        eq(sample.mobs.length, [1,2].includes(d.i) ? [1,4,1][form] :
            d.i === 6 ? [1,3,6][form] : d.i === 8 ? [1,1,6][form] :
            [5,9].includes(d.i) ? [5,4,5][form] : [3,4].includes(d.i) ? [1,7,7][form] : d.i === 10 ? 5 : d.i === 7 ? [1, 5, 5][form] : [1, 3, 5][form]);
        for (let j = 0; j < 210; j++) tick(sample);
        eq([sample.hp, sample.breaches], [12, []]);
        if (d.i === 0) eq([sample.pads[0].t.shots, sample.flights.length, sample.mobs.length], [6, 0, [1, 3, 5][form]]);
    }
}
// 导弹试射仅开火一次。按 60 步每秒记录每一枚子弹头到达的时刻，包含离开发射架的第一步。
const impactSteps = [[57], [56, 59, 61, 63, 66], [76], [42]];
const missileDamage = [
    // 每组为实际扣血、辐射、主靶扣血、溢出和击杀。精准导弹追加目标生命上限的 14%。
    [[92,0,92,0,0], [600,0,600,0,0], [1272,440,1272,0,0], [1518,0,1518,0,0]],
    [[92,0,92,0,0], [600,0,120,0,5], [240,120,120,757,2], [120,0,120,574,1]],
    [[92,0,92,0,0], [600,0,120,0,0], [3872,440,1272,728,4], [1042,0,1042,0,0]]
];
for (let form = 0; form < 3; form++) for (let b = 0; b < 4; b++) {
    const s = practice(7, b, form), t = s.pads[0].t, main = s.mobs[0];
    const hp = s.mobs.reduce((sum, e) => sum + e.hp, 0), landed = [];
    let fired;
    s.cues = [];
    const end = b === 2 ? 360 : 144;
    eq(trialSteps(7, b), end);
    for (let i = 1; i <= end; i++) {
        tick(s);
        if (!fired && t.shots) {
            fired = i;
            eq([i, s.flights.length, s.trial.total], [29, 1, 0]);
        }
        if (s.trial.landed === landed.length) continue;
        landed.push(i - fired + 1);
        if (b === 2) {
            const z = s.zones[0], explosion = s.fx.find(fx => fx.type === 'mushroom');
            eq([z.x, z.y, explosion.x, explosion.y], [main.x, main.y, main.x, main.y]);
            eq([Math.round(main.x - s.trial.aim.x), Math.round(s.trial.travel)], form === 1 ? [10,10] : [20,20]);
            eq([s.trial.total - s.trial.field, s.trial.field], [[832,55],[120,0],[3432,55]][form]);
        }
    }
    const a = s.trial;
    eq(landed, impactSteps[b]);
    eq([t.shots, s.flights.length, s.zones.length], [1,0,0]);
    eq([a.total, a.field, a.primary, a.excess, s.kills], missileDamage[form][b]);
    eq(a.total, hp - s.mobs.reduce((sum, e) => sum + e.hp, 0));
    eq(compareTrial(7, b, form, true), a.total);
    if (b === 2) eq(s.cues, ['liftoff', 'detonate']);
    if (b === 1) eq(s.cues, ['launch', 'split', ...Array(5).fill('hit')]);
}
// 5 只移动靶，同一笔投入切换沿路或跨路。每座邻塔主动出手，射击和传播共用实战代码。
const bellDamage = [
    [[168,658,846,658],[846,2824,2239,1940],[1324,5668,3448,2418],[1757,7757,3835,2851]],
    [[168,658,846,658],[846,2692,2239,2092],[1324,5536,3448,2570],[1710,7371,3816,2956]]
];
for (const across of [false, true]) for (let n = 0; n <= 3; n++) for (let b = 0; b < 4; b++) {
    const s = practice(10, b, n, across);
    eq(s.pads.map(p => p.t.lv), [b ? 3 : 1, ...Array(n).fill(1)]);
    eq(s.trial.cost, (b ? 530 : 120) + 120*n);
    const total = bellDamage[Number(across)][n][b];
    let slowed = 0;
    for (let i = 1; i <= 270; i++) {
        tick(s);
        slowed += s.mobs.filter(e => e.slow === .55 && e.slowTime > 0).length;
        if (i === 29 && n === 3 && b === 1) {
            eq(s.fx.filter(a => a.type === 'echo').map(a => [a.x, a.u]), [[28,85],[28,142],[85,199]]);
            eq(s.fx.filter(a => a.type === 'resonance_ramp').map(a => Math.round(1000*(a.life-a.max))), [0,140,245,350]);
        }
    }
    eq(s.pads.map(p => p.t.shots), Array(n+1).fill(3));
    eq([s.trial.total, compareTrial(10, b, n, across), s.mobs.reduce((sum, e) => sum + 3000-e.hp, 0)],
        [total, total, total]);
    eq(Math.round(s.trial.slow*60), slowed);
    eq(s.trial.field, b === 3 && across && n ? 216 : 0);
    if (n === 2 && across) {
        eq([s.trial.echo, slowed], [[456,0],[4178,0],[1930,1210],[996,0]][b]);
    }
}
// 炮冰共用一条路。分别核对五秒实扣血量、开火次数和搭档成本，切换搭档不能复用单塔缓存。
// 每行是塔系、是否配合、队形、四种形态的总伤害和炮击数。
for (const [f, pair, form, damage, volleys] of [
    [1, 0, 0, [61,600,1164,612], [1,2,2,3]],
    [1, 0, 1, [488,2712,2766,2040], [3,3,3,3]],
    [1, 0, 2, [74,484,700,366], [2,2,2,3]],
    [1, 1, 0, [194,720,1236,732], [2,2,2,3]],
    [1, 1, 1, [669,3456,2886,2160], [3,3,3,3]],
    [1, 1, 2, [231,894,1170,486], [3,3,3,3]],
    [2, 0, 0, [72,400,400,195], [0,0,0,0]],
    [2, 0, 1, [120,1360,400,663], [0,0,0,0]],
    [2, 0, 2, [120,400,400,195], [0,0,0,0]],
    [2, 1, 0, [194,522,583,317], [2,2,3,2]],
    [2, 1, 1, [669,1909,888,1212], [3,3,3,3]],
    [2, 1, 2, [231,511,511,306], [3,3,3,3]],
]) {
    const paired = Boolean(pair);
    for (let b = 0; b < 4; b++) {
        const s = practice(f, b, form, true, paired);
        eq(trialSteps(f, b), 300);
        eq(s.trial.cost, f === 1 ? (b ? 560 : 125) + 100*pair : (b ? 445 : 100) + 125*pair);
        for (let i = 0; i < 300; i++) tick(s);
        const loss = s.mobs.reduce((sum, e) => sum + 2000 - e.hp, 0);
        const cannon = s.pads.find(p => p.t.f === 1);
        eq([loss, s.trial.total, compareTrial(f, b, form, true, paired)], Array(3).fill(damage[b]));
        eq([cannon?.t.shots || 0, s.flights.length], [volleys[b], 0]);
        if (form === 1 && f === 1) {
            eq([s.trial.fire, s.trial.fragments, Math.round(s.trial.stunned * 60)],
                [b === 1 ? (paired ? 1296 : 1080) : 0, b === 2 ? 1134 : 0, b === 3 ? (paired ? 564 : 552) : 0]);
        }
        if (form === 0 && f === 2) {
            eq([s.trial.freezes, Math.round(s.trial.slow * 60)], [b === 2 ? 1 : 0, [233,272,152,272][b]]);
        }
    }
}

// 重炮出膛、飞行和命中分离。第 55 步命中移动中的第二只菇仔，三只各受 204 爆伤和 24 火伤。
{
    const s = practice(1, 1, 1);
    s.cues = [];
    for (let i = 1; i <= 55; i++) {
        tick(s);
        if (i === 29) {
            eq(s.cues, ['howitzer']);
            eq([s.flights[0].key, s.flights[0].duration, s.flights[0].e.id], ['artillery_blast', .44, 2]);
        }
        if (i === 54) eq([s.trial.total, s.zones.length, s.fx.length, s.flights.length], [0,0,0,1]);
    }
    const z = s.zones[0];
    eq([s.trial.total, s.trial.fire, s.flights.length], [684,72,0]);
    eq(s.mobs.map(e => e.hp), [1772,1772,1772,2000]);
    eq([Math.round(z.x), z.y, z.r, z.time], [137,70,32,3-STEP]);
    eq(s.fx.map(a => [a.type, a.x, a.y]), [['heavy',z.x,z.y],['crater',z.x,z.y]]);
    eq(s.cues, ['howitzer','boom']);
}

// 第三次连续命中封冻。冻结中照常受伤和重新蓄力，解除时只碎一次，碎片无附加伤害。
{
    const s = practice(2, 2, 2), e = s.mobs[0], t = s.pads[0].t;
    let spot;
    for (let i = 1; i <= 300; i++) {
        tick(s);
        if (i === 29 || i === 85) eq([t.focus, e.frozen], [i === 29 ? 1 : 2, 0]);
        if (i === 141) {
            eq([t.focus, e.frozen, e.hp, s.trial.freezes], [0,2,1760,1]);
            spot = e.x;
        }
        if (i === 260) eq([t.focus, Math.round(e.frozen * 60), e.x, e.hp], [2,1,spot,1600]);
        if (i === 261) {
            eq([e.frozen, Math.round((e.x-spot)*6000), e.hp], [0,832,1600]);
            eq(s.fx.filter(a => a.type === 'shatter').map(a => a.x), [spot]);
        }
    }
    eq([s.fx.length, e.hp, s.trial.freezes], [0,1600,1]);
}
{
    const s = practice(2, 2, 1), t = s.pads[0].t;
    shoot(s,t);
    shoot(s,t);
    s.mobs = s.mobs.filter(e => e.id !== t.mark);
    shoot(s,t);
    eq([t.focus, s.trial.freezes], [1,0]);
}
for (const boss of [false,true]) {
    const s = practice(2, 2, 2, true, true), e = s.mobs[0], t = s.pads[0].t, gun = s.pads[1].t;
    if (boss) e.key = 'k';
    s.cues = [];
    gun.lv = 3;
    gun.branch = 3;
    for (let i = 0; i < 3; i++) shoot(s,t);
    shoot(s,gun);
    for (let i = 0; i < 27; i++) advanceFlights(s,STEP);
    eq([e.frozen, e.stun], boss ? [.4,.18] : [2,1]);
    if (boss) {
        t.cd = gun.cd = 5;
        for (let i = 0; i < 24; i++) tick(s);
        eq([e.frozen, e.stun], [0,0]);
    } else {
        wound(s,e,9999,gun);
        wound(s,e,9999,gun);
        eq([e.hp, e.frozen, s.kills], [0,0,1]);
    }
    eq(s.cues.filter(k => k === 'shatter'), ['shatter']);
    eq(s.fx.filter(a => a.type === 'shatter').length, 1);
}

// 雷火试射。每行按塔系、一级箭塔、阵形列出五秒内四种形态的总扣血与本塔命中人数。
for (const [f, pair, form, damage, reached] of [
    [3, 0, 0, [129,576,980,304], [1,1,1,1]],
    [3, 0, 1, [396,2040,1960,912], [3,3,2,3]],
    [3, 0, 2, [396,6216,1960,912], [3,7,2,3]],
    [3, 1, 0, [168,615,1019,403], [1,1,1,1]],
    [3, 1, 1, [572,2216,2136,1176], [3,3,2,3]],
    [3, 1, 2, [572,6392,2136,1176], [3,7,2,3]],
    [4, 0, 0, [256,1092,288,1000], [1,1,1,1]],
    [4, 0, 1, [299,749,588,945], [1,2,3,3]],
    [4, 0, 2, [299,749,738,1545], [1,2,4,7]],
    [4, 1, 0, [295,1131,327,1039], [1,1,1,1]],
    [4, 1, 1, [403,795,692,945], [1,2,3,3]],
    [4, 1, 2, [403,795,842,1545], [1,2,4,7]],
]) {
    const paired = Boolean(pair);
    for (let b = 0; b < 4; b++) {
        const s = practice(f, b, form, true, paired), original = s.mobs.slice();
        eq(trialSteps(f, b), 300);
        eq(s.trial.cost, (f === 3 ? (b ? 600 : 135) : (b ? 485 : 110)) + pair*80);
        for (let i = 0; i < 300; i++) tick(s);
        const loss = original.reduce((sum, e) => sum + e.max - e.hp, 0);
        eq([loss, s.trial.total, compareTrial(f,b,form,true,paired)], Array(3).fill(damage[b]));
        eq([s.trial.touched.size, s.relays.length], [reached[b], 0]);
        if (f === 3 && b === 3) eq(s.trial.aid, pair * (form ? 88 : 60));
        if (f === 4 && b === 3) eq([s.trial.pops, s.trial.splash], [[0,0],[3,300],[7,900]][form]);
    }
}

// 电弧沿 25 间距的七只怪逐跳推进。上一目标死亡后也能传导，每只至多受击一次。
{
    const s = practice(3, 1, 2), targets = s.mobs.slice();
    const loss = [144,170,196,222,248,274,300];
    for (let step = 1; step <= 60; step++) {
        tick(s);
        const hit = loss.map((n, i) => step >= 29+4*i ? n : 0);
        eq(targets.map(e => e.max-e.hp), hit);
    }
    eq([s.trial.jumps, s.trial.total, s.relays.length], [6,1554,0]);
}
for (const gap of [56,56.01]) {
    const s = practice(3, 1, 2);
    const [a,b] = s.mobs;
    s.mobs = [a,b];
    a.hp = 1;
    shoot(s,s.pads[0].t);
    b.x = a.x + gap;
    b.y = a.y;
    for (let i = 0; i < 4; i++) advanceRelays(s,STEP);
    eq([a.hp, b.max-b.hp], [0,gap === 56 ? 170 : 0]);
}

// 天雷裁决锁定地面，目标被移出半径、在落点内换人或被击杀都不改变雷击坐标。
for (const offset of [26,26.01]) {
    const s = practice(3, 2, 2), [a,b] = s.mobs;
    s.mobs = [a,b];
    const x = a.x, y = a.y;
    shoot(s,s.pads[0].t);
    a.x += offset;
    b.x = x;
    b.y = y;
    for (let i = 0; i < 22; i++) advanceRelays(s,STEP);
    eq([a.hp,b.hp,s.trial.strikes], [2400,2400,0]);
    advanceRelays(s,STEP);
    eq([a.hp,b.hp,s.trial.strikes], [offset === 26 ? 1910 : 2400,1910,1]);
    eq(s.fx.map(o => [o.type,o.x,o.y]), [['tesla_charge',x,y]]);
}

// 地火依次落地，尚在飞行的火种不能提前扣血，射程外的最后三只不生火。
{
    const s = practice(4, 2, 2);
    for (let i = 1; i <= 63; i++) {
        tick(s);
        const count = [42,51,56,63].filter(n => n <= i).length;
        eq([s.zones.length, s.trial.fire], [count,24*count]);
    }
    eq(s.mobs.map(e => e.max-e.hp), [24,24,24,24,0,0,0]);
}

// 爆炸来自携带火种的敌人，死亡后九步才结算。最后一枚引信引爆前不得提前过波。
for (const paired of [false,true]) {
    const s = practice(4, 3, 2, true, paired), first = paired ? 213 : 222;
    const steps = [];
    for (let i = 1; i <= first + 54; i++) {
        const prev = s.trial.pops;
        tick(s);
        if (prev !== s.trial.pops) steps.push(i);
        if (i === first-1) eq([s.kills, s.trial.splash], [1,0]);
        if (i === first+53) eq([s.phase, s.mobs.length, s.relays.length], ['active',0,1]);
    }
    eq(steps, Array.from({length:7}, (_,i) => first+i*9));
    eq([s.phase, s.kills, s.trial.splash, s.trial.total], ['ready',7,900,1545]);
}
for (const gap of [38,38.01]) {
    const s = practice(4,3,2,true,true), [a,b] = s.mobs;
    const fire = s.pads[0].t, archer = s.pads[1].t;
    s.mobs = [a,b];
    shoot(s,fire);
    for (let i = 0; i < 13; i++) advanceRelays(s,STEP);
    eq(a.burn,156);
    wound(s,a,1000,archer);
    wound(s,a,1000,archer);
    b.x = a.x + gap;
    b.y = a.y;
    for (let i = 0; i < 9; i++) advanceRelays(s,STEP);
    eq([s.trial.pops, archer.kills, fire.kills, b.hp], [1,1,gap === 38 ? 1 : 0,gap === 38 ? 0 : 150]);
}

// 风磁共用移动靶。逐个核对五秒实扣、单塔或搭档价格和对照卡片。
for (const [f, form, pair, damage] of [
    [5,0,0, [108,1418,1190,600]],
    [5,1,0, [108,822,952,450]],
    [5,2,0, [108,1490,1190,700]],
    [5,0,1, [641,1819,1579,965]],
    [5,1,1, [491,1205,1239,737]],
    [5,2,1, [485,1837,1543,987]],
    [9,0,0, [284,2268,2034,3422]],
    [9,1,0, [194,1104,1092,2222]],
    [9,2,0, [290,2656,2536,4268]],
    [9,0,1, [835,3110,2843,4051]],
    [9,1,1, [577,1618,1475,2605]],
    [9,2,1, [781,3450,3171,4861]]
]) {
    for (let b = 0; b <= 3; b++) {
        const s = practice(f, b, form, true, !!pair);
        const original = s.mobs.slice();
        for (let i = 0; i < 300; i++) tick(s);
        const loss = original.reduce((n, e) => n + e.max - e.hp, 0);
        eq(s.trial.cost, (b ? 425 : 95) + pair*110);
        eq([loss, s.trial.total, compareTrial(f,b,form,true,!!pair)], Array(3).fill(damage[b]));
        if (form === 2 && f === 5 && b === 1)
            eq([s.trial.lifts, Math.round(s.trial.retreat), s.trial.whirl, s.trial.fire], [10,140,900,pair*347]);
        if (form === 2 && f === 9 && b === 2)
            eq([s.trial.pulls, s.trial.collisions, s.trial.impact, s.trial.fire], [20,17,1020,pair*635]);
        if (form === 2 && f === 9 && b === 3)
            eq([s.trial.collisions, s.trial.impact, s.trial.surge], [11,726,546]);
    }
}
// 两路起点相差 33。风眼绕行到半程后落回原路，落地保护期免疫第二次卷起。
{
    const s = practice(5,1,2), t = s.pads[0].t;
    const initial = s.mobs.map(e => e.d);
    eq(stats(t).cd, 3);
    for (let i = 1; i <= 107; i++) {
        tick(s);
        if (i === 29) eq(s.mobs.map(e => e.flow.age), [0,0,0,0,0]);
        if (i === 68) {
            eq(s.mobs.map(e => Math.round(e.lift)), [43,41,29,24,33]);
            eq(s.mobs.map(e => Math.round(e.x)), [111,136,140,118,100]);
            eq(s.mobs.map(e => Math.round(e.y)), [61,64,80,88,76]);
        }
    }
    for (const [i,e] of s.mobs.entries()) {
        const lane = +(i >= 3), d = initial[i] + 8*29/60 - 14;
        eq([e.lane, e.y, e.lift, e.tilt, e.steady, e.flow], [lane, lane ? 90 : 63, 0, 0, 1.1, null]);
        eq([e.d, e.x].map(v => +v.toFixed(5)), [d, d+lane*33].map(v => +v.toFixed(5)));
    }
    shoot(s,t);
    eq(s.trial.lifts, 5);
}
{
    const s = practice(5,2,1);
    const start = s.mobs.map(e => e.d);
    for (let i = 1; i <= 56; i++) tick(s);
    eq(s.mobs.map((e,i) => [e.key, +(e.d-start[i]).toFixed(2)]),
        [['m',-24.13],['g',-7.33],['w',7.47],['k',7.47]]);
}
// 首次接触发生在第 39 步，分离、回弹和收束都不能再次结算同一对。
{
    const s = practice(9,2,2);
    const [a,b] = s.mobs;
    for (let i = 1; i <= 75; i++) {
        tick(s);
        const r = s.trial;
        if (i === 38 || i === 39) {
            const gap = Math.hypot(a.x-b.x, a.y-b.y);
            eq([gap <= 12.5, r.collisions, r.impact, r.total],
                i === 38 ? [false,0,0,379] : [true,2,114,493]);
        }
        if (i === 40) eq(a.x < a.flow.oldX, true);
        if (i === 41) eq(s.mobs.map(e => e.flow.contacts), [2,2,2,2,2]);
    }
    eq([s.trial.collisions, s.trial.impact], [5,310]);
    eq(s.mobs.map(e => [e.lane, +e.x.toFixed(2), e.y, e.flow]),
        [[0,115.25,63,null],[0,120.75,63,null],[0,126.25,63,null],[1,118.33,90,null],[1,124.27,90,null]]);
}
// 原本重叠、独立磁场和被冰封的敌人不产生撞伤。其余两组由相向速度决定伤害。
for (const [gap, mode, count, damage] of [[5,'same',0,0],[21,'same',1,54],[30,'same',1,62],
    [21,'split',0,0],[21,'frozen',0,0]]) {
    const s = practice(9,2,2);
    s.mobs.length = 2;
    const [a,b] = s.mobs;
    a.speed = b.speed = 0;
    a.d = a.x = 95; b.d = b.x = 95+gap;
    if (mode === 'frozen') a.frozen = a.iceSpan = 2;
    for (let i = 1; i <= 75; i++) {
        tick(s);
        if (i === 29 && mode === 'split') b.flow.field = {...a.flow.field, pairs:new Set()};
    }
    eq([s.trial.pulls, s.trial.collisions, s.trial.impact], [mode === 'frozen' ? 1 : 2,count,damage]);
}

// 每行一个队形，各测早晚施法或等价换位。锁定实扣、不同变羊人数、主塔输出和卡片缓存。
for (const [family, formation, paired, totals, detail] of [
    [6, 0, false, [129,432,432,190], [1,1,1,1]],
    [6, 0, true,  [129,432,432,190], [1,1,1,1]],
    [6, 1, false, [129,1117,432,380], [1,1,1,1]],
    [6, 1, true,  [129,980,432,380], [1,1,1,1]],
    [6, 2, false, [129,1608,2160,855], [3,2,6,5]],
    [6, 2, true,  [129,1608,2160,760], [3,2,6,4]],
    [8, 0, false, [462,1256,950,1023], [242,1036,730,803]],
    [8, 0, true,  [378,808,780,840], [198,628,600,660]],
    [8, 1, false, [220,220,950,220], [0,0,730,0]],
    [8, 1, true,  [180,180,180,180], [0,0,0,0]],
    [8, 2, false, [462,1256,950,2553], [242,1036,730,2333]],
    [8, 2, true,  [378,808,780,2100], [198,628,600,1920]]
]) {
    for (let b = 0; b < 4; b++) {
        const s = practice(family, b, formation, true, paired);
        const r = s.trial;
        eq(trialSteps(family,b), 300);
        for (let i = 0; i < 300; i++) tick(s);
        eq(r.cost, family === 6 ? (b ? 510 : 115) : (b ? 735 : 270));
        eq(r.total, totals[b]);
        eq(compareTrial(family, b, formation, true, paired), totals[b]);
        if (family === 6) {
            eq(r.flock.size, detail[b]);
            const late = paired || (b === 1 && formation === 2);
            eq([r.stops, r.heals], late ? [0,1] : [1,0]);
            if (b === 1 && formation === 2) eq([r.rams, r.ramDamage], [8,1176]);
        } else {
            eq([r.output,r.support], [detail[b],paired ? 180 : 220]);
            eq(r.borrowed, b === 2 && formation && !paired ? 10 : 0);
            eq(r.split, b === 3 && formation === 2 ? (paired ? 1260 : 1530) : 0);
        }
    }
}
// 读条即将完成才中断。第一次落地前一帧仍在治疗，变羊 90 步后恢复。
{
    const s = practice(6,0,0), e = s.mobs[0];
    for (let i = 0; i < 39; i++) tick(s);
    eq([s.relays[0].kind,e.sheep,e.hp,Math.round(e.heal*60)], ['wool',0,520,20]);
    tick(s);
    eq([e.sheep,e.heal,e.hp,s.trial.stops], [1.5,3,477,1]);
    for (let i = 0; i < 90; i++) tick(s);
    eq([e.sheep,e.unfold,Math.round(60*e.heal)], [0,.3,179]);
}
// 冲顶只在接触帧结算。铁甲兽的 950 上限给出 191 点撞伤，目标死亡或冻结会取消扑击。
for (const mode of ['hit','lost','frozen']) {
    const s = practice(6,1,2), e = s.mobs[3], peer = s.mobs[4];
    for (let i = 0; i < 62; i++) tick(s);
    eq([e.ram.id,e.hp,s.trial.rams], [peer.id,950-144+133,0]);
    if (mode === 'lost') peer.hp = 0;
    if (mode === 'frozen') e.frozen = .8;
    tick(s);
    if (mode === 'hit') {
        eq([e.ram.id,s.trial.rams,s.trial.ramDamage], [0,1,191]);
        for (let i = 0; i < 15; i++) tick(s);
        eq([e.ram,s.trial.rams,e.lane,e.y], [null,1,1,91]);
    } else eq([e.ram,s.trial.rams], [null,0]);
}
// 羊群从主靶落点再向外跳，44 恰好够到。折射从倒下的主靶继续，55 恰好够到。
for (const f of [6,8]) {
    const s = practice(f,f === 6 ? 2 : 3,0);
    const t = s.pads[0].t, main = s.mobs[0], radius = f === 6 ? 44 : 55;
    const peer = makeMob(s,'m',0,main.x-radius), outside = makeMob(s,'m',0,main.x-radius-1);
    peer.hp = outside.hp = 500;
    if (f === 8) main.hp = 1;
    shoot(s,t);
    const steps = f === 6 ? 11 : 10;
    for (let i = 0; i < steps; i++) advanceRelays(s,STEP);
    eq([main.hp,peer.hp,outside.hp,s.relays.length], [f === 6 ? 376 : 0,500,500,1]);
    for (let i = 1; i < (f === 6 ? 7 : 4); i++) advanceRelays(s,STEP);
    eq(peer.hp,500);
    advanceRelays(s,STEP);
    eq([peer.hp,outside.hp,peer.sheep], f === 6 ? [356,500,1.5] : [449,500,0]);
}
// 古木王受到直接伤害，免疫转化。聚能中丢失目标，发射当步重新选靶。
{
    const s = practice(6,3,1), king = s.mobs[1];
    for (let i = 0; i < 46; i++) tick(s);
    eq([king.hp,king.sheep,king.hex,s.fx.some(f=>f.type === 'ward')],[3905,0,0,true]);
}
{
    const s = practice(8,1,2), t = s.pads[0].t;
    shoot(s,t);
    const target = s.relays[0].target;
    for (let i = 0; i < 28; i++) advanceRelays(s,STEP);
    eq([s.trial.total,Math.round(t.focus*29)], [0,28]);
    target.hp = 0;
    advanceRelays(s,STEP);
    eq([t.focus,s.trial.total,s.fx.at(-1).u], [0,259,106]);
}
// 120 内只能借相邻一跳。充能中失去邻塔或卖掉主塔不得造成隔空伤害。
for (const mode of ['limit','far','chain','sell','break']) {
    const s = practice(8,2,1), t = s.pads[0].t, ally = s.pads[1].t;
    ally.x = t.x + (mode === 'far' ? 121 : 120);
    ally.y = t.y;
    if (mode === 'chain') {
        s.pads.push({t:tower({x:240,y:82},8)});
        s.mobs[0].x = 245;
    }
    shoot(s,t);
    eq(s.relays.length, mode === 'far' || mode === 'chain' ? 0 : 1);
    if (mode === 'sell' || mode === 'break') eq(transact(s,mode === 'sell' ? 0 : 1,'sell'),true);
    for (let i = 0; i < 13; i++) advanceRelays(s,STEP);
    eq([s.trial.total,s.trial.borrowed],mode === 'limit' ? [73,1] : [0,0]);
    if (mode === 'limit') eq(s.fx.map(f=>[f.type,f.x,f.u]),[['bridge',28,148],['laser_resonance',148,149]]);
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
// 逐波锁定出兵人数、末队出发时刻（百分之一秒）和基础赏金。增援与分裂在战场上生成。
const schedules = [
    [[8,368,64],[15,700,90],[18,546,128],[9,750,109],[13,1240,134],[19,1095,175],[12,1210,136],[19,1610,242]],
    [[12,666,98],[21,1198,154],[12,850,140],[11,1286,140],[23,1225,197],[16,1534,178],[14,1003,180],[26,1540,237],[20,1537,285]],
    [[12,482,120],[12,570,138],[21,1316,192],[14,830,178],[20,1548,210],[17,876,238],[18,1520,225],[16,1434,224],[31,1560,307],[20,1670,311]]
];
eq(Object.keys(FOES).length,13);
eq(Object.keys(counters),Object.keys(FOES));
for (const [i,map] of MAPS.entries()) {
    eq(map.brief.length,map.waves.length);
    for (const [n,row] of schedules[i].entries()) {
        const orders = plan(map,n);
        eq([orders.length,Math.round(orders.at(-1).time*100),orders.reduce((sum,z)=>sum+FOES[z.key][3],0)],row);
        eq(orders.filter(a=>isBoss(a)).map(a=>a.key),n===map.waves.length-1 ? ['pqk'[i]] : []);
    }
}
function enemyScene(key) {
    const s = fresh(0);
    s.number = 1;
    s.pads = [];
    s.phase = 'active';
    const e = makeMob(s,key,0,120);
    e.speed = 0;
    return [s,e];
}
// 松盾逐片削减，贯穿完全绕开，电磁脉冲直接拆掉剩余盾。
{
    const [s,e] = enemyScene('s');
    const t = tower(e,0);
    t.branch = 3;
    wound(s,e,20,t);
    eq([e.hp,e.plates],[100,3]);
    t.branch = 0;
    wound(s,e,40,t,true);
    eq([e.hp,e.plates],[91,2]);
    wound(s,e,3,t,true);
    eq([e.hp,e.plates],[88,1]);
    e.vuln = .35;
    wound(s,e,40,t,true);
    eq([e.hp,e.plates],[34,0]);
}
// 掀伞持续三秒。支援箭塔会改变折射的实际扣血。
{
    const [s,e] = enemyScene('o'), lens = tower(e,8);
    wound(s,e,40,lens);
    eq(e.hp,124);
    wound(s,e,20,tower(e,0),true);
    for (let i=0;i<179;i++) tick(s);
    wound(s,e,40,lens);
    eq(e.hp,64);
    tick(s);
    wound(s,e,40,lens);
    eq([e.closed,e.hp],[0,54]);
}
// 蜗牛的回复有中断窗口，按整点累计。
{
    const [s,e] = enemyScene('r');
    wound(s,e,100,null);
    for (let i=0;i<74;i++) tick(s);
    eq([e.hp,e.bloom],[114,false]);
    for (let i=0;i<61;i++) tick(s);
    eq([e.hp,e.bloom],[135,true]);
    wound(s,e,1,tower(e,4));
    for (let i=0;i<73;i++) tick(s);
    eq([e.hp,e.bloom],[134,false]);
}
// 举槌在 0.82 秒内可以打断，鼓点只覆盖 58 以内的同伴。
for (const interrupt of ['none','stun','sheep','frozen']) {
    const [s,e] = enemyScene('d');
    const near=makeMob(s,'m',0,120), far=makeMob(s,'m',0,120);
    e.x=100;near.x=158;far.x=158.01;
    e.beat=STEP;
    if (interrupt!=='none') e[interrupt]=1;
    rally(s,e,STEP);
    eq([near.haste||0,far.haste||0,e.haste||0,e.beat,s.fx[0].type],
        [interrupt==='none'?2:0,0,0,3.6,interrupt==='none'?'rhythm':'hush']);
}
// 三位首领在血线停车 81 步，检查防护、队伍种类、第二次唤援和一次性触发。
for (const key of 'pqk') {
    const [s,e] = enemyScene(key);
    e.hp = Math.floor(e.max*.48);e.plates=0;
    for (let i=0;i<81;i++) tick(s);
    eq([e.stage,e.plates,s.mobs.length,e.d],[1,0,1,120]);
    tick(s);
    eq([e.plates,s.mobs.map(a=>a.key).join(''),e.rage],
        key==='p'?[5,'p',false]:key==='q'?[0,'qwwww',true]:[0,'kbb',false]);
    e.hp=Math.floor(e.max*.30);
    for (let i=0;i<100;i++) tick(s);
    eq([e.stage,s.mobs.map(a=>a.key).join('')],key==='p'?[1,'p']:key==='q'?[1,'qwwww']:[2,'kbbooo']);
}
{
    const [s,e] = enemyScene('k');
    e.hp=1;tick(s);
    wound(s,e,10,null);tick(s);
    eq([s.phase,s.mobs.length,s.kills],['ready',0,1]);
}
// 催敌压缩当前空档，不动地图。回到购买前不能带回赏金、技能冷却或在途弹体。
{
    const s = fresh(0);
    s.number=3;s.camp=camp(s);
    transact(s,2,'build',0);
    begin(s);
    eq(rush(s),0);
    for (let i=0;i<200;i++) tick(s);
    const gold=s.gold;
    eq([rush(s),s.gold-gold,rush(s)],[18,18,0]);
    eq([Math.round((s.queue[0].time-s.waveTime)*60),s.schedule.at(-1).time,plan(s.map,3).at(-1).time],[30,s.queue[0].time,7.5]);
    orderSkill(s,'meteor',s.mobs[0]);
    const a=retryWave(s);
    eq([a.number,a.phase,a.gold,a.hp,a.elapsed,a.kills,a.meteorCD,a.pads[2].t,a.flights,a.queue],
        [3,'ready',190,12,0,0,0,null,[],[]]);
    transact(a,0,'sell');
    eq(s.previous.pads[0].t.f,0);
    begin(a);
    eq(a.queue.at(-1).time,7.5);
}
// 手册里的两种推荐，均对照结队试射的击杀、漏过、结束步数与实扣生命。
const encounters = {
    m:[[7,0,424,1295],[7,0,428,1295]],f:[[5,0,364,1020],[5,0,358,1020]],
    b:[[3,0,805,1635],[3,0,487,1635]],h:[[4,0,469,1655],[4,0,700,1708]],
    w:[[6,0,340,1644],[6,0,470,1644]],g:[[4,3,1098,2300],[7,0,468,2855]],
    s:[[4,0,391,1403],[4,0,617,1403]],d:[[5,0,368,1212],[5,0,296,1212]],
    r:[[2,1,848,1924],[2,1,1010,1915]],o:[[5,0,692,2265],[0,5,759,929]],
    p:[[4,0,719,1785],[4,0,847,1785]],q:[[8,0,928,2527],[3,5,1220,1556]],
    k:[[4,4,868,3046],[2,3,1302,1999]]
};
for (const key of Object.keys(FOES)) {
    for (const [i,[f,b]] of counters[key].slice(0,2).entries()) {
        const s=duel(key,f,b,true,false);
        let steps=0;
        while (s.phase==='active'&&steps<2400) {tick(s);steps++;}
        eq([s.kills,s.breaches.length,steps,Math.round(s.trial.total)],encounters[key][i],key);
    }
}
for (const [b,kills,damage] of [[1,2,1622],[2,3,1680],[3,5,2265]]) {
    const s=duel('o',8,b,true,true);
    for (let i=0;i<1000;i++) tick(s);
    eq([s.trial.cost,s.kills,s.breaches.length,s.trial.total],[680,kills,5-kills,damage]);
}

function campaign(index, {
    evolve = true, opening = 0, focus = 0, missile = 1, early = false,
    builds = [[2,opening],[3,4],[4,3],[5,7],[6,0],[7,10]], finalGold
} = {}) {
    const s = fresh(index);
    const evolveTower = (p,id) => transact(s, id, 'evolve', id === 1 ? missile : 1);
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
        for (const [pad, family] of builds) {
            transact(s, pad, 'build', family);
        }
        if (early && evolve) s.pads.forEach(evolveTower);
        for (let rank = 0; rank < 2; rank++) {
            s.pads.forEach((p, id) => transact(s, id, 'upgrade'));
        }
        if (evolve) s.pads.forEach(evolveTower);
        if (finalGold !== undefined && i === s.map.waves.length - 1) {
            eq([s.hp, s.gold, s.pads[1].t.branch], [12, finalGold, missile]);
        }
        begin(s);
        for (let j = 0; j < 5000 && s.phase === 'active'; j++) tick(s);
        if (s.phase !== 'ready') break;
    }
    return [s.phase, s.number, s.hp, s.gold];
}
for (const focus of [1, 2, 3]) eq(campaign(0, {focus}), ['won', 8, 12, 470]);
eq(campaign(0, {evolve:false}), ['won', 8, 12, 435]);
eq(campaign(0), ['won', 8, 12, 435]);
eq(campaign(1), ['won', 9, 5, 452]);
eq(campaign(2, {evolve:false}), ['lost', 10, 0, 1068]);
eq(campaign(2, {opening:2}), ['lost', 10, 0, 343]);
// 古木王末波同等预算，仅改变预置导弹塔分支。
eq(campaign(2, {missile:1, finalGold:102}), ['lost', 10, 0, 407]);
eq(campaign(2, {missile:2, finalGold:102}), ['won', 10, 12, 667]);
eq(campaign(2, {missile:3, finalGold:102}), ['won', 10, 12, 667]);
// 保留集束炸弹，优先进化或用七塔混编，都可以满城防通关。
eq(campaign(1, {early:true}), ['won', 9, 12, 510]);
eq(campaign(2, {early:true, finalGold:7}), ['won', 10, 12, 572]);
eq(campaign(2, {builds:[[2,0],[3,4],[6,1],[5,9],[8,10]], finalGold:47}), ['won', 10, 12, 612]);
console.log('蝴蝶谷逻辑回归通过，共 ' + checks + ' 项断言。');

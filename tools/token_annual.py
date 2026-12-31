#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从本机 cc-switch 数据库汇总全年 token 用量，生成 _pages/token_annual.html 用的 JSON。

用法:
    python tools/token_annual.py [--db <cc-switch.db>] [--out assets/data/token_annual.json]

数据来源与口径（写进页面 METHOD 段，改这里必须同步改页面文案）:
  1. 主库 ~/.cc-switch/cc-switch.db（先连同 -wal/-shm 复制到临时目录再读，避免锁库）。
  2. ~/.cc-switch/backups/*.db 作为历史补充：日志表 proxy_request_logs 只保留最近
     一段窗口，旧记录要靠备份按 request_id 去重合并（不合并会丢 11 月中旬前的明细）。
  3. 两套表的分工：usage_daily_rollups 覆盖较早日期（按天×应用×模型聚合），
     proxy_request_logs 覆盖最近窗口（逐条请求）。以 rollups 的最大日期为界：
     界内用 rollups，界外用 logs，避免同一天被算两次。
  4. input_token_semantics: 1 表示 input_tokens 已含 cache_read_tokens（codex），
     2 表示不含（workbuddy / opencode 等）。统一折算成 fresh_input + cache_read。
  5. 费用取 cc-switch 自己记的 total_cost_usd（本地定价表口径，不是账单）；
     费用为 0 的行另按定价表估算一个补值，页面单独标注。
"""
import argparse
import datetime
import glob
import json
import os
import shutil
import sqlite3
import sys
import tempfile
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_OUT = os.path.join(ROOT, 'assets', 'data', 'token_annual.json')

WANT_LOG_COLS = [
    'request_id', 'created_at', 'app_type', 'model', 'input_tokens', 'output_tokens',
    'cache_read_tokens', 'cache_creation_tokens', 'total_cost_usd', 'input_token_semantics',
    'session_id', 'status_code', 'data_source',
]

APP_LABEL = {
    'workbuddy': 'WorkBuddy',
    'codex': 'Codex',
    'opencode': 'OpenCode',
    'dsh': 'dsh',
    'claude': 'Claude',
    'gemini': 'Gemini',
}


def copy_db(src, dst_dir):
    """把主库和 WAL 一起拷到临时目录，返回临时副本路径。"""
    dst = os.path.join(dst_dir, os.path.basename(src))
    shutil.copy2(src, dst)
    for ext in ('-wal', '-shm'):
        if os.path.exists(src + ext):
            shutil.copy2(src + ext, dst + ext)
    return dst


def load_rows(db_path, table, cols=None, *, archived=False):
    # 已封存的单文件备份没有 WAL，禁止 SQLite 在备份目录创建共享内存文件。
    opts = '?mode=ro&immutable=1' if archived else '?mode=ro'
    con = sqlite3.connect('file:%s%s' % (db_path.replace('\\', '/'), opts), uri=True)
    con.row_factory = sqlite3.Row
    if cols:
        have = [r[1] for r in con.execute('pragma table_info(%s)' % table)]
        sel = ','.join(c for c in cols if c in have)
    else:
        sel = '*'
    rows = [dict(r) for r in con.execute('select %s from %s' % (sel, table))]
    con.close()
    return rows


def split_input(row):
    """统一成 (fresh_input, cache_read)。"""
    inp = row.get('input_tokens') or 0
    cr = row.get('cache_read_tokens') or 0
    if (row.get('input_token_semantics') or 2) == 1:
        return max(inp - cr, 0), cr
    return inp, cr


def model_family(model):
    s = (model or '').lower().split('/')[-1]
    if s.startswith('deepseek-v4.1-flash') or s.startswith('deepseek-v4-1-flash'):
        return 'DeepSeek V4.1 Flash'
    if s.startswith('glm-5.4') or s.startswith('glm-5-4'):
        return 'GLM-5.4'
    if s.startswith('glm-5.2'):
        return 'GLM-5.2'
    if s.startswith('glm-5.3') or s.startswith('glm-5-3'):
        return 'GLM-5.3'
    if s.startswith('kimi-k3.1-pro') or s.startswith('kimi-k3-1-pro'):
        return 'Kimi K3.1 Pro'
    if s.startswith('kimi-k3'):
        return 'Kimi K3'
    if s.startswith('minimax-m4'):
        return 'MiniMax M4'
    if s.startswith('gpt-6.3-astra'):
        return 'GPT-6.3 Astra'
    if s.startswith('gpt-6.2-astra'):
        return 'GPT-6.2 Astra'
    if s.startswith('gpt-6.1-terra'):
        return 'GPT-6.1 Terra'
    if s.startswith('gpt-6.1-sol'):
        return 'GPT-6.1 Sol'
    if s.startswith('gpt-6-astra'):
        return 'GPT-6 Astra'
    if s.startswith('gpt-6-luna'):
        return 'GPT-6 Luna'
    if s.startswith('hy4') or s.startswith('hunyuan-hy4'):
        return 'Hunyuan Hy4'
    if s.startswith('deepseek-v4-flash'):
        return 'DeepSeek V4 Flash'
    if s.startswith('deepseek-flash'):
        return 'DeepSeek V4.1 Flash'
    if s.startswith('qwen3.8'):
        return 'Qwen3.8'
    if s.startswith('step-5'):
        return 'Step 5'
    return model or 'unknown'


def find_price(pricing, model):
    s = (model or '').lower().split('/')[-1]
    if s in pricing:
        return pricing[s]
    for cand in (
        s.replace('deepseek-v4-1-flash-261017', 'deepseek-v4.1-flash-1017'),
        s.replace('deepseek-v4-1-flash-261214', 'deepseek-v4.1-flash-1214'),
        s.replace('kimi-k3-1', 'kimi-k3.1'),
        s.replace('glm-5-3', 'glm-5.3'),
    ):
        if cand in pricing:
            return pricing[cand]
    return None


def build(db_path, backup_glob):
    tmp = tempfile.mkdtemp(prefix='token_annual_')
    try:
        main = copy_db(db_path, tmp)
        rollups = load_rows(main, 'usage_daily_rollups')
        pricing = {r['model_id'].lower(): r for r in load_rows(main, 'model_pricing')}

        # 日志：主库 + 备份，按 request_id 去重
        logs = {}
        for path in [main] + sorted(glob.glob(backup_glob)):
            try:
                rows = load_rows(path, 'proxy_request_logs', WANT_LOG_COLS,
                                 archived=path != main and not os.path.exists(path + '-wal'))
            except sqlite3.Error as exc:
                if path == main:
                    raise
                print('跳过无法读取的备份:', os.path.basename(path), exc, file=sys.stderr)
                continue
            for r in rows:
                r.setdefault('cache_creation_tokens', 0)
                r.setdefault('session_id', 'unknown')
                r.setdefault('status_code', 200)
                r.setdefault('data_source', '')
                logs.setdefault(r['request_id'], r)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    cutoff = max(r['date'] for r in rollups)

    canon = []
    for r in rollups:
        fresh, cr = split_input(r)
        canon.append(dict(date=r['date'], app=r['app_type'], model=r['model'], req=r['request_count'],
                          fresh=fresh, cr=cr, cw=r.get('cache_creation_tokens') or 0,
                          out=r['output_tokens'], cost=float(r['total_cost_usd']), src='rollup'))
    for r in logs.values():
        d = datetime.datetime.fromtimestamp(r['created_at']).strftime('%Y-%m-%d')
        if d <= cutoff:
            continue
        fresh, cr = split_input(r)
        canon.append(dict(date=d, app=r['app_type'], model=r['model'], req=1,
                          fresh=fresh, cr=cr, cw=r.get('cache_creation_tokens') or 0,
                          out=r['output_tokens'], cost=float(r['total_cost_usd']), src='log'))

    tot = lambda c: c['fresh'] + c['cr'] + c['cw'] + c['out']

    # 按天
    dd = defaultdict(lambda: defaultdict(float))
    for c in canon:
        for k in ('req', 'fresh', 'cr', 'cw', 'out', 'cost'):
            dd[c['date']][k] += c[k]
    daily = []
    for d in sorted(dd):
        v = dd[d]
        daily.append(dict(date=d, req=int(v['req']), total=int(round(tot(v))),
                          cost=round(v['cost'], 2)))

    # 按月
    mm = defaultdict(lambda: defaultdict(float))
    for c in canon:
        for k in ('req', 'fresh', 'cr', 'cw', 'out', 'cost'):
            mm[c['date'][:7]][k] += c[k]
    monthly = [dict(month=m, req=int(v['req']), total=int(round(tot(v))), cost=round(v['cost'], 2))
               for m, v in sorted(mm.items())]

    # 按应用
    aa = defaultdict(lambda: defaultdict(float))
    for c in canon:
        for k in ('req', 'fresh', 'cr', 'cw', 'out', 'cost'):
            aa[c['app']][k] += c[k]
    apps = [dict(key=a, label=APP_LABEL.get(a, a), req=int(v['req']), total=int(round(tot(v))),
                 cost=round(v['cost'], 2),
                 hit=round(v['cr'] / (v['cr'] + v['fresh']), 4) if (v['cr'] + v['fresh']) else 0,
                 outShare=round(v['out'] / tot(v), 4) if tot(v) else 0)
            for a, v in sorted(aa.items(), key=lambda x: -tot(x[1]))]

    # 按模型族
    ff = defaultdict(lambda: defaultdict(float))
    for c in canon:
        f = model_family(c['model'])
        for k in ('req', 'fresh', 'cr', 'cw', 'out', 'cost'):
            ff[f][k] += c[k]
    grand_total = sum(tot(c) for c in canon)
    grand_cost = sum(c['cost'] for c in canon)
    fams = sorted(ff.items(), key=lambda x: -tot(x[1]))
    families = []
    for name, v in fams[:10]:
        families.append(dict(name=name, req=int(v['req']), total=int(round(tot(v))),
                             cost=round(v['cost'], 2),
                             share=round(tot(v) / grand_total, 4),
                             costShare=round(v['cost'] / grand_cost, 4) if grand_cost else 0,
                             hit=round(v['cr'] / (v['cr'] + v['fresh']), 4) if (v['cr'] + v['fresh']) else 0))
    rest = fams[10:]
    families_other = dict(name='其他', req=int(sum(v['req'] for _, v in rest)),
                          total=int(round(sum(tot(v) for _, v in rest))),
                          cost=round(sum(v['cost'] for _, v in rest), 2),
                          share=round(sum(tot(v) for _, v in rest) / grand_total, 4),
                          costShare=round(sum(v['cost'] for _, v in rest) / grand_cost, 4) if grand_cost else 0)
    for f in families:
        f['unitCost'] = round(f['cost'] / (f['total'] / 1e8), 2) if f['total'] else 0
    families_other['unitCost'] = (round(families_other['cost'] / (families_other['total'] / 1e8), 2)
                                  if families_other['total'] else 0)

    # 模型编年史：逐月 × 家族（前 7 家族单列，其余归「其他」）
    top_names = [name for name, _ in fams[:7]]
    tl = defaultdict(lambda: defaultdict(float))
    for c in canon:
        f = model_family(c['model'])
        tl[c['date'][:7]][f if f in top_names else '其他'] += tot(c)
    timeline = []
    for m in sorted(tl):
        parts = sorted(tl[m].items(), key=lambda x: -x[1])
        timeline.append(dict(month=m, total=int(round(sum(tl[m].values()))),
                             parts=[dict(name=k, total=int(round(v))) for k, v in parts]))

    # 家族生命周期：首次出现 / 最后出现 / 活跃天数
    life = defaultdict(lambda: dict(days=set(), first=None, last=None, total=0.0, req=0, cost=0.0))
    for c in canon:
        f = model_family(c['model'])
        x = life[f]
        dd0 = c['date']
        x['days'].add(dd0)
        if x['first'] is None or dd0 < x['first']:
            x['first'] = dd0
        if x['last'] is None or dd0 > x['last']:
            x['last'] = dd0
        x['total'] += tot(c)
        x['req'] += c['req']
        x['cost'] += c['cost']
    lifecycles = sorted(
        (dict(name=k, first=v['first'], last=v['last'], days=len(v['days']),
              total=int(round(v['total'])), req=int(v['req']), cost=round(v['cost'], 2),
              unitCost=round(v['cost'] / (v['total'] / 1e8), 2) if v['total'] else 0)
         for k, v in life.items()),
        key=lambda x: -x['total'])[:10]

    # 时段 / 星期（只有明细日志带时间戳，范围 = 日志覆盖窗口）
    detail_days = sorted({datetime.datetime.fromtimestamp(r['created_at']).strftime('%Y-%m-%d')
                          for r in logs.values()})
    week_hours = [[0] * 24 for _ in range(7)]
    err_by = defaultdict(int)
    for r in logs.values():
        dt = datetime.datetime.fromtimestamp(r['created_at'])
        week_hours[dt.weekday()][dt.hour] += 1
        if r['status_code'] != 200:
            err_by[str(r['status_code'])] += 1

    hourly = list(map(sum, zip(*week_hours)))
    weekday = list(map(sum, week_hours))

    # 会话集中度（同样只用明细窗口，词元口径与年度一致）
    sess = defaultdict(lambda: [0, 0])
    for r in logs.values():
        if not r.get('session_id') or r['session_id'] == 'unknown':
            continue
        key = (r['app_type'], r['session_id'])
        sess[key][0] += 1
        sess[key][1] += sum(split_input(r)) + (r['output_tokens'] or 0) + (r['cache_creation_tokens'] or 0)
    svals = sorted((v[1] for v in sess.values()), reverse=True)
    n = len(svals)
    sessions = dict(
        count=n,
        top10Share=round(sum(svals[:max(1, n // 10)]) / sum(svals), 4) if svals else 0,
        median=int(svals[n // 2]) if svals else 0,
        max=int(svals[0]) if svals else 0,
        codex=sum(1 for k in sess if k[0] == 'codex'),
        workbuddy=sum(1 for k in sess if k[0] == 'workbuddy'),
    )

    # 对话叙事（全部只用明细窗口：带时间戳与会话 id 的逐条请求）
    sess_times = defaultdict(list)
    for r in logs.values():
        if not r.get('session_id') or r['session_id'] == 'unknown':
            continue
        sess_times[(r['app_type'], r.get('session_id'))].append(r['created_at'])
    sess_dt = {k: [datetime.datetime.fromtimestamp(t) for t in sorted(v)] for k, v in sess_times.items()}
    sess_turns = {k: len(v) for k, v in sess_times.items()}

    day_req = defaultdict(int)
    day_first = {}
    day_last = {}
    for r in logs.values():
        dt = datetime.datetime.fromtimestamp(r['created_at'])
        d = dt.strftime('%Y-%m-%d')
        day_req[d] += 1
        if d not in day_first or dt < day_first[d]:
            day_first[d] = dt
        if d not in day_last or dt > day_last[d]:
            day_last[d] = dt
    window_days = len(day_req)

    # 按请求数统计，含自动调用，不能等同于人机对话轮数。
    k_max = max(sess_turns, key=lambda k: sess_turns[k])
    v_max = sess_dt[k_max]
    max_turns = dict(turns=sess_turns[k_max], start=v_max[0].strftime('%Y-%m-%d %H:%M'),
                     end=v_max[-1].strftime('%Y-%m-%d %H:%M'),
                     days=len({x.strftime('%Y-%m-%d') for x in v_max}), app=k_max[0])

    # 最常聊的时段：请求最多的 4 小时带 + 会话开始最多的钟点
    start = max(range(21), key=lambda h: sum(hourly[h:h + 4]))
    band = (start, start + 3)
    band_req = sum(hourly[band[0]:band[1] + 1])
    band_share = band_req / len(logs) if logs else 0
    start_hours = defaultdict(int)
    for k, v in sess_dt.items():
        start_hours[v[0].hour] += 1
    peak_start_h = max(start_hours, key=lambda h: start_hours[h])

    # 「最晚的一次」按熬夜口径：凌晨 0–5 点里钟点最晚的那条（真通宵的那一笔），
    # 不是「一天里钟点最晚」（23:59 那种只是临近零点，算不上熬夜）。
    def _clock_key(dt):
        return (dt.hour, dt.minute, dt.second)

    # 另一套口径，留档对照：钟点（时:分:秒）最晚的一条，不管它是几点
    late_row = max(logs.values(), key=lambda r: _clock_key(datetime.datetime.fromtimestamp(r['created_at'])))
    late_dt = datetime.datetime.fromtimestamp(late_row['created_at'])
    late_sess = sess_dt.get((late_row['app_type'], late_row.get('session_id'))) or []
    latest_clock = dict(
        date=late_dt.strftime('%Y-%m-%d'), time=late_dt.strftime('%H:%M:%S'),
        app=late_row['app_type'], model=late_row['model'],
        sessionStart=late_sess[0].strftime('%Y-%m-%d %H:%M') if late_sess else '',
        sessionEnd=late_sess[-1].strftime('%Y-%m-%d %H:%M') if late_sess else '',
        sessionTurns=len(late_sess),
    )

    night_rows = [r for r in logs.values() if datetime.datetime.fromtimestamp(r['created_at']).hour < 5]
    night_days = len({datetime.datetime.fromtimestamp(r['created_at']).strftime('%Y-%m-%d') for r in night_rows})
    if night_rows:
        nr = max(night_rows, key=lambda r: _clock_key(datetime.datetime.fromtimestamp(r['created_at'])))
        ndt = datetime.datetime.fromtimestamp(nr['created_at'])
        night_sess = sess_dt.get((nr['app_type'], nr.get('session_id'))) or []
        # 「那一夜」= 前一日 20:00 到当日 06:00（熬夜的连续时段，跨零点）
        nwin0 = datetime.datetime.combine(ndt.date(), datetime.time(20, 0)) - datetime.timedelta(days=1)
        nwin1 = datetime.datetime.combine(ndt.date(), datetime.time(6, 0))
        nwin = [r for r in logs.values() if nwin0 <= datetime.datetime.fromtimestamp(r['created_at']) <= nwin1]
        # 只输出十小时内每十分钟的计数，避免发布单次请求时间序列。
        bins = [0] * 60
        for r in nwin:
            elapsed = datetime.datetime.fromtimestamp(r['created_at']) - nwin0
            bins[min(59, int(elapsed.total_seconds() // 600))] += 1
        latest = dict(
            bins=bins, family=model_family(nr['model']),
            date=ndt.strftime('%Y-%m-%d'), time=ndt.strftime('%H:%M:%S'),
            app=nr['app_type'], model=nr['model'],
            sessionStart=night_sess[0].strftime('%Y-%m-%d %H:%M') if night_sess else '',
            sessionEnd=night_sess[-1].strftime('%Y-%m-%d %H:%M') if night_sess else '',
            sessionTurns=len(night_sess),
            sessionDays=len({t.strftime('%Y-%m-%d') for t in night_sess}),
            sessionTurnsNight=sum(1 for t in night_sess if nwin0 <= t <= nwin1),
            nightFrom=nwin0.strftime('%Y-%m-%d %H:%M'), nightTo=nwin1.strftime('%Y-%m-%d %H:%M'),
            nightReqs=len(nwin),
            dayReqs=day_req[ndt.strftime('%Y-%m-%d')],
            dayFirst=day_first[ndt.strftime('%Y-%m-%d')].strftime('%H:%M'),
            dayLast=day_last[ndt.strftime('%Y-%m-%d')].strftime('%H:%M'),
        )
        latest_night = dict(date=latest['date'], time=latest['time'], app=latest['app'],
                            reqs=latest['nightReqs'])
    else:
        latest = dict(date='', time='', app='', model='', sessionStart='', sessionEnd='', sessionTurns=0,
                      sessionDays=0, sessionTurnsNight=0, nightFrom='', nightTo='', nightReqs=0,
                      dayReqs=0, dayFirst='', dayLast='')
        latest_night = dict(date='', time='', app='', reqs=0)

    # 最忙的一天：按请求数（与 daily 峰值同口径）
    busy_d = max(day_req, key=lambda d: day_req[d])
    busy_sess = {k for k, v in sess_dt.items() if any(x.strftime('%Y-%m-%d') == busy_d for x in v)}
    busy_unknown = sum(1 for r in logs.values()
                       if (not r.get('session_id') or r.get('session_id') == 'unknown')
                       and datetime.datetime.fromtimestamp(r['created_at']).strftime('%Y-%m-%d') == busy_d)
    busy_daily = next((x for x in daily if x['date'] == busy_d), dict(total=0, cost=0))
    bd0, bd1 = day_first[busy_d], day_last[busy_d]
    busy_times = sorted(datetime.datetime.fromtimestamp(r['created_at']) for r in logs.values()
                        if datetime.datetime.fromtimestamp(r['created_at']).strftime('%Y-%m-%d') == busy_d)
    gap_best = (0.0, '', '')
    for a, b in zip(busy_times, busy_times[1:]):
        g = (b - a).total_seconds() / 60
        if g > gap_best[0]:
            gap_best = (g, a.strftime('%H:%M'), b.strftime('%H:%M'))
    busiest = dict(date=busy_d, req=day_req[busy_d], total=busy_daily['total'], cost=busy_daily['cost'],
                   first=bd0.strftime('%H:%M'), last=bd1.strftime('%H:%M'),
                   hours=round((bd1 - bd0).total_seconds() / 3600, 1),
                   maxGapMin=int(round(gap_best[0])), gapFrom=gap_best[1], gapTo=gap_best[2],
                   sessions=len(busy_sess), unknownReq=busy_unknown,
                   models=sorted({r['model'] for r in logs.values()
                                  if datetime.datetime.fromtimestamp(r['created_at']).strftime('%Y-%m-%d') == busy_d}))

    # 会话数最多的一天（按当天出现过的可识别会话）
    day_sess = defaultdict(set)
    for k, v in sess_dt.items():
        for d in {x.strftime('%Y-%m-%d') for x in v}:
            day_sess[d].add(k)
    ms_d = max(day_sess, key=lambda d: len(day_sess[d]))
    ms_started = sum(1 for k, v in sess_dt.items() if v[0].strftime('%Y-%m-%d') == ms_d)
    most_sessions = dict(date=ms_d, sessions=len(day_sess[ms_d]), started=ms_started,
                         req=day_req.get(ms_d, 0))

    unknown_total = sum(1 for r in logs.values()
                        if not r.get('session_id') or r.get('session_id') == 'unknown')
    dialogue = dict(
        windowDays=window_days,
        sessions=n,
        unknownReq=unknown_total,
        nightReqs=len(night_rows),
        avgPerDay=round(n / window_days, 1) if window_days else 0,
        medianTurns=sorted(sess_turns.values())[len(sess_turns) // 2] if sess_turns else 0,
        maxTurns=max_turns,
        topBand=dict(start=band[0], end=band[1], req=band_req, share=round(band_share, 4)),
        peakHour=dict(hour=max(range(24), key=lambda h: hourly[h]), req=max(hourly)),
        peakStartHour=dict(hour=int(peak_start_h), sessions=int(start_hours[peak_start_h])),
        latest=latest,
        latestClock=latest_clock,
        latestNight=latest_night,
        nightDays=night_days,
        busiest=busiest,
        mostSessions=most_sessions,
        crossDay=sum(1 for v in sess_dt.values() if v[0].date() != v[-1].date()),
    )

    # 费用：缓存按全价计要多付多少（定价表口径）
    cache_saving = 0.0
    zero_est = 0.0
    zero_reqs = 0
    for c in canon:
        p = find_price(pricing, c['model'])
        if not p:
            continue
        if c['cost'] == 0:
            zero_est += (c['fresh'] * float(p['input_cost_per_million'])
                         + c['cr'] * float(p['cache_read_cost_per_million'])
                         + c['out'] * float(p['output_cost_per_million'])) / 1e6
            zero_reqs += c['req']
        cache_saving += c['cr'] * (float(p['input_cost_per_million'])
                                   - float(p['cache_read_cost_per_million'])) / 1e6

    T = dict(
        req=int(sum(c['req'] for c in canon)),
        fresh=int(round(sum(c['fresh'] for c in canon))),
        cacheRead=int(round(sum(c['cr'] for c in canon))),
        cacheWrite=int(round(sum(c['cw'] for c in canon))),
        output=int(round(sum(c['out'] for c in canon))),
        cost=round(grand_cost, 2),
    )
    T['total'] = T['fresh'] + T['cacheRead'] + T['cacheWrite'] + T['output']
    T['cacheHit'] = round(T['cacheRead'] / (T['cacheRead'] + T['fresh']), 4)
    T['outShare'] = round(T['output'] / T['total'], 4)

    peak = max(daily, key=lambda x: x['total'])
    dvals = sorted(x['total'] for x in daily)
    days = len(daily)
    active = [d for d in daily if d['total'] > 0]

    # 累计里程碑：累计 token 首次跨过 1/10/50/100/150/200/250 亿
    milestones = []
    targets = [1e8, 1e9, 5e9, 1e10, 1.5e10, 2e10, 2.5e10, 3e10]
    cum = 0
    ti = 0
    for x in daily:
        cum += x['total']
        while ti < len(targets) and cum >= targets[ti]:
            milestones.append(dict(threshold=int(targets[ti]), date=x['date'], total=int(cum)))
            ti += 1

    # 连续活跃：最长连续 / 当前连续 / 空档
    ds = [x['date'] for x in daily]
    d0 = datetime.date.fromisoformat(ds[0])
    d1 = datetime.date.fromisoformat(ds[-1])
    allset = set(ds)
    cur = best = 0
    best_end = None
    dt = d0
    while dt <= d1:
        if dt.isoformat() in allset:
            cur += 1
            if cur > best:
                best = cur
                best_end = dt.isoformat()
        else:
            cur = 0
        dt += datetime.timedelta(days=1)
    cur_streak = 0
    dt = d1
    while dt >= d0 and dt.isoformat() in allset:
        cur_streak += 1
        dt -= datetime.timedelta(days=1)
    span_days = (d1 - d0).days + 1
    streak = dict(longest=best, longestEnd=best_end, current=cur_streak,
                  gaps=span_days - len(ds), spanDays=span_days)

    out = dict(
        generatedAt=datetime.date.today().isoformat(),
        range=dict(start=daily[0]['date'], end=daily[-1]['date'],
                   detailStart=detail_days[0], detailEnd=detail_days[-1],
                   cutoff=cutoff),
        totals=T,
        extra=dict(
            activeDays=days,
            avgDay=int(T['total'] / days),
            peakDay=dict(date=peak['date'], total=peak['total']),
            medianDay=dvals[len(dvals) // 2],
            daysOver1e8=sum(1 for v in dvals if v >= 1e8),
            daysOver5e8=sum(1 for v in dvals if v >= 5e8),
            top5DayShare=round(sum(dvals[-5:]) / T['total'], 4),
            costWithEstimate=round(grand_cost + zero_est, 2),
            zeroCostReqs=zero_reqs,
            zeroCostEst=round(zero_est, 2),
            cacheSaving=round(cache_saving, 2),
            cacheSavingRatio=round(cache_saving / grand_cost, 2) if grand_cost else 0,
            costPerYi=round(grand_cost / (T['total'] / 1e8), 2),
            errors=sum(err_by.values()),
            errorsBy=dict(err_by),
            detailRequests=len(logs),
        ),
        monthly=monthly,
        daily=daily,
        apps=apps,
        families=families,
        familiesOther=families_other,
        timeline=timeline,
        lifecycles=lifecycles,
        milestones=milestones,
        streak=streak,
        hourly=hourly,
        weekday=weekday,
        weekHours=week_hours,
        sessions=sessions,
        dialogue=dialogue,
    )
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--db', default=os.path.expanduser('~/.cc-switch/cc-switch.db'))
    ap.add_argument('--backups', default=os.path.expanduser('~/.cc-switch/backups/*.db'))
    ap.add_argument('--out', default=DEFAULT_OUT)
    args = ap.parse_args()

    if not os.path.exists(args.db):
        sys.exit('找不到 cc-switch 数据库: %s' % args.db)

    data = build(args.db, args.backups)
    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
        f.write('\n')

    t = data['totals']
    print('range      %s ~ %s (active %d days)' % (data['range']['start'], data['range']['end'], data['extra']['activeDays']))
    print('requests   %s' % f"{t['req']:,}")
    print('tokens     %s  (%.2f 亿)' % (f"{t['total']:,}", t['total'] / 1e8))
    print('cache hit  %.2f%%' % (t['cacheHit'] * 100))
    print('cost       $%s (est +$%s)' % (f"{t['cost']:,.2f}", f"{data['extra']['zeroCostEst']:,.2f}"))
    print('written    %s' % args.out)


if __name__ == '__main__':
    main()

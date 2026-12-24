"""Experiment drivers. Usage: python experiments.py <name>. Results -> results/<name>.json"""
import json, os, sys, time
from multiprocessing import Pool
import sim

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'results')
os.makedirs(OUT, exist_ok=True)


def save(name, obj):
    with open(os.path.join(OUT, name + '.json'), 'w') as f:
        json.dump(obj, f, indent=1, default=str)


def _one(args):
    label, cfg, opts = args
    t = time.time(); e = sim.run(**cfg)
    res = {'label': label, 'cfg': {k: v for k, v in cfg.items()}, 'wall_s': time.time() - t,
           'hot': sim.summarize(e, hot_only=True), 'all': sim.summarize(e, hot_only=False),
           'hot_share': e.hot_share, 'n_req': e.n_req}
    if opts.get('ts'):
        res['ts'] = sim.timeseries(e, hot_only=opts.get('ts_hot', True))
        res['reps'] = e.ts_reps
        for wname, (a, b) in opts.get('windows', {}).items():
            res['win_' + wname] = sim.summarize(e, hot_only=True, t_lo=a, t_hi=b)
    return res


def pmap(tasks):
    with Pool(min(11, len(tasks))) as p:
        return p.map(_one, tasks, chunksize=1)


# ------------------------------------------------------------------ experiments
def baseline():
    tasks = [(s, dict(strategy=s, duration=30000, warmup=3000), {}) for s in 'ABCDE']
    save('baseline', pmap(tasks))


MIXES = {'R100': (1, 0, 0), 'R90/C10': (.9, .1, 0), 'C100': (0, 1, 0), 'C80/R10/X10': (.1, .8, .1),
         'default R80/C15/X5': (.8, .15, .05), 'R70/C10/X20': (.7, .1, .2), 'R45/C5/X50': (.45, .05, .5),
         'X100': (0, 0, 1)}
RATES = [250, 500, 750, 1000, 1500, 2000, 3000, 4000, 6000, 8000, 12000, 16000, 24000, 32000, 48000, 64000]


def _ceiling(args):
    strat, mixname, extra = args
    rows = []; best = 0
    for rate in RATES:
        cfg = dict(strategy=strat, n_keys=1, total_rate=rate, mix=MIXES[mixname], burst=False,
                   duration=6000, warmup=2500, B_hot=1)
        cfg.update(extra)
        e = sim.run(**cfg); m = sim.summarize(e, hot_only=True)
        ok = m['ok_frac'] >= 0.99 and m['p99'] <= 400
        rows.append({'rate': rate, 'ok_frac': m['ok_frac'], 'p50': m['p50'], 'p99': m['p99'],
                     'cpu': m['cpu_ms_per_req'], 'xb': m['xbytes_per_req'], 'pass': ok,
                     'mean_batch': m['mean_batch']})
        if not ok:
            break
        best = rate
    return {'strategy': strat, 'mix': mixname, 'ceiling': best, 'capped': best == RATES[-1], 'rows': rows}


def ceiling():
    tasks = [(s, m, {}) for m in MIXES for s in 'ABCE']
    with Pool(11) as p:
        res = p.map(_ceiling, tasks, chunksize=1)
    save('ceiling', res)


def skew():
    tasks = []
    for z in (0.6, 0.8, 1.0, 1.1, 1.2, 1.4):
        for s in 'ABCDE':
            tasks.append((f'{s} s={z}', dict(strategy=s, zipf_s=z, duration=15000, warmup=3000), {}))
    save('skew', pmap(tasks))


def spike():
    # unanticipated hot key (rank 300, so static sharding did not pre-split it) spikes to 8k req/s
    tasks = [(s, dict(strategy=s, duration=30000, warmup=0, hot_keys=(300,), force_home={0: 'use', 300: 'use'},
                      spike=dict(key=300, t0=8000, t1=18000, rate=8000.0)),
              {'ts': True, 'windows': {'pre': (3000, 8000), 'spike': (8000, 18000), 'first2s': (8000, 10000)}}) for s in 'ABCDE']
    save('spike', pmap(tasks))


def shift():
    # exclusive-heavier mix so leader placement matters; load moves US -> EU between t=10s and 15s
    w2 = {'use': .10, 'usw': .05, 'eu': .65, 'ap': .15, 'sa': .05}
    tasks = [(s, dict(strategy=s, duration=40000, warmup=0, mix=(0.6, 0.2, 0.2), total_rate=8000.0,
                      shift=dict(t0=10000, t1=15000, weights=w2)),
              {'ts': True, 'windows': {'pre': (3000, 10000), 'post': (22000, 40000)}}) for s in 'ABCDE']
    save('shift', pmap(tasks))


def contsweep():
    tasks = []
    for k in (1, 2, 4, 8):
        for cb in (1024, 16384, 262144, 1048576):
            for s in 'ADE':
                if s == 'A' and cb != 1024:
                    continue
                tasks.append((f'{s} k={k} cont={cb}', dict(strategy=s, k_steps=k, cont_b=cb, mix=(0.6, 0.1, 0.3),
                                                           total_rate=4000.0 / k, duration=15000, warmup=3000), {}))
        tasks.append((f'C k={k} cont=1024', dict(strategy='C', k_steps=k, mix=(0.6, 0.1, 0.3),
                                                 total_rate=4000.0 / k, duration=15000, warmup=3000), {}))
    save('contsweep', pmap(tasks))


def gossip():
    tasks = [(f'C G={g}', dict(strategy='C', C_gossip=float(g), duration=15000, warmup=3000), {})
             for g in (10, 25, 50, 100, 250, 1000)]
    tasks.append(('A', dict(strategy='A', duration=15000, warmup=3000), {}))
    save('gossip', pmap(tasks))


def lowload():
    # When is a plain DO fine? Local-only clients vs global clients, low rate.
    local = {'use': 1.0, 'usw': 0, 'eu': 0, 'ap': 0, 'sa': 0}
    tasks = []
    for wname, w in (('local', local), ('global', sim.DEFAULT_W)):
        for rate in (200.0, 2000.0):
            for s in 'ACE':
                tasks.append((f'{s} {wname} rate={int(rate)}', dict(strategy=s, weights=w, total_rate=rate,
                                                                     duration=20000, warmup=3000), {}))
    save('lowload', pmap(tasks))


def multikey():
    tasks = []
    for k in (1, 4):
        for s in 'ADE':
            tasks.append((f'{s} k={k}', dict(strategy=s, k_steps=k, multi_key_frac=1.0, mix=(0.5, 0.1, 0.4),
                                             total_rate=3000.0, duration=15000, warmup=3000), {}))
    save('multikey', pmap(tasks))


def xcost():
    # Sensitivity of the exclusive ceiling to how much of an exclusive op is amortizable fixed overhead.
    tasks = []
    for fixed, logic in ((0.9, 0.1), (0.7, 0.3), (0.4, 0.6), (0.1, 0.9)):
        for s in 'AE':
            tasks.append((s, 'X100', dict(x_fixed=fixed, x_logic=logic, c_x=fixed + logic)))
    with Pool(8) as p:
        res = p.map(_ceiling, tasks, chunksize=1)
    for r, t in zip(res, tasks):
        r['x_fixed'] = t[2]['x_fixed']; r['x_logic'] = t[2]['x_logic']
    save('xcost', res)



def spawnthr():
    # Low-rate, globally-read objects: does spawning replicas at lower demand pay off?
    tasks = []
    for rate in (200.0, 2000.0, 15000.0):
        for thr in (2.0, 10.0, 50.0):
            tasks.append((f'C rate={int(rate)} thr={int(thr)}', dict(strategy='C', total_rate=rate, C_spawn_thr=thr,
                                                                    C_retire_thr=thr * 0.4, duration=20000, warmup=3000), {}))
        tasks.append((f'A rate={int(rate)}', dict(strategy='A', total_rate=rate, duration=20000, warmup=3000), {}))
    save('spawnthr', pmap(tasks))


if __name__ == '__main__':
    t = time.time(); globals()[sys.argv[1]](); print(sys.argv[1], f'done in {time.time()-t:.0f}s')

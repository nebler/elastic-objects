"""Discrete-event simulator: distributed scaling strategies for a stateful logical object.

Units: time in milliseconds, sizes in bytes.

Strategies
  A  Durable Object: one single-threaded actor per key at a fixed home region.
  B  Static app-level splitting: the top B_hot keys get B_K shards (all at home);
     reads fan out to all shards, commutative ops hit one shard, exclusive ops lock
     all shards via shard 0.
  C  Elastic object (effect-classified): reads at regional snapshot replicas,
     commutative ops absorbed at replicas and merged by delta gossip, exclusive ops
     at a single leader that migrates toward the exclusive-op load centroid;
     replicas spawn/retire with per-region load.
  D  Continuation migration on top of A: the request's continuation is shipped to
     the object's home, runs all its steps there, and ships the result back.
  E  C + continuation migration for exclusive requests + opportunistic group commit
     (the leader executes all queued exclusive ops as one batch: fixed cost paid once).
"""
import heapq, random, math, bisect
from collections import deque

REG = ['use', 'usw', 'eu', 'ap', 'sa']
_R = {('use', 'usw'): 65, ('use', 'eu'): 75, ('use', 'ap'): 150, ('use', 'sa'): 115,
      ('usw', 'eu'): 140, ('usw', 'ap'): 105, ('usw', 'sa'): 175,
      ('eu', 'ap'): 210, ('eu', 'sa'): 190, ('ap', 'sa'): 260}
RTT = {}
for _a in REG:
    for _b in REG:
        RTT[_a, _b] = 2.0 if _a == _b else _R.get((_a, _b), _R.get((_b, _a)))

DEFAULT_W = {'use': .35, 'usw': .15, 'eu': .30, 'ap': .15, 'sa': .05}

DEFAULT = dict(
    strategy='A', duration=20000, warmup=3000, seed=1,
    n_keys=1000, zipf_s=1.1, total_rate=15000.0, weights=DEFAULT_W,
    shift=None,            # dict(t0, t1, weights)
    mix=(0.80, 0.15, 0.05),  # read, commutative, exclusive (per request)
    k_steps=1, multi_key_frac=0.0,
    burst=True, burst_mult=2.5, burst_on=1000.0, burst_off=9000.0,
    spike=None,            # dict(key, t0, t1, rate)
    force_home={0: 'use'},
    # CPU costs (ms)
    c_r=0.2, c_c=0.3, c_x=1.0, x_logic=0.3, x_fixed=0.7, c_merge=0.05, c_apply=0.05,
    c_worker=0.3, ser_fixed=0.05, ser_per_kb=0.01, c_mig=0.5,
    # bytes
    req_b=300, resp_b=500, cont_b=4096, state_b=65536, delta_b=128, hb_b=48,
    bw_x=100e3, bw_i=1e6,  # bytes per ms (100 MB/s inter-region per flow, 1 GB/s intra)
    backlog_cap=1000.0,    # ms of queued work before an actor sheds load
    B_hot=10, B_K=8, B_lock_hold=2.0,
    C_gossip=50.0, C_ctrl=250.0, C_spawn_thr=50.0, C_retire_thr=20.0, C_target=0.6,
    C_max_rep=32, C_mig_every=1000.0, C_mig_gain=0.25, C_mig_cool=5000.0,
    C_spawn_ms=5.0, C_mig_min_rate=10.0, C_migrate=True,
    bucket=500.0, hot_keys=(0,),
)


class Server:
    """Single-threaded FIFO actor. Optional opportunistic batching of 'x' jobs."""
    __slots__ = ('eng', 'region', 'q', 'busy', 'backlog', 'batch')

    def __init__(self, eng, region, batch=False):
        self.eng = eng; self.region = region; self.q = deque(); self.busy = False
        self.backlog = 0.0; self.batch = batch

    def submit(self, cost, cb, kind=None, force=False, hold=0.0):
        if not force and self.backlog > self.eng.cap:
            return False
        self.q.append((cost, cb, kind, hold)); self.backlog += cost + hold
        if not self.busy:
            self._next()
        return True

    def _next(self):
        q = self.q
        if not q:
            self.busy = False; return
        self.busy = True
        if self.batch and q[0][2] == 'x' and len(q) > 1:
            cbs = []; rest = deque(); sub = 0.0
            for job in q:
                if job[2] == 'x':
                    cbs.append(job[1]); sub += job[0] + job[3]
                else:
                    rest.append(job)
            self.q = rest
            cost = self.eng.cfg['x_fixed'] + self.eng.cfg['x_logic'] * len(cbs)
            self.backlog -= sub; hold = 0.0
            self.eng.batches.append(len(cbs))
        else:
            cost, cb, kind, hold = q.popleft(); self.backlog -= cost + hold; cbs = (cb,)
        self.eng.cpu += cost
        self.eng.after(cost + hold, self._done, cbs)

    def _done(self, cbs):
        for cb in cbs:
            cb()
        self._next()


class Req:
    __slots__ = ('t0', 'reg', 'steps', 'i', 'loc', 'hot', 'kind')


class Engine:
    def __init__(self, cfg):
        self.cfg = c = dict(DEFAULT); c.update(cfg)
        self.rng = random.Random(c['seed'] * 7919 + 1)  # network jitter / internal choices
        self.wrng = random.Random(c['seed'])  # workload only: identical across strategies
        self.t = 0.0; self.q = []; self.seq = 0
        self.cpu = 0.0; self.bx = 0; self.bi = 0
        self.cap = c['backlog_cap']
        self.lat = []; self.rej = []; self.stale = []; self.vis = []; self.batches = []
        self.events = []; self.ts_reps = []
        self.home = dict(c['force_home'])
        self.cost = {'r': c['c_r'], 'c': c['c_c'], 'x': c['c_x']}
        w = [1.0 / (i + 1) ** c['zipf_s'] for i in range(c['n_keys'])]
        tot = sum(w); acc = 0.0; self.cdf = []
        for x in w:
            acc += x / tot; self.cdf.append(acc)
        self.hot_share = w[0] / tot
        self.hot = set(c['hot_keys'])
        self.n_req = 0
        self.strat = {'A': StratA, 'B': StratB, 'C': StratC, 'D': StratD, 'E': StratE}[c['strategy']](self)

    # --- event core
    def after(self, d, fn, *args):
        heapq.heappush(self.q, (self.t + d, self.seq, fn, args)); self.seq += 1

    def run(self):
        c = self.cfg
        for r in REG:
            self.burst_state = getattr(self, 'burst_state', {})
            self.burst_state[r] = 1.0
            self.after(self.wrng.expovariate(1.0) * 5, self._arrival, r)
            if c['burst']:
                self.after(self.wrng.expovariate(1.0 / c['burst_off']), self._burst_toggle, r)
        if c['spike']:
            self.after(c['spike']['t0'], self._spike_arrival)
        self.strat.init()
        end = c['duration']; q = self.q
        while q:
            t, _, fn, args = heapq.heappop(q)
            if t > end:
                break
            self.t = t; fn(*args)
        return self

    def weights(self, t):
        c = self.cfg; w = c['weights']; s = c['shift']
        if not s or t <= s['t0']:
            return w
        f = min(1.0, (t - s['t0']) / (s['t1'] - s['t0']))
        return {r: (1 - f) * w[r] + f * s['weights'][r] for r in REG}

    def _burst_toggle(self, r):
        c = self.cfg
        if self.burst_state[r] == 1.0:
            self.burst_state[r] = c['burst_mult']; d = self.wrng.expovariate(1.0 / c['burst_on'])
        else:
            self.burst_state[r] = 1.0; d = self.wrng.expovariate(1.0 / c['burst_off'])
        self.after(d, self._burst_toggle, r)

    def _arrival(self, r):
        c = self.cfg
        rate = c['total_rate'] * self.weights(self.t)[r] * self.burst_state[r] / 1000.0
        if rate > 0:
            key = bisect.bisect_left(self.cdf, self.wrng.random())
            if key >= c['n_keys']:
                key = c['n_keys'] - 1
            self.new_request(r, key)
        self.after(self.wrng.expovariate(max(rate, 1e-6)), self._arrival, r)

    def _spike_arrival(self):
        s = self.cfg['spike']
        if self.t > s['t1']:
            return
        w = self.weights(self.t); x = self.wrng.random(); acc = 0.0; reg = REG[-1]
        for r in REG:
            acc += w[r]
            if x <= acc:
                reg = r; break
        self.new_request(reg, s['key'])
        self.after(self.wrng.expovariate(s['rate'] / 1000.0), self._spike_arrival)

    def new_request(self, r, key):
        c = self.cfg; rng = self.wrng
        x = rng.random(); m = c['mix']
        kind = 'r' if x < m[0] else ('c' if x < m[0] + m[1] else 'x')
        if key not in self.home:
            self.home[key] = r
        steps = [(key, kind)] * c['k_steps']
        if c['multi_key_frac'] and rng.random() < c['multi_key_frac']:
            k2 = (key + 1 + int(rng.random() * 5)) % c['n_keys']
            if k2 not in self.home:
                self.home[k2] = REG[(REG.index(r) + 2) % 5]
            steps = steps + [(k2, kind)] * c['k_steps']
        q = Req(); q.t0 = self.t; q.reg = r; q.steps = steps; q.i = 0; q.loc = r
        q.hot = key in self.hot; q.kind = kind
        self.n_req += 1
        self.strat.step(q)

    # --- request lifecycle
    def net(self, a, b, nb, fn, *args):
        if a == b:
            d = 1.0 + nb / self.cfg['bw_i']; self.bi += nb
        else:
            d = RTT[a, b] * 0.5 * (1 + 0.1 * self.rng.random()) + nb / self.cfg['bw_x']; self.bx += nb
        self.after(d, fn, *args)

    def step_done(self, req):
        w = self.cfg['c_worker']; self.cpu += w
        self.after(w, self._advance, req)

    def _advance(self, req):
        req.i += 1
        if req.i >= len(req.steps):
            self.strat.end(req)
        else:
            self.strat.step(req)

    def finish(self, req):
        self.lat.append((req.t0, req.reg, req.kind, self.t - req.t0, req.hot))

    def fail(self, req):
        self.rej.append((req.t0, req.reg, req.kind, req.hot))

    def ser(self, nb):
        c = self.cfg
        return c['ser_fixed'] + c['ser_per_kb'] * nb / 1024.0


class StratA:
    def __init__(self, eng):
        self.e = eng; self.srv = {}

    def init(self):
        pass

    def server(self, key):
        s = self.srv.get(key)
        if s is None:
            s = self.srv[key] = Server(self.e, self.e.home[key])
        return s

    def step(self, req):
        key, kind = req.steps[req.i]; s = self.server(key)
        self.e.net(req.loc, s.region, self.e.cfg['req_b'], self._arrive, req, s, kind)

    def _arrive(self, req, s, kind):
        e = self.e
        ok = s.submit(e.cost[kind], lambda: e.net(s.region, req.loc, e.cfg['resp_b'], e.step_done, req), kind)
        if not ok:
            e.fail(req)

    def end(self, req):
        self.e.finish(req)


class StratB(StratA):
    def __init__(self, eng):
        super().__init__(eng); self.shards = {}

    def sh(self, key):
        s = self.shards.get(key)
        if s is None:
            s = self.shards[key] = [Server(self.e, self.e.home[key]) for _ in range(self.e.cfg['B_K'])]
        return s

    def step(self, req):
        e = self.e; key, kind = req.steps[req.i]
        if key >= e.cfg['B_hot']:
            return StratA.step(self, req)
        sh = self.sh(key)
        if kind == 'c':
            s = sh[int(e.rng.random() * len(sh))]
            e.net(req.loc, s.region, e.cfg['req_b'], self._arrive, req, s, kind)
        elif kind == 'r':
            st = [len(sh), False]
            for s in sh:
                e.net(req.loc, s.region, e.cfg['req_b'], self._arr_r, req, s, st)
        else:
            s0 = sh[0]
            e.net(req.loc, s0.region, e.cfg['req_b'], self._arr_x, req, sh)

    def _arr_r(self, req, s, st):
        e = self.e
        ok = s.submit(e.cost['r'], lambda: e.net(s.region, req.loc, e.cfg['resp_b'] // 2, self._resp_r, req, st), 'r')
        if not ok:
            st[1] = True; e.net(s.region, req.loc, 50, self._resp_r, req, st)

    def _resp_r(self, req, st):
        st[0] -= 1
        if st[0] == 0:
            if st[1]:
                self.e.fail(req)
            else:
                self.e.step_done(req)

    def _arr_x(self, req, sh):
        e = self.e; s0 = sh[0]
        ok = s0.submit(e.cost['x'] + 0.05 * (len(sh) - 1),
                       lambda: e.net(s0.region, req.loc, e.cfg['resp_b'], e.step_done, req),
                       'x', hold=e.cfg['B_lock_hold'])
        if not ok:
            e.fail(req); return
        for s in sh[1:]:
            s.submit(e.cost['r'], _noop, 'l', force=True, hold=e.cfg['B_lock_hold'])
            e.bi += 2 * 100


def _noop():
    pass


class StratD(StratA):
    """Continuation migration: run the whole request next to the object."""

    def step(self, req):
        e = self.e; key, kind = req.steps[req.i]; s = self.server(key)
        if req.loc != s.region:
            nb = e.cfg['cont_b']; sc = e.ser(nb); e.cpu += 2 * sc
            # serialize at source, ship, deserialize at destination
            def hop(req=req, s=s):
                req.loc = s.region; e.after(sc, StratA.step, self, req)
            e.after(sc, e.net, req.loc, s.region, nb, hop)
        else:
            StratA.step(self, req)

    def end(self, req):
        e = self.e
        if req.loc != req.reg:
            e.cpu += 2 * e.ser(e.cfg['resp_b'])
            e.net(req.loc, req.reg, e.cfg['resp_b'], e.finish, req)
        else:
            e.finish(req)


class Obj:
    __slots__ = ('key', 'leader', 'reps', 'spawning', 'pend', 'snap', 'cnt', 'cpu', 'rate', 'load',
                 'lcnt', 'lrate', 'last_mig', 'changed', 'active')

    def __init__(self, eng, key, batch):
        self.key = key
        self.leader = Server(eng, eng.home[key], batch=batch)
        self.reps = {r: [] for r in REG}; self.spawning = {r: 0 for r in REG}
        self.pend = {r: [0, 0.0] for r in REG}; self.snap = {r: 0.0 for r in REG}
        self.cnt = {r: 0 for r in REG}; self.cpu = {r: 0.0 for r in REG}
        self.rate = {r: 0.0 for r in REG}; self.load = {r: 0.0 for r in REG}
        self.lcnt = {r: 0 for r in REG}; self.lrate = {r: 0.0 for r in REG}
        self.last_mig = -1e9; self.changed = False; self.active = False


class StratC:
    batch = False
    cont_x = False

    def __init__(self, eng):
        self.e = eng; self.objs = {}; self.touched = set(); self.active = set()

    def init(self):
        c = self.e.cfg
        self.e.after(c['C_gossip'], self._gossip)
        self.e.after(c['C_ctrl'], self._ctrl)
        self.e.after(c['C_mig_every'], self._mig)

    def obj(self, key):
        o = self.objs.get(key)
        if o is None:
            o = self.objs[key] = Obj(self.e, key, self.batch)
        return o

    def step(self, req):
        e = self.e; key, kind = req.steps[req.i]; o = self.obj(key); r = req.loc
        self.touched.add(key)
        if kind != 'x':
            o.cnt[req.reg] += 1; o.cpu[req.reg] += e.cost[kind]  # demand attributed to origin region
            reps = o.reps[r]
            if reps:
                s = min(reps, key=_backlog) if len(reps) > 1 else reps[0]
                e.net(r, r, e.cfg['req_b'], self._arr_rep, req, o, s, kind)
                return
        if kind == 'x':
            o.lcnt[req.reg] += 1  # placement centroid uses exclusive ops only (see RESULTS: pitfall)
        if self.cont_x and r != o.leader.region and len(req.steps) - req.i >= 2:
            # E: a leader-bound step with more steps after it ships the continuation (single step: plain RPC)
            nb = e.cfg['cont_b']; sc = e.ser(nb); e.cpu += 2 * sc
            dest = o.leader.region

            def hop(req=req, dest=dest):
                req.loc = dest; e.after(sc, self.step_lead, req, o, kind)
            e.after(sc, e.net, r, dest, nb, hop)
            return
        e.net(r, o.leader.region, e.cfg['req_b'], self._arr_lead, req, o, kind, o.leader.region)

    def step_lead(self, req, o, kind):
        e = self.e
        if req.loc != o.leader.region:  # leader moved while we were in flight: hop again
            return self.step(req)
        e.net(req.loc, req.loc, e.cfg['req_b'], self._arr_lead, req, o, kind, req.loc)

    def _arr_rep(self, req, o, s, kind):
        e = self.e; r = s.region

        def done():
            if kind == 'r':
                e.stale.append((req.t0, r, e.t - o.snap[r], req.hot))
            else:
                p = o.pend[r]; p[0] += 1; p[1] += e.t
                if not o.active:
                    o.active = True; self.active.add(o.key)
            e.net(r, req.loc, e.cfg['resp_b'], e.step_done, req)
        if not s.submit(e.cost[kind], done, kind):
            e.fail(req)

    def _arr_lead(self, req, o, kind, dest):
        e = self.e; L = o.leader
        if L.region != dest:
            e.net(dest, L.region, e.cfg['req_b'], self._arr_lead, req, o, kind, L.region); return

        def done():
            if kind != 'r':
                o.changed = True
            else:
                e.stale.append((req.t0, L.region, 0.0, req.hot))
            e.net(L.region, req.loc, e.cfg['resp_b'], e.step_done, req)
        if not L.submit(e.cost[kind], done, kind):
            e.fail(req)

    def end(self, req):
        e = self.e
        if req.loc != req.reg:
            e.cpu += 2 * e.ser(e.cfg['resp_b'])
            e.net(req.loc, req.reg, e.cfg['resp_b'], e.finish, req)
        else:
            e.finish(req)

    # --- background protocols
    def _gossip(self):
        e = self.e; c = e.cfg; now = e.t; drop = []
        for key in self.active:
            o = self.objs[key]; lr = o.leader.region; any_rep = False
            for r in REG:
                p = o.pend[r]
                if p[0]:
                    e.net(r, lr, c['delta_b'], self._merge, o, p[0], p[1]); o.pend[r] = [0, 0.0]
                if o.reps[r]:
                    any_rep = True
                    if o.changed:
                        e.net(lr, r, c['delta_b'], self._apply, o, r, now, True)
                    else:
                        e.net(lr, r, c['hb_b'], self._apply, o, r, now, False)
            o.changed = False
            if not any_rep:
                drop.append(key)
        for k in drop:
            self.active.discard(k); self.objs[k].active = False
        e.after(c['C_gossip'], self._gossip)

    def _merge(self, o, n, tsum):
        e = self.e

        def done():
            o.changed = True; e.vis.append((e.t, e.t - tsum / n, n))
        o.leader.submit(e.cfg['c_merge'], done, 'm', force=True)

    def _apply(self, o, r, t, changed):
        if changed:
            for s in o.reps[r]:
                s.submit(self.e.cfg['c_apply'], _noop, 'a', force=True)
        if t > o.snap[r]:
            o.snap[r] = t

    def _ctrl(self):
        e = self.e; c = e.cfg; dt = c['C_ctrl'] / 1000.0
        for key in list(self.touched):
            o = self.objs[key]; idle = True
            for r in REG:
                o.rate[r] = 0.5 * o.rate[r] + 0.5 * o.cnt[r] / dt
                o.load[r] = 0.5 * o.load[r] + 0.5 * o.cpu[r] / c['C_ctrl']
                o.cnt[r] = 0; o.cpu[r] = 0.0
                reps = o.reps[r]; cur = len(reps) + o.spawning[r]
                if o.rate[r] >= c['C_spawn_thr'] or (cur and o.rate[r] >= c['C_retire_thr']):
                    want = max(1, min(c['C_max_rep'], math.ceil(o.load[r] / c['C_target'])))
                else:
                    want = 0
                if want > cur:
                    for _ in range(want - cur):
                        o.spawning[r] += 1
                        d = c['C_spawn_ms'] + RTT[o.leader.region, r] + c['state_b'] / (c['bw_i'] if r == o.leader.region else c['bw_x'])
                        if r == o.leader.region:
                            e.bi += c['state_b']
                        else:
                            e.bx += c['state_b']
                        e.cpu += 0.5
                        e.after(d, self._ready, o, r)
                elif want < len(reps):
                    reps.pop()  # retire one per tick (hysteresis)
                    if not reps:
                        p = o.pend[r]
                        if p[0]:
                            e.net(r, o.leader.region, c['delta_b'], self._merge, o, p[0], p[1]); o.pend[r] = [0, 0.0]
                if o.rate[r] > 1 or reps or o.spawning[r]:
                    idle = False
            if key in e.hot:
                e.ts_reps.append((e.t, key, {r: len(o.reps[r]) for r in REG}, o.leader.region))
            if idle:
                self.touched.discard(key)
        e.after(c['C_ctrl'], self._ctrl)

    def _ready(self, o, r):
        e = self.e; o.spawning[r] -= 1
        if len(o.reps[r]) < e.cfg['C_max_rep']:
            o.reps[r].append(Server(e, r)); o.snap[r] = max(o.snap[r], e.t - RTT[o.leader.region, r] / 2)
            if not o.active:
                o.active = True; self.active.add(o.key)

    def _mig(self):
        e = self.e; c = e.cfg; dt = c['C_mig_every'] / 1000.0
        for key, o in self.objs.items():
            tot = 0.0
            for r in REG:
                o.lrate[r] = 0.5 * o.lrate[r] + 0.5 * o.lcnt[r] / dt; o.lcnt[r] = 0; tot += o.lrate[r]
            if not c['C_migrate'] or tot < c['C_mig_min_rate'] or e.t - o.last_mig < c['C_mig_cool']:
                continue
            cur = o.leader.region
            costf = lambda x: sum(o.lrate[r] * RTT[x, r] for r in REG)
            best = min(REG, key=costf)
            if best != cur and costf(best) < (1 - c['C_mig_gain']) * costf(cur):
                o.last_mig = e.t
                dur = RTT[cur, best] / 2 + c['state_b'] / c['bw_x'] + 2.0
                e.bx += c['state_b']

                def switch(o=o, best=best, cur=cur, t0=e.t):
                    o.leader.region = best
                    e.events.append((e.t, 'migrate', o.key, cur, best, e.t - t0))
                o.leader.submit(c['c_mig'], switch, 'mig', force=True, hold=dur)
        e.after(c['C_mig_every'], self._mig)


class StratE(StratC):
    batch = True
    cont_x = True


def _backlog(s):
    return s.backlog


# ---------------------------------------------------------------- metrics
def pct(a, p):
    if not a:
        return float('nan')
    a = sorted(a); i = min(len(a) - 1, max(0, int(round(p / 100.0 * (len(a) - 1)))))
    return a[i]


def summarize(e, hot_only=False, t_lo=None, t_hi=None):
    c = e.cfg; lo = c['warmup'] if t_lo is None else t_lo; hi = c['duration'] - 500 if t_hi is None else t_hi
    L = [x for x in e.lat if lo <= x[0] < hi and (x[4] or not hot_only)]
    R = [x for x in e.rej if lo <= x[0] < hi and (x[3] or not hot_only)]
    n = len(L) + len(R)
    out = {'n': n, 'ok_frac': len(L) / n if n else float('nan'),
           'p50': pct([x[3] for x in L], 50), 'p99': pct([x[3] for x in L], 99), 'region': {}}
    for r in REG:
        lr = [x[3] for x in L if x[1] == r]; rr = sum(1 for x in R if x[1] == r)
        out['region'][r] = {'p50': pct(lr, 50), 'p99': pct(lr, 99),
                            'ok_frac': len(lr) / (len(lr) + rr) if (lr or rr) else float('nan')}
    out['region_x'] = {}
    for r in REG:
        lx = [x[3] for x in L if x[1] == r and x[2] == 'x']
        out['region_x'][r] = {'p50': pct(lx, 50), 'p99': pct(lx, 99)}
    for k in 'rcx':
        lk = [x[3] for x in L if x[2] == k]
        out['p50_' + k] = pct(lk, 50); out['p99_' + k] = pct(lk, 99)
    S = [x[2] for x in e.stale if lo <= x[0] < hi and (x[3] or not hot_only)]
    out['stale_p50'] = pct(S, 50); out['stale_p99'] = pct(S, 99)
    out['stale_frac_replica'] = (sum(1 for s in S if s > 0) / len(S)) if S else float('nan')
    V = [x[1] for x in e.vis if lo <= x[0] < hi]
    out['vis_leader_p50'] = pct(V, 50); out['vis_leader_p99'] = pct(V, 99)
    nreq = e.n_req
    out['cpu_ms_per_req'] = e.cpu / nreq if nreq else float('nan')
    out['xbytes_per_req'] = e.bx / nreq if nreq else float('nan')
    out['mean_batch'] = (sum(e.batches) / len(e.batches)) if e.batches else 1.0
    out['events'] = list(e.events)
    return out


def timeseries(e, bucket=None, hot_only=True):
    c = e.cfg; b = bucket or c['bucket']; nb = int(c['duration'] // b) + 1
    lat = [[[] for _ in REG] for _ in range(nb)]; rej = [[0] * len(REG) for _ in range(nb)]
    for x in e.lat:
        if x[4] or not hot_only:
            lat[int(x[0] // b)][REG.index(x[1])].append(x[3])
    for x in e.rej:
        if x[3] or not hot_only:
            rej[int(x[0] // b)][REG.index(x[1])] += 1
    out = []
    for i in range(nb):
        allv = [v for rl in lat[i] for v in rl]; nrej = sum(rej[i])
        out.append({'t': i * b, 'p50': pct(allv, 50), 'p99': pct(allv, 99),
                    'ok_frac': len(allv) / (len(allv) + nrej) if (allv or nrej) else float('nan'),
                    'reg_p50': {REG[j]: pct(lat[i][j], 50) for j in range(len(REG))},
                    'reg_p99': {REG[j]: pct(lat[i][j], 99) for j in range(len(REG))},
                    'n': len(allv) + nrej})
    return out


def run(**cfg):
    return Engine(cfg).run()


if __name__ == '__main__':
    import time
    for s in 'ABCDE':
        t = time.time(); e = run(strategy=s, duration=8000, warmup=2000)
        m = summarize(e, hot_only=True)
        print(s, f"{time.time()-t:.1f}s n={e.n_req} hot ok={m['ok_frac']:.3f} p50={m['p50']:.1f} p99={m['p99']:.1f} "
              f"stale99={m['stale_p99']:.1f} cpu/req={m['cpu_ms_per_req']:.3f} xB/req={m['xbytes_per_req']:.0f}",
              {r: round(v['p50'], 1) for r, v in m['region'].items()}, m['events'][:3])

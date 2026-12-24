//! Elastic-object prototype. Emulates Blood-style semantics in Rust:
//!  * the object's state is a plain value (Vec<i64>, no pointers/aliasing),
//!  * every operation is tagged with an effect class (Read / Merge / Exclusive),
//!    standing in for a Blood `needs { .. }` row the runtime could inspect,
//!  * the runtime (not the object author) decides placement from that tag.
//!
//! Subcommands:
//!   throughput  - saturation throughput: baseline actor vs elastic(N) vs key-split(N)
//!   latency     - open-loop latency at fixed offered rates
//!   migrate     - stop-and-copy vs pre-copy live migration + fork cost
use std::collections::VecDeque;
use std::hint::black_box;
use std::sync::atomic::{AtomicU64, Ordering::*};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Instant;

// ---------------------------------------------------------------- effects/ops
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Eff {
    Read,  // needs { Read<S> }      -> any snapshot replica
    Merge, // needs { Merge<S> }     -> commutative delta, any replica
    Excl,  // needs { Exclusive<S> } -> single leader, ordered
    Fence, // runtime-inserted fold point (bounds staleness)
}

#[derive(Clone, Copy, Debug)]
struct Op {
    idx: u32,
    eff: Eff,
    key: u32,
    amt: i64,
    arrive_ns: u64,
}

#[derive(Clone, Copy, Default)]
struct Rec {
    idx: u32,
    val: i64,
    ver: u64,
    lat_ns: u64,
}

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }
    fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
}

unsafe extern "C" {
    fn clock_gettime_nsec_np(clock: u32) -> u64;
    fn pthread_set_qos_class_self_np(qos: u32, rel: i32) -> i32;
}
/// macOS: ask for USER_INTERACTIVE QoS so threads prefer P-cores (no hard pinning exists).
fn qos() {
    unsafe {
        pthread_set_qos_class_self_np(0x21, 0);
    }
}

/// CPU time of the calling thread (CLOCK_THREAD_CPUTIME_ID = 16 on macOS).
fn tcpu() -> u64 {
    unsafe { clock_gettime_nsec_np(16) }
}

#[inline(never)]
fn burn(iters: u64, seed: u64) -> u64 {
    let mut x = seed;
    for _ in 0..iters {
        x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        x ^= x >> 29;
    }
    black_box(x)
}

fn calibrate(target_ns: u64) -> u64 {
    // fastest of 9 tries, so preemption by other load on the box doesn't skew it
    let n = 1_000_000u64;
    let mut ns = f64::MAX;
    for _ in 0..9 {
        let t = Instant::now();
        burn(n, 1);
        ns = ns.min(t.elapsed().as_nanos() as f64);
    }
    ((target_ns as f64) * (n as f64) / ns).max(1.0) as u64
}

const FENCE_EVERY: usize = 256; // runtime inserts a fold if no Excl for this many ops

fn gen_ops(m: usize, mix: (f64, f64, f64), k: u32, hot: f64, rate: f64, seed: u64) -> Vec<Op> {
    let mut r = Rng(seed);
    let mut v = Vec::with_capacity(m + m / FENCE_EVERY + 1);
    let mut since = 0usize;
    for i in 0..m {
        let u = r.f();
        let eff = if u < mix.0 {
            Eff::Read
        } else if u < mix.0 + mix.1 {
            Eff::Merge
        } else {
            Eff::Excl
        };
        let key = if r.f() < hot { 0 } else { (r.next() % k as u64) as u32 };
        let amt = match eff {
            Eff::Merge => 1 + (r.next() % 10) as i64,
            Eff::Excl => 1 + (r.next() % 20) as i64,
            _ => 0,
        };
        let arrive_ns = if rate > 0.0 { (i as f64 * 1e9 / rate) as u64 } else { 0 };
        if eff == Eff::Excl {
            since = 0
        } else {
            since += 1
        }
        v.push(Op { idx: 0, eff, key, amt, arrive_ns });
        if since >= FENCE_EVERY {
            since = 0;
            v.push(Op { idx: 0, eff: Eff::Fence, key: 0, amt: 0, arrive_ns });
        }
    }
    for (i, o) in v.iter_mut().enumerate() {
        o.idx = i as u32;
    }
    v
}

fn now_ns(t0: Instant) -> u64 {
    t0.elapsed().as_nanos() as u64
}
fn wait_until(t0: Instant, ns: u64) {
    while now_ns(t0) < ns {
        std::hint::spin_loop();
    }
}

// Sequential semantics = the reference. Also the "Durable Object" baseline.
fn apply_seq(state: &mut [i64], op: &Op) -> i64 {
    match op.eff {
        Eff::Read => state[op.key as usize],
        Eff::Merge => {
            state[op.key as usize] += op.amt;
            0
        }
        Eff::Excl => {
            let s = &mut state[op.key as usize];
            if *s >= op.amt {
                *s -= op.amt;
                1
            } else {
                0
            }
        }
        Eff::Fence => 0,
    }
}

struct RunOut {
    state: Vec<i64>,
    recs: Vec<Rec>,
    wall_ns: u64,
    extra: String,
    cpu_max_ns: u64, // most-loaded thread's CPU time (incl. spin-waits)
}

fn run_baseline(ops: &[Op], k: u32, iters: u64) -> RunOut {
    let mut state = vec![1000i64; k as usize];
    let mut recs = Vec::with_capacity(ops.len());
    let t0 = Instant::now();
    let c0 = tcpu();
    for op in ops {
        wait_until(t0, op.arrive_ns);
        if op.eff != Eff::Fence {
            burn(iters, op.idx as u64);
        }
        let val = apply_seq(&mut state, op);
        recs.push(Rec { idx: op.idx, val, ver: 0, lat_ns: now_ns(t0) - op.arrive_ns });
    }
    RunOut { state, recs, wall_ns: now_ns(t0), extra: String::new(), cpu_max_ns: tcpu() - c0 }
}

// ---------------------------------------------------------------- elastic
struct Replica {
    log: Mutex<VecDeque<(u64, u32, i64)>>, // (seq, key, delta) not yet folded
    done: AtomicU64,                       // # of this replica's ops completed
}

struct Snap {
    ver: u64,
    st: Vec<i64>,
}

fn run_elastic(ops: &[Op], k: u32, iters: u64, n: usize, pub_ns: u64) -> RunOut {
    // Router: effect class decides placement. Pre-routed (router cost measured separately).
    let tr = Instant::now();
    let mut per: Vec<Vec<Op>> = vec![Vec::new(); n];
    let mut leader: Vec<(Op, Vec<u64>)> = Vec::new();
    let mut cnt = vec![0u64; n];
    let mut rr = 0usize;
    for op in ops {
        match op.eff {
            Eff::Read | Eff::Merge => {
                per[rr].push(*op);
                cnt[rr] += 1;
                rr = (rr + 1) % n;
            }
            Eff::Excl | Eff::Fence => leader.push((*op, cnt.clone())),
        }
    }
    let route_ns = tr.elapsed().as_nanos() as u64;

    let reps: Arc<Vec<Replica>> = Arc::new(
        (0..n).map(|_| Replica { log: Mutex::new(VecDeque::new()), done: AtomicU64::new(0) }).collect(),
    );
    let snap = Arc::new(Mutex::new(Arc::new(Snap { ver: 0, st: vec![1000; k as usize] })));
    let snap_ver = Arc::new(AtomicU64::new(0));
    let t0 = Instant::now();
    let lc0 = tcpu();
    let mut cpu_max = 0u64;
    let mut out_recs = Vec::with_capacity(ops.len());
    let mut fence_wait_ns = 0u64;
    let mut state = vec![1000i64; k as usize];
    std::thread::scope(|s| {
        let mut hs = Vec::new();
        for (r, my) in per.into_iter().enumerate() {
            let reps = reps.clone();
            let snap = snap.clone();
            let snap_ver = snap_ver.clone();
            hs.push(s.spawn(move || {
                qos();
                let me = &reps[r];
                let mut cur: Arc<Snap> = snap.lock().unwrap().clone();
                let mut recs = Vec::with_capacity(my.len());
                for (seq, op) in my.iter().enumerate() {
                    wait_until(t0, op.arrive_ns);
                    burn(iters, op.idx as u64);
                    let (val, ver) = match op.eff {
                        Eff::Read => {
                            if snap_ver.load(Acquire) != cur.ver {
                                cur = snap.lock().unwrap().clone();
                            }
                            (cur.st[op.key as usize], cur.ver)
                        }
                        Eff::Merge => {
                            me.log.lock().unwrap().push_back((seq as u64, op.key, op.amt));
                            (0, 0)
                        }
                        _ => unreachable!(),
                    };
                    me.done.store(seq as u64 + 1, Release);
                    recs.push(Rec { idx: op.idx, val, ver, lat_ns: now_ns(t0) - op.arrive_ns });
                }
                (recs, tcpu())
            }));
        }
        // leader runs on this thread
        let mut ver = 0u64;
        let mut last_pub = 0u64;
        for (op, vc) in &leader {
            wait_until(t0, op.arrive_ns);
            let tw = now_ns(t0);
            for r in 0..n {
                while reps[r].done.load(Acquire) < vc[r] {
                    std::hint::spin_loop();
                }
                let mut log = reps[r].log.lock().unwrap();
                while let Some(&(sq, key, a)) = log.front() {
                    if sq < vc[r] {
                        state[key as usize] += a;
                        log.pop_front();
                    } else {
                        break;
                    }
                }
            }
            fence_wait_ns += now_ns(t0) - tw;
            if op.eff == Eff::Excl {
                burn(iters, op.idx as u64);
            }
            let val = apply_seq(&mut state, op);
            ver += 1;
            let now = now_ns(t0);
            if now - last_pub >= pub_ns || op.eff == Eff::Fence {
                *snap.lock().unwrap() = Arc::new(Snap { ver, st: state.clone() });
                snap_ver.store(ver, Release);
                last_pub = now;
            }
            out_recs.push(Rec { idx: op.idx, val, ver, lat_ns: now_ns(t0) - op.arrive_ns });
        }
        cpu_max = tcpu() - lc0;
        for h in hs {
            let (r, c) = h.join().unwrap();
            cpu_max = cpu_max.max(c);
            out_recs.extend(r);
        }
    });
    // final fold
    for r in reps.iter() {
        for &(_, key, a) in r.log.lock().unwrap().iter() {
            state[key as usize] += a;
        }
    }
    let wall = now_ns(t0);
    RunOut {
        cpu_max_ns: cpu_max,
        state,
        recs: out_recs,
        wall_ns: wall,
        extra: format!(
            "route={:.1}Mops/s leader_ops={} fence_wait={:.0}%",
            ops.len() as f64 / (route_ns as f64 / 1e3),
            leader.len(),
            100.0 * fence_wait_ns as f64 / wall as f64
        ),
    }
}

// ---------------------------------------------------------------- key split
// The other automatic transformation: ops declare a key footprint, so the
// object is split into N independent sequential actors by key.
fn run_split(ops: &[Op], k: u32, iters: u64, n: usize) -> RunOut {
    let mut per: Vec<Vec<Op>> = vec![Vec::new(); n];
    for op in ops {
        if op.eff != Eff::Fence {
            per[op.key as usize % n].push(*op);
        }
    }
    let t0 = Instant::now();
    let mut cpu_max = 0u64;
    let mut state = vec![1000i64; k as usize];
    let mut recs = Vec::new();
    let loads: Vec<usize> = per.iter().map(|p| p.len()).collect();
    std::thread::scope(|s| {
        let hs: Vec<_> = per
            .into_iter()
            .map(|my| {
                s.spawn(move || {
                    qos();
                    let mut st = vec![1000i64; k as usize];
                    let mut recs = Vec::with_capacity(my.len());
                    for op in &my {
                        wait_until(t0, op.arrive_ns);
                        burn(iters, op.idx as u64);
                        let val = apply_seq(&mut st, op);
                        recs.push(Rec { idx: op.idx, val, ver: 0, lat_ns: now_ns(t0) - op.arrive_ns });
                    }
                    (st, recs, tcpu())
                })
            })
            .collect();
        for (sh, h) in hs.into_iter().enumerate() {
            let (st, r, c) = h.join().unwrap();
            cpu_max = cpu_max.max(c);
            for key in (sh..k as usize).step_by(n) {
                state[key] = st[key];
            }
            recs.extend(r);
        }
    });
    let mx = *loads.iter().max().unwrap() as f64;
    let total: usize = loads.iter().sum();
    RunOut {
        cpu_max_ns: cpu_max,
        state,
        recs,
        wall_ns: now_ns(t0),
        extra: format!("hottest_shard_share={:.0}%", 100.0 * mx / total as f64),
    }
}

// ---------------------------------------------------------------- correctness
/// Checks: final state == reference; every Excl outcome == reference (linearizable
/// in stream order); every Read in elastic mode == reference state at the snapshot
/// version it claims (a consistent prefix), and reports staleness in ops.
fn check(ops: &[Op], k: u32, out: &RunOut, versioned_reads: bool) -> (bool, String) {
    let mut st = vec![1000i64; k as usize];
    let mut by_idx = vec![None; ops.len()];
    for r in &out.recs {
        by_idx[r.idx as usize] = Some(*r);
    }
    // reads grouped by version
    let mut reads_at: std::collections::HashMap<u64, Vec<(u32, u32, i64)>> = Default::default();
    let mut excl_pos = vec![0usize]; // stream position of version v
    let mut ok = true;
    let mut bad = 0usize;
    let mut stale_sum = 0f64;
    let mut stale_max = 0i64;
    let mut nreads = 0usize;
    let mut ver = 0u64;
    for op in ops {
        let r = match by_idx[op.idx as usize] {
            Some(r) => r,
            None => {
                if op.eff != Eff::Fence {
                    ok = false;
                    bad += 1;
                }
                if op.eff == Eff::Fence {
                    ver += 1;
                    excl_pos.push(op.idx as usize);
                }
                continue;
            }
        };
        if op.eff == Eff::Read && versioned_reads {
            reads_at.entry(r.ver).or_default().push((op.idx, op.key, r.val));
        }
        let v = apply_seq(&mut st, op);
        match op.eff {
            Eff::Excl | Eff::Fence => {
                ver += 1;
                excl_pos.push(op.idx as usize);
                if v != r.val {
                    ok = false;
                    bad += 1
                }
            }
            Eff::Read if !versioned_reads => {
                nreads += 1;
                if v != r.val {
                    ok = false;
                    bad += 1
                }
            }
            _ => {}
        }
    }
    if st != out.state {
        ok = false;
        bad += 1;
    }
    if versioned_reads {
        // replay, answering reads at their version
        let mut st = vec![1000i64; k as usize];
        let mut ver = 0u64;
        let mut check_ver = |ver: u64, st: &Vec<i64>, bad: &mut usize, ok: &mut bool| {
            if let Some(rs) = reads_at.get(&ver) {
                for &(idx, key, val) in rs {
                    nreads += 1;
                    let lag = idx as i64 - excl_pos[ver as usize] as i64;
                    stale_sum += lag as f64;
                    stale_max = stale_max.max(lag);
                    if st[key as usize] != val {
                        *ok = false;
                        *bad += 1;
                    }
                }
            }
        };
        check_ver(0, &st, &mut bad, &mut ok);
        for op in ops {
            apply_seq(&mut st, op);
            if matches!(op.eff, Eff::Excl | Eff::Fence) {
                ver += 1;
                check_ver(ver, &st, &mut bad, &mut ok);
            }
        }
    }
    let msg = if versioned_reads && nreads > 0 {
        format!(
            "{} mismatches={} reads={} read_staleness_ops(mean={:.0},max={})",
            if ok { "OK" } else { "FAIL" },
            bad,
            nreads,
            stale_sum / nreads as f64,
            stale_max
        )
    } else {
        format!("{} mismatches={}", if ok { "OK" } else { "FAIL" }, bad)
    };
    (ok, msg)
}

fn pct(mut v: Vec<u64>, p: f64) -> u64 {
    if v.is_empty() {
        return 0;
    }
    v.sort_unstable();
    v[((v.len() as f64 - 1.0) * p) as usize]
}

fn arg(name: &str, def: &str) -> String {
    let a: Vec<String> = std::env::args().collect();
    for w in a.windows(2) {
        if w[0] == format!("--{name}") {
            return w[1].clone();
        }
    }
    def.to_string()
}

const MIXES: [(&str, (f64, f64, f64)); 5] = [
    ("90/9/1", (0.90, 0.09, 0.01)),
    ("50/40/10", (0.50, 0.40, 0.10)),
    ("10/85/5", (0.10, 0.85, 0.05)),
    ("30/40/30", (0.30, 0.40, 0.30)),
    ("10/10/80", (0.10, 0.10, 0.80)),
];

fn throughput() {
    let m: usize = arg("m", "100000").parse().unwrap();
    let cost: u64 = arg("cost", "2000").parse().unwrap();
    let hot: f64 = arg("hot", "0.5").parse().unwrap();
    let reps: usize = arg("reps", "3").parse().unwrap();
    let k: u32 = 1024;
    let ns: Vec<usize> = arg("ns", "1,2,4,8").split(',').map(|x| x.parse().unwrap()).collect();
    let iters = calibrate(cost);
    println!("# throughput m={m} cost_ns={cost} iters={iters} hot_key_share={hot} keys={k} reps={reps} (interleaved; median and best of reps)");
    println!("| mix R/M/X | system | N (threads) | median ops/s | best ops/s | speedup (median/median) | speedup (best/best) | Amdahl cap | CPU-normalized ops/s (median) | CPU-norm speedup | correct (all reps) | notes (last rep) |");
    println!("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (name, mix) in MIXES {
        let ops = gen_ops(m, mix, k, hot, 0.0, 42);
        let real = ops.iter().filter(|o| o.eff != Eff::Fence).count() as f64;
        let excl = ops.iter().filter(|o| o.eff == Eff::Excl).count() as f64;
        // configs: 0 = baseline, then elastic n, then split n
        let ncfg = 1 + 2 * ns.len();
        let mut tp = vec![Vec::new(); ncfg];
        let mut okv = vec![true; ncfg];
        let mut note = vec![String::new(); ncfg];
        let mut cmsg = vec![String::new(); ncfg];
        let mut cpun = vec![Vec::new(); ncfg];
        for _ in 0..reps {
            for c in 0..ncfg {
                let (o, vr) = if c == 0 {
                    (run_baseline(&ops, k, iters), false)
                } else if c <= ns.len() {
                    (run_elastic(&ops, k, iters, ns[c - 1], 50_000), true)
                } else {
                    (run_split(&ops, k, iters, ns[c - 1 - ns.len()]), false)
                };
                let (ok, cm) = check(&ops, k, &o, vr);
                okv[c] &= ok;
                cmsg[c] = cm;
                note[c] = o.extra.clone();
                tp[c].push(real / (o.wall_ns as f64 / 1e9));
                cpun[c].push(real / (o.cpu_max_ns as f64 / 1e9));
            }
        }
        let med = |v: &Vec<f64>| { let mut v = v.clone(); v.sort_by(|a, b| a.partial_cmp(b).unwrap()); v[v.len() / 2] };
        let best = |v: &Vec<f64>| v.iter().cloned().fold(0.0, f64::max);
        let (bm, bb) = (med(&tp[0]), best(&tp[0]));
        let bc = med(&cpun[0]);
        for c in 0..ncfg {
            let (sys, n, thr, cap) = if c == 0 {
                ("baseline actor", 1, 1, "1.00".to_string())
            } else if c <= ns.len() {
                let n = ns[c - 1];
                // leader must execute every Excl op serially
                let cap = (real / excl.max(1.0)).min((n + 1) as f64);
                ("elastic", n, n + 1, format!("{cap:.2}"))
            } else {
                let n = ns[c - 1 - ns.len()];
                ("key-split", n, n, "-".to_string())
            };
            let stale = cmsg[c].split("read_staleness_ops").nth(1).map(|x| format!(" stale_ops{x}")).unwrap_or_default();
            println!(
                "| {name} | {sys} | {n} ({thr}) | {:.0} | {:.0} | {:.2} | {:.2} | {cap} | {:.0} | {:.2} | {} | {}{} |",
                med(&tp[c]), best(&tp[c]), med(&tp[c]) / bm, best(&tp[c]) / bb, med(&cpun[c]), med(&cpun[c]) / bc,
                if okv[c] { "OK" } else { "FAIL" }, note[c], stale
            );
        }
    }
}

fn latency() {
    let m: usize = arg("m", "150000").parse().unwrap();
    let cost: u64 = arg("cost", "2000").parse().unwrap();
    let hot: f64 = arg("hot", "0.5").parse().unwrap();
    let n: usize = arg("n", "8").parse().unwrap();
    let k = 1024;
    let iters = calibrate(cost);
    let cap = 1e9 / cost as f64;
    println!("# latency (open loop) m={m} cost_ns={cost} N={n} hot={hot}; offered load as multiple of 1-thread capacity ({cap:.0} ops/s)");
    println!("| mix | offered x | system | p50 us | p99 us | p99.9 us | correctness |");
    println!("|---|---|---|---|---|---|---|");
    for (name, mix) in [MIXES[0], MIXES[1], MIXES[4]] {
        for mult in [0.4f64, 1.5, 4.0] {
            let ops = gen_ops(m, mix, k, hot, cap * mult, 7);
            let runs: Vec<(&str, RunOut, bool)> = vec![
                ("baseline", run_baseline(&ops, k, iters), false),
                ("elastic", run_elastic(&ops, k, iters, n, 50_000), true),
                ("key-split", run_split(&ops, k, iters, n), false),
            ];
            for (sys, o, vr) in runs {
                let lats: Vec<u64> = o
                    .recs
                    .iter()
                    .filter(|r| ops[r.idx as usize].eff != Eff::Fence)
                    .map(|r| r.lat_ns)
                    .collect();
                let (_, cm) = check(&ops, k, &o, vr);
                println!(
                    "| {name} | {mult} | {sys} | {:.1} | {:.1} | {:.1} | {} |",
                    pct(lats.clone(), 0.5) as f64 / 1e3,
                    pct(lats.clone(), 0.99) as f64 / 1e3,
                    pct(lats, 0.999) as f64 / 1e3,
                    cm.replace("read_staleness_ops", "stale_ops").replace("mismatches", "mism")
                );
            }
        }
    }
}

// ---------------------------------------------------------------- migration
// A suspended computation = value state + pending effect queue + explicit
// continuation (a long scan suspended at `step`). Blood has no first-class
// serializable continuation, so the continuation is reified by hand here.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Cont {
    step: u64,
    acc: i64,
}

fn ser(state: &[i64], dirty: Option<&[u32]>, queue: &[Op], c: Cont, out: &mut Vec<u8>) {
    out.clear();
    out.extend_from_slice(&c.step.to_le_bytes());
    out.extend_from_slice(&c.acc.to_le_bytes());
    out.extend_from_slice(&(queue.len() as u64).to_le_bytes());
    for o in queue {
        out.extend_from_slice(&o.idx.to_le_bytes());
        out.push(o.eff as u8);
        out.extend_from_slice(&o.key.to_le_bytes());
        out.extend_from_slice(&o.amt.to_le_bytes());
    }
    match dirty {
        None => {
            out.push(0);
            out.extend_from_slice(&(state.len() as u64).to_le_bytes());
            // plain values: a straight byte copy
            let bytes = unsafe { std::slice::from_raw_parts(state.as_ptr() as *const u8, state.len() * 8) };
            out.extend_from_slice(bytes);
        }
        Some(d) => {
            out.push(1);
            out.extend_from_slice(&(d.len() as u64).to_le_bytes());
            for &k in d {
                out.extend_from_slice(&k.to_le_bytes());
                out.extend_from_slice(&state[k as usize].to_le_bytes());
            }
        }
    }
}

fn de(buf: &[u8], state: &mut Vec<i64>) -> (Vec<Op>, Cont) {
    let u64at = |p: usize| u64::from_le_bytes(buf[p..p + 8].try_into().unwrap());
    let c = Cont { step: u64at(0), acc: u64at(8) as i64 };
    let ql = if buf[16..24] == [0xff; 8] { 0 } else { u64at(16) as usize };
    let mut p = 24;
    let mut q = Vec::with_capacity(ql);
    for _ in 0..ql {
        let idx = u32::from_le_bytes(buf[p..p + 4].try_into().unwrap());
        let eff = [Eff::Read, Eff::Merge, Eff::Excl, Eff::Fence][buf[p + 4] as usize];
        let key = u32::from_le_bytes(buf[p + 5..p + 9].try_into().unwrap());
        let amt = i64::from_le_bytes(buf[p + 9..p + 17].try_into().unwrap());
        q.push(Op { idx, eff, key, amt, arrive_ns: 0 });
        p += 17;
    }
    let kind = buf[p];
    let n = u64at(p + 1) as usize;
    p += 9;
    if kind == 0 {
        state.resize(n, 0);
        let dst = unsafe { std::slice::from_raw_parts_mut(state.as_mut_ptr() as *mut u8, n * 8) };
        dst.copy_from_slice(&buf[p..p + n * 8]);
    } else {
        for _ in 0..n {
            let k = u32::from_le_bytes(buf[p..p + 4].try_into().unwrap()) as usize;
            state[k] = i64::from_le_bytes(buf[p + 4..p + 12].try_into().unwrap());
            p += 12;
        }
    }
    (q, c)
}

fn scan_step(state: &[i64], c: &mut Cont, chunk: u64) -> bool {
    let end = (c.step + chunk).min(state.len() as u64);
    for i in c.step..end {
        c.acc = c.acc.wrapping_add(state[i as usize]);
    }
    c.step = end;
    c.step >= state.len() as u64
}

fn migrate() {
    let gbps: f64 = arg("gbps", "10").parse().unwrap();
    println!("# migration: pause = source stops -> destination resumes (same process, threads, mpsc)");
    println!("# 'net est' adds bytes*8/{gbps}Gbps for the bytes shipped during the pause (estimate, not measured)");
    println!("| state | method | bytes in pause | ser us | deser us | pause us (measured) | pause + net est us | precopy bytes (background) | fork clone us | correct |");
    println!("|---|---|---|---|---|---|---|---|---|---|");
    for &kk in &[1usize << 10, 1 << 14, 1 << 17, 1 << 20, 1 << 22, 1 << 25] {
        for method in ["stop-and-copy", "pre-copy"] {
            let mut rng = Rng(9);
            let mut state: Vec<i64> = (0..kk as i64).collect();
            // fork: value semantics => a copy is a full independent replica
            let tf = Instant::now();
            let fork = black_box(state.clone());
            let fork_us = tf.elapsed().as_nanos() as f64 / 1e3;
            drop(fork);
            // workload: merges at a steady rate into a skewed key set; a long scan in flight
            let ops: Vec<Op> = (0..20_000u32)
                .map(|i| {
                    let key = if rng.f() < 0.5 { (rng.next() % 64) as u32 } else { (rng.next() % kk as u64) as u32 };
                    Op { idx: i, eff: Eff::Merge, key, amt: 1, arrive_ns: 0 }
                })
                .collect();
            // reference
            // sequential semantics: first half of ops, then the scan (in flight at
            // migration time), then the queued second half.
            let mut refst = state.clone();
            let half = ops.len() / 2;
            for o in &ops[..half] {
                apply_seq(&mut refst, o);
            }
            let mut rc = Cont { step: 0, acc: 0 };
            while !scan_step(&refst, &mut rc, 4096) {}
            for o in &ops[half..] {
                apply_seq(&mut refst, o);
            }

            let (tx, rx) = mpsc::channel::<(Vec<u8>, Instant)>();
            let (ack_tx, ack_rx) = mpsc::channel::<()>();
            let dest = std::thread::spawn(move || {
                qos();
                let mut st: Vec<i64> = Vec::new();
                let mut pause = 0f64;
                let mut deser = 0f64;
                let mut c = Cont { step: 0, acc: 0 };
                let mut q = Vec::new();
                while let Ok((buf, stopped)) = rx.recv() {
                    let td = Instant::now();
                    let (qq, cc) = de(&buf, &mut st);
                    deser = td.elapsed().as_nanos() as f64 / 1e3;
                    if buf[16..24] == [0xff; 8] {
                        let _ = ack_tx.send(()); // round-1 copy installed
                    } else {
                        // final message carries the real queue+cont
                        q = qq;
                        c = cc;
                        pause = stopped.elapsed().as_nanos() as f64 / 1e3;
                    }
                }
                // resume: finish the suspended scan from its continuation, then
                // drain the pending effect queue behind it
                while !scan_step(&st, &mut c, 4096) {}
                for o in &q {
                    apply_seq(&mut st, o);
                }
                (st, c, pause, deser)
            });
            // source: run half of the ops, plus part of the scan
            let mut buf = Vec::new();
            let mut ser_us = 0f64;
            let mut pre_bytes = 0usize;
            let mut c = Cont { step: 0, acc: 0 };
            let bytes_pause;
            if method == "stop-and-copy" {
                for o in &ops[..half] {
                    apply_seq(&mut state, o);
                }
                scan_step(&state, &mut c, 4096);
                let stopped = Instant::now();
                ser(&state, None, &ops[half..], c, &mut buf);
                ser_us = stopped.elapsed().as_nanos() as f64 / 1e3;
                bytes_pause = buf.len();
                tx.send((std::mem::take(&mut buf), stopped)).unwrap();
            } else {
                // round 1: background full copy while the object keeps serving
                let mut sentinel = Vec::new();
                ser(&state, None, &[], c, &mut sentinel);
                sentinel[16..24].copy_from_slice(&[0xff; 8]);
                pre_bytes = sentinel.len();
                tx.send((sentinel, Instant::now())).unwrap();
                let mut dirty_bits = vec![false; kk];
                let mut dirty = Vec::new();
                for o in &ops[..half] {
                    apply_seq(&mut state, o);
                    if !dirty_bits[o.key as usize] {
                        dirty_bits[o.key as usize] = true;
                        dirty.push(o.key);
                    }
                }
                scan_step(&state, &mut c, 4096);
                ack_rx.recv().unwrap(); // switch over only once round 1 is installed
                let stopped = Instant::now();
                ser(&state, Some(&dirty), &ops[half..], c, &mut buf);
                ser_us = stopped.elapsed().as_nanos() as f64 / 1e3;
                bytes_pause = buf.len();
                tx.send((std::mem::take(&mut buf), stopped)).unwrap();
            }
            drop(tx);
            let (st, dc, pause, deser) = dest.join().unwrap();
            let ok = st == refst && dc == rc;
            let net = bytes_pause as f64 * 8.0 / (gbps * 1e9) * 1e6;
            println!(
                "| {} KiB | {method} | {bytes_pause} | {ser_us:.1} | {deser:.1} | {pause:.1} | {:.1} | {pre_bytes} | {fork_us:.1} | {} |",
                kk * 8 / 1024,
                pause + net,
                if ok { "OK" } else { "FAIL" }
            );
        }
    }
}

fn main() {
    qos();
    match std::env::args().nth(1).as_deref() {
        Some("throughput") => throughput(),
        Some("latency") => latency(),
        Some("migrate") => migrate(),
        _ => eprintln!("usage: elastic throughput|latency|migrate [--m N --cost NS --hot F --ns 1,2,4]"),
    }
}

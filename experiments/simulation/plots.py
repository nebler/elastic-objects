import json, os, math
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt

D = os.path.dirname(os.path.abspath(__file__)); RES = os.path.join(D, 'results'); OUT = os.path.join(D, 'charts')
os.makedirs(OUT, exist_ok=True)
COL = {'A': '#257de0', 'B': '#f47230', 'C': '#00b894', 'D': '#f2a600', 'E': '#ee7fac'}
NAME = {'A': 'A Durable Object', 'B': 'B static shards', 'C': 'C elastic', 'D': 'D continuation', 'E': 'E elastic+cont+batch'}
plt.rcParams.update({'font.size': 10, 'axes.spines.top': False, 'axes.spines.right': False,
                     'axes.edgecolor': '#999999', 'axes.labelcolor': '#191919', 'xtick.color': '#666666',
                     'ytick.color': '#666666', 'axes.grid': True, 'grid.color': '#eeeeee', 'grid.linewidth': 0.8})
load = lambda n: json.load(open(os.path.join(RES, n + '.json')))


def ceiling():
    R = load('ceiling'); mixes = list(dict.fromkeys(r['mix'] for r in R)); S = 'ABCE'
    fig, ax = plt.subplots(figsize=(11, 4.5)); w = 0.2
    for j, s in enumerate(S):
        xs, ys = [], []
        for i, m in enumerate(mixes):
            r = [x for x in R if x['mix'] == m and x['strategy'] == s][0]
            xs.append(i + (j - 1.5) * w); ys.append(max(r['ceiling'], 1))
            if r['capped']:
                ax.text(i + (j - 1.5) * w, r['ceiling'] * 1.08, '+', ha='center', fontsize=9, color='#191919')
        ax.bar(xs, ys, w * 0.9, color=COL[s], label=NAME[s])
    ax.set_yscale('log'); ax.set_ylim(150, 6e5); ax.set_xticks(range(len(mixes))); ax.set_xticklabels([m.replace('default ', 'default\n') for m in mixes], fontsize=8)
    ax.set_ylabel('max ops/s on ONE key\n(>=99% ok, p99<=400 ms)'); ax.legend(frameon=False, ncol=4, loc='upper right')
    ax.set_title('Throughput ceiling per logical object vs op mix  ("+" = hit sweep cap of 64k/s)', loc='left')
    fig.tight_layout(); fig.savefig(os.path.join(OUT, 'ceiling.png'), dpi=140); plt.close(fig)


def spike():
    R = load('spike'); fig, axs = plt.subplots(2, 1, figsize=(10, 6), sharex=True)
    for r in R:
        s = r['label']
        if s in ('B', 'D'):
            continue
        ts = [x for x in r['ts'] if x['n'] > 0]
        t = [x['t'] / 1000 for x in ts]
        axs[0].plot(t, [x['p99'] for x in ts], color=COL[s], lw=2, label=NAME[s])
        axs[1].plot(t, [x['ok_frac'] for x in ts], color=COL[s], lw=2, label=NAME[s])
    for a in axs:
        a.axvspan(8, 18, color='#f2f2f2', zorder=0)
    axs[0].set_yscale('log'); axs[0].set_ylabel('hot-key p99 (ms)'); axs[1].set_ylabel('success fraction')
    axs[1].set_xlabel('time (s); shaded = unanticipated key spikes to 8k req/s (B, D identical to A)')
    axs[0].legend(frameon=False); axs[0].set_title('Hot-key spike', loc='left')
    fig.tight_layout(); fig.savefig(os.path.join(OUT, 'spike.png'), dpi=140); plt.close(fig)


def shift():
    R = load('shift'); fig, ax = plt.subplots(figsize=(10, 4))
    for r in R:
        s = r['label']
        if s in ('B', 'D', 'E'):
            continue
        ts = [x for x in r['ts'] if x['n'] > 0 and x['reg_p99']['eu'] == x['reg_p99']['eu']]
        ax.plot([x['t'] / 1000 for x in ts], [x['reg_p99']['eu'] for x in ts], color=COL[s], lw=2, label=NAME[s] + ' (EU clients)')
        for ev in r['all']['events']:
            if ev[2] == 0:
                ax.axvline(ev[0] / 1000, color=COL[s], ls='--', lw=1)
                ax.text(ev[0] / 1000 + 0.5, 20, f'leader migrates {ev[3]}->{ev[4]}', fontsize=8, color='#191919')
    ax.axvspan(10, 15, color='#f2f2f2', zorder=0)
    ax.set_yscale('log'); ax.set_ylabel('hot-key p99, EU clients (ms)'); ax.set_xlabel('time (s); shaded = load shifts US -> EU')
    ax.legend(frameon=False, loc='upper right'); ax.set_title('Region shift (mix R60/C20/X20)', loc='left')
    fig.tight_layout(); fig.savefig(os.path.join(OUT, 'shift.png'), dpi=140); plt.close(fig)


def cont():
    R = {r['label']: r for r in load('contsweep')}; ks = [1, 2, 4, 8]
    fig, ax = plt.subplots(figsize=(8, 4.2))
    series = [('A', 'A k={k} cont=1024', '-', NAME['A']), ('C', 'C k={k} cont=1024', '-', NAME['C']),
              ('D', 'D k={k} cont=1024', '-', 'D continuation 1 KB'), ('D', 'D k={k} cont=1048576', ':', 'D continuation 1 MB'),
              ('E', 'E k={k} cont=1024', '-', 'E 1 KB')]
    for s, pat, ls, lab in series:
        ax.plot(ks, [R[pat.format(k=k)]['all']['p50_x'] for k in ks], color=COL[s], ls=ls, lw=2, marker='o', ms=6, label=lab)
    ax.set_xscale('log', base=2); ax.set_xticks(ks); ax.set_xticklabels(ks)
    ax.set_xlabel('sequential object calls per request (k)'); ax.set_ylabel('p50 latency, exclusive requests (ms)')
    ax.legend(frameon=False); ax.set_title('Continuation migration vs chatty RPC (A and C overlap; D 1KB and E overlap)', loc='left')
    fig.tight_layout(); fig.savefig(os.path.join(OUT, 'continuation.png'), dpi=140); plt.close(fig)


def skew():
    R = load('skew'); fig, ax = plt.subplots(figsize=(8, 4.2))
    for s in 'ABCDE':
        rows = sorted([r for r in R if r['label'].startswith(s + ' ')], key=lambda r: float(r['label'].split('=')[1]))
        zs = [float(r['label'].split('=')[1]) for r in rows]
        ax.plot(zs, [r['hot']['p99'] for r in rows], color=COL[s], lw=2, marker='o', ms=6, label=NAME[s])
    ax.set_yscale('log'); ax.set_xlabel('Zipf exponent s (1000 keys, 15k req/s total, bursty)')
    ax.set_ylabel('hottest-key p99 (ms)'); ax.legend(frameon=False, fontsize=8)
    ax.set_title('Skew sweep (A and D overlap)', loc='left')
    fig.tight_layout(); fig.savefig(os.path.join(OUT, 'skew.png'), dpi=140); plt.close(fig)


if __name__ == '__main__':
    for f in (ceiling, spike, shift, cont, skew):
        f()
    print('ok', os.listdir(OUT))

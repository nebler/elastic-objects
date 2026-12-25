"""Charts from results/*.json: python plots.py, with matplotlib (experiments/simulation/.venv has it). Every number is simulated."""
import json
import statistics as st
from collections import defaultdict

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

INK, SOFT, GRID, BASE = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
COLOR = {"A": "#257de0", "E*": "#eb6834", "X": "#1baf7a"}
MARK = {"A": "s", "E*": "^", "X": "o"}
NAME = {"A": "one central object", "E*": "elastic, hand-tuned", "X": "adaptive"}
plt.rcParams.update({"font.size": 10, "font.family": "sans-serif", "text.color": INK, "axes.labelcolor": SOFT, "xtick.color": SOFT, "ytick.color": SOFT, "axes.edgecolor": BASE,
                     "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True, "svg.hashsalt": "adaptive"})


def table(names, metric):
    """{(demand, system): {rate: median over seeds}}. Of the two hand-tuned settings the one with the better value counts."""
    got = defaultdict(lambda: defaultdict(list))
    for name in names:
        for r in json.load(open(f"results/{name}.json"))["rows"]:
            got[r["point"]["demand"], r["system"]][r["point"]["rate"]].append(r["m"][metric])
    mid = {k: {rate: st.median(v) for rate, v in d.items()} for k, d in got.items()}
    for demand in ("spread", "moving"):
        a, b = mid.get((demand, "E*"), {}), mid.get((demand, "E*slow"), {})
        mid[demand, "E*"] = {rate: min(a[rate], b.get(rate, 1e9)) for rate in a}
    return mid


def envelope():
    names = ["envelope", "envelope-high"]
    ok = table(names, "ok")
    fig, ax = plt.subplots(3, 2, figsize=(10.5, 10), sharex=True, sharey="row")
    for row, (metric, title) in enumerate([("p50", "Median wait, ms"), ("p99", "99th percentile of the wait, ms"), ("cost", "Dollars per million requests (modelled)")]):
        t = table(names, metric)
        for col, demand in enumerate(["spread", "moving"]):
            p = ax[row][col]
            for s in ("A", "E*", "X"):
                xy = sorted(t[demand, s].items())
                # A central object that turns callers away has no comparable figure.
                good = [(x, y) for x, y in xy if ok[demand, s][x] > 0.95]
                p.plot(*zip(*good), color=COLOR[s], marker=MARK[s], ms=6, lw=2, mec="white", mew=1, label=NAME[s])
                if s == "A" and len(good) < len(xy) and row < 2:
                    p.annotate("above this it\nturns callers away", good[-1], xytext=(-75 if row else -20, 14 if row else -28), textcoords="offset points", fontsize=8, color=SOFT)
            p.set_xscale("log")
            p.set_yscale("log")
            if row == 0:
                p.set_title("Demand spread over five regions" if demand == "spread" else "80% of demand in one region, which changes", loc="left", fontsize=10, color=INK)
            if row == 2:
                p.set_xlabel("requests per second on one object")
                p.set_yticks([2, 5, 10, 20, 50], ["$2", "$5", "$10", "$20", "$50"])
                p.minorticks_off()
                p.set_xticks([0.1, 1, 10, 100, 1000], ["0.1", "1", "10", "100", "1,000"])
            if col == 0:
                p.set_ylabel(title)
    fig.legend(*ax[0][0].get_legend_handles_labels(), frameon=False, loc="upper left", bbox_to_anchor=(0.005, 0.968), ncols=3)
    fig.suptitle("Adaptive stays within 35% of the central bill, and has a tuned object's median wait once the load can pay for copies (simulated)", x=0.01, ha="left", fontsize=12)
    fig.tight_layout(rect=(0, 0, 1, 0.965))
    fig.savefig("charts/1-envelope.png", dpi=150, facecolor="white", bbox_inches="tight")
    fig.savefig("charts/1-envelope.svg", facecolor="white", bbox_inches="tight", metadata={"Date": None})


def flapping():
    rows = json.load(open("results/hazards-flapping.json"))["rows"]
    fig, ax = plt.subplots(1, 2, figsize=(10.5, 3.6), sharey=True)
    for p, pattern in zip(ax, dict.fromkeys(r["pattern"] for r in rows)):
        for s in ("A", "E*", "X"):
            xs = [(r["everySec"], r["cost"]) for r in rows if r["pattern"] == pattern and r["system"] == s]
            p.plot(*zip(*xs), color=COLOR[s], marker=MARK[s], ms=7, lw=2, mec="white", mew=1, label=NAME[s])
        p.set_title({"2 or 60/s": "Load jumps between 2 and 60 requests/s"}.get(pattern, "30 requests/s, all from one region, then from the next"), loc="left", fontsize=10)
        p.set_xlabel("seconds between changes")
        p.set_xscale("log")
        p.set_xticks([3, 10, 30, 60], ["3", "10", "30", "60"])
        p.minorticks_off()
        p.set_ylim(0, 5.2)
    ax[0].set_ylabel("Dollars per million requests")
    ax[0].legend(frameon=False, loc="lower right")
    fig.tight_layout()
    fig.savefig("charts/2-flapping.png", dpi=150, facecolor="white", bbox_inches="tight")


envelope()
flapping()

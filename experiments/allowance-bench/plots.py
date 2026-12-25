"""Charts from results/*.json. Every number in them is simulated."""
import json
import statistics as st
from collections import defaultdict

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

INK, SOFT, GRID, BASE = "#191919", "#666666", "#e7e7e7", "#c2c2c2"
# Colour follows the system in every chart.
COLOR = {"A": "#257de0", "E*": "#f47230", "D+": "#00b894", "C=": "#f2a600", "E": "#ee7fac", "C": "#008a17", "C-forecast": "#f2a600", }
NAME = {
    "A": "A central check", "A+": "A+ central, call started at once", "L": "L central ledger", "B": "B check, then record", "C": "C split, perfect forecast",
    "C=": "C= split, equal", "C-forecast": "C split, old forecast", "D": "D ThrottleKit twoTier", "D-durable": "D-durable, with regional writes", "D+": "D+ leases, durable, strict tail", "D-federate": "D-federate as shipped",
    "D-queued": "D-queued federate", "D-norefund": "D-norefund", "E": "E elastic, defaults", "E*": "E* elastic, tuned", "F": "F local counters, 1 s sync",
}
plt.rcParams.update({"font.size": 10, "font.family": "sans-serif", "text.color": INK, "axes.labelcolor": SOFT, "xtick.color": SOFT, "ytick.color": SOFT, "axes.edgecolor": BASE,
                     "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.8, "axes.axisbelow": True})


def rows(name):
    with open(f"results/{name}.json") as f:
        return json.load(f)["rows"]


def table(name, metric, key):
    """{system: {point: median over seeds}}"""
    got = defaultdict(lambda: defaultdict(list))
    for r in rows(name):
        got[r["system"]][key(r["point"])].append(metric(r["m"]))
    return {s: {k: st.median(v) for k, v in d.items()} for s, d in got.items()}


def save(fig, name):
    fig.tight_layout()
    fig.savefig(f"charts/{name}.png", dpi=150, facecolor="white", bbox_inches="tight")
    plt.close(fig)


def lines(ax, data, systems):
    for s in systems:
        xs = sorted(data[s])
        ax.plot(xs, [data[s][x] for x in xs], color=COLOR[s], lw=2, marker="o", ms=5, label=NAME[s])


def bars(ax, vals, fmt, title, xlabel):
    names = list(vals)
    ax.barh(range(len(names)), [vals[n] for n in names], height=0.62, color="#257de0")
    ax.set_yticks(range(len(names)), [NAME[n] for n in names], color=INK)
    ax.invert_yaxis()
    ax.grid(axis="y", visible=False)
    top = max(vals.values()) or 1
    for i, n in enumerate(names):
        ax.text(vals[n] + top * 0.015, i, fmt(vals[n]), va="center", color=INK, fontsize=9)
    ax.set_xlim(0, top * 1.18)
    ax.set_title(title, loc="left", fontsize=11, color=INK)
    ax.set_xlabel(xlabel)


def exhaust():
    pt = lambda p: p["trace"]
    order = ["A", "A+", "L", "B", "C", "C=", "D", "D-durable", "D+", "D-federate", "E", "E*", "F"]
    over = table("exhaust", lambda m: 100 * m["overspend"], pt)
    avoid = table("exhaust", lambda m: 100 * m["avoidableShare"], pt)
    p99 = table("exhaust", lambda m: m["p99"], pt)
    fig, ax = plt.subplots(1, 3, figsize=(15, 4.6), sharey=True)
    bars(ax[0], {s: over[s]["azure-conv"] for s in order}, lambda v: f"{v:.1f}%", "Overspend", "% of the budget")
    bars(ax[1], {s: avoid[s]["azure-conv"] for s in order}, lambda v: f"{v:.1f}%", "Refused although money was left", "% of the requests that could be funded")
    bars(ax[2], {s: p99[s]["azure-conv"] for s in order}, lambda v: f"{v:.0f}", "p99 added latency of admitted requests", "ms")
    fig.suptitle("A budget for 70% of the demand, 50 requests/s from five regions (simulated, Azure trace)", x=0.01, ha="left", fontsize=12.5, color=INK)
    save(fig, "1-exhaustion")


def size():
    rates = sorted({r["point"]["rate"] for r in rows("grid-size")})
    systems = ["A", "C=", "D+", "E", "E*"]
    fig, ax = plt.subplots(3, len(rates), figsize=(4.6 * len(rates), 10), sharey="row")
    for j, rate in enumerate(rates):
        for i, f in enumerate([lambda m: 100 * m["avoidableShare"], lambda m: 100 * m["used"], lambda m: m["p99"]]):
            got = defaultdict(lambda: defaultdict(list))
            for r in rows("grid-size"):
                if r["point"]["rate"] == rate:
                    got[r["system"]][r["point"]["seconds"]].append(f(r["m"]))
            lines(ax[i][j], {s: {k: st.median(v) for k, v in d.items()} for s, d in got.items()}, systems)
            ax[i][j].set_xscale("log")
            ax[i][j].set_xticks([1, 3, 10, 30, 100], ["1", "3", "10", "30", "100"])
            ax[i][j].minorticks_off()
        ax[0][j].set_title(f"{rate} requests/s", loc="left", fontsize=11)
        ax[2][j].set_xlabel("budget, in seconds of demand")
    ax[0][0].set_ylabel("refused although money was left, %")
    ax[1][0].set_ylabel("budget or demand really served, %")
    ax[2][0].set_ylabel("p99 added latency, ms")
    h, l = ax[0][0].get_legend_handles_labels()
    fig.legend(h, l, loc="upper center", ncol=5, frameon=False, bbox_to_anchor=(0.5, 1.0))
    fig.suptitle("Small budgets: what each design refuses and how long it takes (simulated)", x=0.01, y=1.03, ha="left", fontsize=12.5)
    save(fig, "2-budget-size")


def rate():
    systems = ["A", "D+", "E", "E*"]
    fig, ax = plt.subplots(1, 3, figsize=(15, 4.4))
    five = lambda f: {s: {k[1]: v for k, v in d.items() if k[0] == 5} for s, d in table("grid-rate", f, lambda p: (p["regions"], p["rate"])).items()}
    for a, f, t in [(ax[0], lambda m: m["p50"], "p50 added latency, ms"), (ax[1], lambda m: m["p99"], "p99 added latency, ms"), (ax[2], lambda m: m["dollarsPerMillion"]["total"], "dollars per million requests (list prices, log scale)")]:
        lines(a, five(f), systems)
        a.set_xscale("log")
        a.set_xticks([0.1, 1, 5, 20, 100, 500], ["0.1", "1", "5", "20", "100", "500"])
        a.minorticks_off()
        a.set_xlabel("requests/s for one budget, five regions with equal traffic")
        a.set_title(t, loc="left", fontsize=11)
    ax[2].set_yscale("log")
    ax[2].set_yticks([1, 2, 5, 10, 20, 50], ["$1", "$2", "$5", "$10", "$20", "$50"])
    ax[2].minorticks_off()
    h, l = ax[0].get_legend_handles_labels()
    fig.legend(h, l, loc="upper center", ncol=5, frameon=False, bbox_to_anchor=(0.5, 1.02))
    fig.suptitle("A budget that never runs out, by request rate (simulated)", x=0.01, y=1.06, ha="left", fontsize=12.5)
    save(fig, "3-rate")


def forecast():
    systems = ["C-forecast", "D+", "E", "E*"]
    fig, ax = plt.subplots(1, 2, figsize=(11, 4.2))
    for a, f, t in [(ax[0], lambda m: 100 * m["avoidableShare"], "refused although money was left, %"), (ax[1], lambda m: 100 * m["used"], "budget or demand really served, %")]:
        d = table("forecast", f, lambda p: 100 * p["moved"])
        lines(a, d, systems)
        a.set_xlabel("traffic that moved to another region after the split was made, %")
        a.set_title(t, loc="left", fontsize=11)
    h, l = ax[0].get_legend_handles_labels()
    fig.legend(h, l, loc="upper center", ncol=4, frameon=False, bbox_to_anchor=(0.5, 1.02))
    fig.suptitle("How wrong may a fixed split be? Budget 5% above demand, 50 requests/s (simulated)", x=0.01, y=1.07, ha="left", fontsize=12.5)
    save(fig, "4-forecast")


for f in (exhaust, size, rate, forecast):
    f()

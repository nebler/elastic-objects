"""Charts from results/*.json. Run with ../simulation/.venv/bin/python plots.py"""
import json, os
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = os.path.dirname(os.path.abspath(__file__))
R = lambda n: json.load(open(f"{here}/results/{n}.json"))
BLUE, ORANGE, GREEN, RED, GREY = "#2a6fbb", "#d9822b", "#3a9b6b", "#c0392b", "#8a8f98"
plt.rcParams.update({"figure.dpi": 150, "font.size": 10, "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "grid.color": "#e6e8eb", "axes.axisbelow": True})


def out(fig, name):
    fig.tight_layout()
    fig.savefig(f"{here}/charts/{name}.png")
    plt.close(fig)


# 1. ceiling vs exclusive fraction
d = R("a1-mix")
fig, ax = plt.subplots(figsize=(7.6, 4.6))
xs = [r["x"] * 100 for r in d["rows"]]
ax.plot(xs, [r["elastic"] for r in d["rows"]], color=BLUE, lw=2.5, marker="o", ms=4)
ax.annotate("elastic object", (30, d["rows"][6]["elastic"]), xytext=(8, 8), textcoords="offset points", color=BLUE, weight="bold")
for h, c in (("0", GREEN), ("0.2", GREEN), ("0.5", ORANGE), ("0.8", RED)):
    v = d["rows"][0][f"split8 hot {h}"]
    ax.axhline(v, color=c, lw=1.4, ls="--")
    ax.text(101, v, f"8 shards, hot key {float(h)*100:.0f}%", color=c, va="center", fontsize=8.5)
ax.axhline(d["rows"][0]["plain"], color=GREY, lw=1.4)
ax.text(101, d["rows"][0]["plain"] * 0.93, "one plain object", color=GREY, va="center", fontsize=8.5)
for c in d["cross"]:
    x = float(c["split wins above x ="].rstrip("%"))
    ax.plot([x], [c["split ceiling"]], "o", color="black", ms=5)
    ax.annotate(f"{x:.0f}%", (x, c["split ceiling"]), xytext=(5, 6), textcoords="offset points", fontsize=8.5)
ax.set_yscale("log")
ax.set_yticks([1000, 2000, 4000, 8000, 16000], ["1k", "2k", "4k", "8k", "16k (cap of the sweep)"])
ax.minorticks_off()
ax.set_xlim(0, 100)
ax.set_xlabel("exclusive ops, % of traffic")
ax.set_ylabel("max ops/s on one object")
ax.set_title("Splitting by key wins once the exclusive share passes\nthe hottest shard's share of traffic (simulated)", loc="left", fontsize=11)
out(fig, "1-op-mix")

# 2. sell-out phases
d = R("a2-escrow")
ph = [">10% left", "10–1% left", "last 1%", "sold out"]
fig, axs = plt.subplots(1, 2, figsize=(9, 3.8), sharey=True)
for ax, k in zip(axs, ("buy p50 ms", "p99 ms")):
    for i, (m, c) in enumerate((("escrow", BLUE), ("exclusive", GREY))):
        ys = [next(r for r in d["phases"] if r["method"] == m and r["phase"] == p)[k] for p in ph]
        b = ax.bar([x + (i - 0.5) * 0.38 for x in range(4)], ys, 0.36, color=c, label=m)
        ax.bar_label(b, fmt="%.0f", fontsize=8)
    ax.set_xticks(range(4), ph)
    ax.set_title({"buy p50 ms": "median", "p99 ms": "99th percentile"}[k], loc="left", fontsize=10)
    ax.grid(axis="x", visible=False)
axs[0].set_ylabel("buy latency, ms")
axs[0].legend(frameon=False)
fig.suptitle("Escrow is fast until the last 1% of stock (5,000 units, 800 buys/s, simulated)", x=0.01, ha="left", fontsize=11)
out(fig, "2-escrow-scarcity")

# 3. what a partition can strand
d = R("a4-faults")
q = [r for r in d["hold"] if r["borrow horizon ms"] == 1000]
fig, ax = plt.subplots(figsize=(7.2, 4))
for i, (k, c, l) in enumerate((("units held, mean", BLUE, "average moment"), ("max", RED, "worst moment"))):
    b = ax.bar([x + (i - 0.5) * 0.38 for x in range(len(q))], [r[k] for r in q], 0.36, color=c, label=l)
    ax.bar_label(b, fmt="%.0f", fontsize=8)
ax.set_xticks(range(len(q)), [str(r["region's buys/s"]) + "/s" for r in q])
ax.set_xlabel("purchases per second in the region")
ax.set_ylabel("units held by the region")
ax.grid(axis="x", visible=False)
ax.legend(frameon=False, loc="upper left")
ax.set_title("A cut-off region strands seconds of its own demand, not minutes (simulated)", loc="left", fontsize=11)
out(fig, "3-stranded-units")

# 4. gossip cost
d = R("a5-cost")
fig, ax = plt.subplots(figsize=(7.2, 4.2))
for l, c in (("busy", BLUE), ("idle", GREY)):
    q = [r for r in d["gossip"] if r["load"] == l]
    ax.plot([r["copies"] for r in q], [float(r["RPC/month (star)"].rstrip("M")) for r in q], color=c, marker="o", lw=2, label=f"star, {l} (simulated)")
q = [r for r in d["gossip"] if r["load"] == "busy" and r["copies"] > 1]
ax.plot([r["copies"] for r in q], [float(r["full mesh would be"].rstrip("M")) for r in q], color=RED, ls="--", lw=1.6, label="full mesh, 50 ms (arithmetic)")
ax.set_xscale("log"); ax.set_yscale("log")
ax.set_xticks([1, 5, 10, 20, 40, 100, 200], ["1", "5", "10", "20", "40", "100", "200"])
ax.minorticks_off()
ax.set_xlabel("copies"); ax.set_ylabel("replication RPC, millions per month")
ax.legend(frameon=False)
ax.set_title("Star gossip grows with the number of copies; a mesh with its square", loc="left", fontsize=11)
out(fig, "4-gossip-cost")

# 5. staleness
d = R("a6-staleness")
fig, ax = plt.subplots(figsize=(7.2, 4))
xs = range(len(d["obs"]))
for i, (k, c, l) in enumerate((("reported p99", GREY, "what the runtime reports (p99)"), ("p99 ms", BLUE, "what a read really misses (p99)"))):
    b = ax.bar([x + (i - 0.5) * 0.38 for x in xs], [r[k] for r in d["obs"]], 0.36, color=c, label=l)
    ax.bar_label(b, fmt="%.0f", fontsize=8)
ax.axhline(1000, color=RED, ls="--", lw=1.2)
ax.text(-0.45, 1030, "maxStalenessMs = 1,000", color=RED, fontsize=8.5)
ax.set_xticks(list(xs), [f"{r['gossip ms']} ms" for r in d["obs"]])
ax.set_xlabel("gossip interval"); ax.set_ylabel("ms")
ax.grid(axis="x", visible=False)
ax.legend(frameon=False)
ax.set_title("Reads are staler than the runtime says (simulated)", loc="left", fontsize=11)
out(fig, "5-staleness")

# 6. thrash
d = R("a7-thrash")
fig, ax = plt.subplots(figsize=(7.2, 4))
xs = [r["flips every s"] for r in d["pp"]]
ax.plot(xs, [r["moving: mean ms"] for r in d["pp"]], color=BLUE, marker="o", lw=2, label="leader follows demand")
ax.plot(xs, [r["fixed: mean ms"] if "fixed: mean ms" in r else r["fixed us-east: mean ms"] for r in d["pp"]], color=GREY, marker="o", lw=2, label="leader stays in us-east")
ax.set_xscale("log"); ax.set_xticks(xs, [f"{x:g}" for x in xs]); ax.minorticks_off()
ax.set_ylim(0)
ax.set_xlabel("demand flips between eu and asia every … seconds"); ax.set_ylabel("mean exclusive latency, ms")
ax.legend(frameon=False)
ax.set_title("Chasing demand costs latency when it flips faster than the 5 s cooldown", loc="left", fontsize=11)
out(fig, "6-leader-thrash")

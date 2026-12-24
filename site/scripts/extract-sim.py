"""Extract the time series the site draws from experiments/simulation/results/*.json.

Run from site/:  python3 scripts/extract-sim.py
Writes src/data/sim-series.json. Every number is copied, not modelled.
"""
import json, math, os

ROOT = os.path.join(os.path.dirname(__file__), "..", "..", "experiments", "simulation", "results")
OUT = os.path.join(os.path.dirname(__file__), "..", "src", "data", "sim-series.json")

def load(name):
    with open(os.path.join(ROOT, name + ".json")) as f:
        return json.load(f)

def num(x):
    return None if x is None or (isinstance(x, float) and math.isnan(x)) else round(x, 2)

out = {"spike": {}, "shift": {}, "skew": {}, "cont": {}}
for r in load("spike"):
    s = r["label"]
    ts = [x for x in r["ts"] if x["n"] > 0]
    out["spike"][s] = [[x["t"] / 1000, num(x["p50"]), num(x["p99"]), num(x["ok_frac"])] for x in ts]
for r in load("shift"):
    s = r["label"]
    ts = [x for x in r["ts"] if x["n"] > 0 and x["reg_p99"]["eu"] == x["reg_p99"]["eu"]]
    out["shift"][s] = {
        "eu_p99": [[x["t"] / 1000, num(x["reg_p99"]["eu"])] for x in ts],
        "moves": [[ev[0] / 1000, ev[3], ev[4]] for ev in r["all"].get("events", []) if ev[2] == 0],
    }
for r in load("skew"):
    s, z = r["label"].split(" ")[0], float(r["label"].split("=")[1])
    out["skew"].setdefault(s, []).append([z, num(r["hot"]["p99"]), num(r["hot"]["ok_frac"])])
for s in out["skew"]:
    out["skew"][s].sort()
R = {r["label"]: r for r in load("contsweep")}
for key, pat in [("A", "A k={k} cont=1024"), ("C", "C k={k} cont=1024"), ("D1KB", "D k={k} cont=1024"),
                 ("D1MB", "D k={k} cont=1048576"), ("E", "E k={k} cont=1024")]:
    out["cont"][key] = [[k, num(R[pat.format(k=k)]["all"]["p50_x"])] for k in (1, 2, 4, 8)]

with open(OUT, "w") as f:
    json.dump(out, f, separators=(",", ":"))
print("wrote", OUT, os.path.getsize(OUT), "bytes")

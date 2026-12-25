"""Shrink the two public traces to what the bench replays: arrival time (ms), input tokens, output tokens.

Run with `python -I prep.py <third-party dir> <output dir>`. Sources (both CC-BY 4.0):
  Azure LLM inference trace 2023, conversation service (Splitwise, ISCA 2024).
  BurstGPT (Wang et al.), BurstGPT_1.csv: the 20,000 successful requests in a row (within four hours) whose rate varies most.
"""
import csv, datetime, json, sys
import numpy as np

src, out = sys.argv[1], sys.argv[2]


def save(name, t, i, o, note):
    d = {"source": note, "t": [round(float(x), 1) for x in t - t[0]], "in": [int(x) for x in i], "out": [int(x) for x in o]}
    with open(f"{out}/{name}.json", "w") as f:
        json.dump(d, f, separators=(",", ":"))
    g = np.diff(t)
    print(name, len(t), "requests", round((t[-1] - t[0]) / 1000), "s, gap CV", round(g.std() / g.mean(), 2),
          "requests per minute: mean", round(len(t) / (t[-1] - t[0]) * 60000), "max", int(np.bincount(((t - t[0]) // 60000).astype(int)).max()))


with open(f"{src}/azure/AzureLLMInferenceTrace_conv.csv") as f:
    rows = list(csv.DictReader(f))
t = np.array([datetime.datetime.fromisoformat(r["TIMESTAMP"][:26]).timestamp() * 1000 for r in rows])
save("azure-conv", t, [int(r["ContextTokens"]) for r in rows], [int(r["GeneratedTokens"]) for r in rows],
     "Azure LLM inference trace 2023, conversation (CC-BY 4.0), github.com/Azure/AzurePublicDataset")

r = np.genfromtxt(f"{src}/burstgpt/BurstGPT_1.csv", delimiter=",", skip_header=1, usecols=(0, 2, 3))
r = r[(r[:, 2] > 0) & (r[:, 1] > 0)]
r = r[np.argsort(r[:, 0], kind="stable")]
n = 20000


def burstiness(k):
    """Variation of the request count from minute to minute, for windows of at most four hours."""
    t = r[k : k + n, 0]
    if t[-1] - t[0] > 4 * 3600:
        return -1
    c = np.bincount(((t - t[0]) // 60).astype(int))
    return c.std() / c.mean()


k = max(range(0, len(r) - n, 1000), key=burstiness)
b = r[k : k + n]
# The trace has whole seconds: spread the requests of one second evenly at random inside it.
rng = np.random.default_rng(1)
t = np.sort(b[:, 0] * 1000 + rng.uniform(0, 1000, n))
save("burstgpt", t, b[:, 1], b[:, 2], "BurstGPT_1.csv, 20,000 successful requests in a row, the burstiest such stretch within four hours (CC-BY 4.0), github.com/HPMLL/BurstGPT")

"""Shrink the Azure 2023 *code* trace in the format of ../allowance-bench/prep.py. Nobody tuned anything on it: it is the held-out trace.

python3 -I prep-code.py <AzureLLMInferenceTrace_code.csv> traces/azure-code.json
Source: github.com/Azure/AzurePublicDataset, CC-BY 4.0 (Splitwise, ISCA 2024).
"""
import csv, datetime, json, sys

rows = list(csv.DictReader(open(sys.argv[1])))
t = [datetime.datetime.fromisoformat(r["TIMESTAMP"][:26]).timestamp() * 1000 for r in rows]
d = {"source": "Azure LLM inference trace 2023, code (CC-BY 4.0), github.com/Azure/AzurePublicDataset",
     "t": [round(x - t[0], 1) for x in t], "in": [int(r["ContextTokens"]) for r in rows], "out": [int(r["GeneratedTokens"]) for r in rows]}
json.dump(d, open(sys.argv[2], "w"), separators=(",", ":"))
g = [b - a for a, b in zip(d["t"], d["t"][1:])]
m = sum(g) / len(g)
print(len(t), "requests in", round(d["t"][-1] / 1000), "s; gap CV", round((sum((x - m) ** 2 for x in g) / len(g)) ** 0.5 / m, 2), "; mean in", sum(d["in"]) / len(t), "mean out", sum(d["out"]) / len(t), "max out", max(d["out"]))

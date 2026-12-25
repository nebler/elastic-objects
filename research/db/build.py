#!/usr/bin/env python3
"""Build research/db/research.sqlite from the text files beside it.

    python3 research/db/build.py                         build the database
    python3 research/db/build.py --check FILE.jsonl      only check one prior-art file

The text files are the source: `studies.jsonl`, `findings.jsonl`, and one
`research/revival/<area>.jsonl` per prior-art survey. The database is built
from them and can be thrown away. README.md describes the fields.

Two optional files hold an audit of the surveys: `corrections.jsonl` (proposed
changes to single fields) and `rescore.jsonl` (a second scoring by one hand).
They are loaded into their own tables and change nothing in `prior_art`.
"""
import json
import sqlite3
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REVIVAL = HERE.parent / "revival"

STATUS = {"adopted", "absorbed", "niche", "never_adopted", "failed"}
BLOCKER = {
    "programmer_burden", "verification_cost", "language_adoption", "performance_then", "hardware_then",
    "network_then", "ecosystem", "business", "operations", "timing", "fundamental", "none",
}
KIND = {"paper", "system", "language", "product", "protocol", "standard"}
READ = {"full", "abstract", "secondary"}
CONFIDENCE = {"high", "medium", "low"}
BASIS = {"measured", "simulated", "modelled", "checked", "reported", "judgement"}

TEXT = ["id", "name", "who", "kind", "what", "status", "why", "blocker", "agent_why", "relevance_why", "try", "confidence"]

SCHEMA = """
CREATE TABLE studies (slug TEXT PRIMARY KEY, round INTEGER NOT NULL, title TEXT NOT NULL, question TEXT NOT NULL, finding TEXT NOT NULL, file TEXT NOT NULL);
CREATE TABLE findings (id INTEGER PRIMARY KEY, study TEXT NOT NULL REFERENCES studies(slug), claim TEXT NOT NULL, basis TEXT NOT NULL);
CREATE TABLE prior_art (
  key TEXT PRIMARY KEY, area TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, year INTEGER, who TEXT, kind TEXT,
  what TEXT NOT NULL, status TEXT NOT NULL, why TEXT NOT NULL, blocker TEXT NOT NULL,
  agent_unlock INTEGER NOT NULL, agent_why TEXT NOT NULL, relevance INTEGER NOT NULL, relevance_why TEXT NOT NULL,
  try TEXT, confidence TEXT NOT NULL);
CREATE TABLE sources (id INTEGER PRIMARY KEY, prior_art TEXT NOT NULL REFERENCES prior_art(key), url TEXT NOT NULL, title TEXT, year INTEGER, quote TEXT, read TEXT NOT NULL);
CREATE VIEW revival_candidates AS
  SELECT name, year, area, status, blocker, agent_unlock, relevance, agent_unlock + relevance AS score, try, key
  FROM prior_art WHERE status IN ('failed', 'never_adopted', 'niche') AND agent_unlock >= 2
  ORDER BY score DESC, relevance DESC, name;
CREATE TABLE corrections (id INTEGER PRIMARY KEY, prior_art TEXT NOT NULL, field TEXT NOT NULL, old TEXT, new TEXT, reason TEXT NOT NULL, source TEXT);
CREATE TABLE rescores (prior_art TEXT PRIMARY KEY, agent_unlock INTEGER NOT NULL, relevance INTEGER NOT NULL, reason TEXT NOT NULL);
CREATE VIEW rescored AS
  SELECT p.key, p.name, p.area, p.status, p.blocker, p.agent_unlock AS first_unlock, r.agent_unlock AS second_unlock,
         p.relevance AS first_relevance, r.relevance AS second_relevance, r.reason
  FROM rescores r JOIN prior_art p ON p.key = r.prior_art;
CREATE VIEW by_blocker AS
  SELECT blocker, COUNT(*) AS entries, ROUND(AVG(agent_unlock), 2) AS mean_agent_unlock FROM prior_art GROUP BY blocker ORDER BY entries DESC;
"""


def rows(path):
    for n, line in enumerate(path.read_text().splitlines(), 1):
        if not line.strip():
            continue
        try:
            yield n, json.loads(line)
        except json.JSONDecodeError as e:
            raise SystemExit(f"{path.name}:{n}: not JSON: {e}")


def check_entry(e, where):
    bad = []
    for f in TEXT:
        if f == "try":
            continue
        if not isinstance(e.get(f), str) or not e[f].strip():
            bad.append(f"`{f}` is missing or empty")
    for f, allowed in (("status", STATUS), ("blocker", BLOCKER), ("kind", KIND), ("confidence", CONFIDENCE)):
        if isinstance(e.get(f), str) and e[f] not in allowed:
            bad.append(f"`{f}` is {e[f]!r}; allowed: {', '.join(sorted(allowed))}")
    for f in ("agent_unlock", "relevance"):
        if e.get(f) not in (0, 1, 2, 3):
            bad.append(f"`{f}` must be 0, 1, 2 or 3")
    if e.get("year") is not None and not isinstance(e["year"], int):
        bad.append("`year` must be a number or null")
    src = e.get("sources")
    if not isinstance(src, list) or not src:
        bad.append("`sources` needs at least one entry")
    else:
        for i, s in enumerate(src):
            if not isinstance(s.get("url"), str) or not s["url"].startswith("http"):
                bad.append(f"sources[{i}].url is not a link")
            if s.get("read") not in READ:
                bad.append(f"sources[{i}].read must be one of {', '.join(sorted(READ))}")
    if "/Users/" in json.dumps(e):
        bad.append("contains a local path")
    return [f"{where}: {b}" for b in bad]


def check_file(path):
    problems, ids, count = [], set(), 0
    for n, e in rows(path):
        count += 1
        problems += check_entry(e, f"{path.name}:{n}")
        if e.get("id") in ids:
            problems.append(f"{path.name}:{n}: id {e.get('id')!r} is used twice")
        ids.add(e.get("id"))
    return count, problems


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--check":
        count, problems = check_file(Path(sys.argv[2]))
        print("\n".join(problems) if problems else f"ok: {count} entries")
        raise SystemExit(1 if problems else 0)

    out = HERE / "research.sqlite"
    out.unlink(missing_ok=True)
    db = sqlite3.connect(out)
    db.executescript(SCHEMA)
    for _, s in rows(HERE / "studies.jsonl"):
        db.execute("INSERT INTO studies VALUES (?,?,?,?,?,?)", (s["slug"], s["round"], s["title"], s["question"], s["finding"], s["file"]))
    for n, f in rows(HERE / "findings.jsonl"):
        if f["basis"] not in BASIS:
            raise SystemExit(f"findings.jsonl:{n}: basis {f['basis']!r}")
        db.execute("INSERT INTO findings (study, claim, basis) VALUES (?,?,?)", (f["study"], f["claim"], f["basis"]))
    problems = []
    for path in sorted(REVIVAL.glob("*.jsonl")):
        area = path.stem
        _, bad = check_file(path)
        problems += bad
        if bad:
            continue
        for _, e in rows(path):
            key = f"{area}/{e['id']}"
            db.execute(
                "INSERT INTO prior_art VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (key, area, e["id"], e["name"], e.get("year"), e["who"], e["kind"], e["what"], e["status"], e["why"], e["blocker"],
                 e["agent_unlock"], e["agent_why"], e["relevance"], e["relevance_why"], e.get("try"), e["confidence"]),
            )
            for s in e["sources"]:
                db.execute("INSERT INTO sources (prior_art, url, title, year, quote, read) VALUES (?,?,?,?,?,?)",
                           (key, s["url"], s.get("title"), s.get("year"), s.get("quote"), s["read"]))
    keys = {k for (k,) in db.execute("SELECT key FROM prior_art")}
    text = lambda v: v if v is None or isinstance(v, str) else json.dumps(v)
    if (HERE / "corrections.jsonl").exists():
        for n, c in rows(HERE / "corrections.jsonl"):
            if c.get("key") not in keys:
                problems.append(f"corrections.jsonl:{n}: no entry {c.get('key')!r}")
                continue
            db.execute("INSERT INTO corrections (prior_art, field, old, new, reason, source) VALUES (?,?,?,?,?,?)",
                       (c["key"], c["field"], text(c.get("old")), text(c.get("new")), c["reason"], c.get("source")))
    if (HERE / "rescore.jsonl").exists():
        for n, r in rows(HERE / "rescore.jsonl"):
            if r.get("key") not in keys or r.get("agent_unlock") not in (0, 1, 2, 3) or r.get("relevance") not in (0, 1, 2, 3):
                problems.append(f"rescore.jsonl:{n}: unknown entry or a score outside 0 to 3")
                continue
            db.execute("INSERT OR REPLACE INTO rescores VALUES (?,?,?,?)", (r["key"], r["agent_unlock"], r["relevance"], r["reason"]))
    db.commit()
    db.execute("VACUUM")
    counts = {t: db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("studies", "findings", "prior_art", "sources", "corrections", "rescores")}
    db.close()
    print(", ".join(f"{n} {t}" for t, n in counts.items()))
    if problems:
        print("\n".join(problems))
        raise SystemExit(1)


if __name__ == "__main__":
    main()

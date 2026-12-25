# The research database

`research.sqlite` holds what the studies found, in a form you can query. It is built from text files, so the text files are what you edit:

| File | Table | What is in it |
|---|---|---|
| `studies.jsonl` | `studies` | One row per study: the question, the finding in two sentences, and the report |
| `findings.jsonl` | `findings` | Single claims with a number, and how each was obtained |
| `../revival/<area>.jsonl` | `prior_art`, `sources` | Earlier distributed-systems ideas, what became of them, and whether code-writing agents change the answer |
| `corrections.jsonl` (optional) | `corrections` | An audit's proposed changes to single fields of prior-art entries: `key`, `field`, `old`, `new`, `reason`, `source` |
| `rescore.jsonl` (optional) | `rescores` | A second scoring of some entries by one hand: `key`, `agent_unlock`, `relevance`, `reason`. The view `rescored` puts both scores side by side |

The two audit files change nothing in `prior_art`. An entry is corrected by editing its survey file. The ten corrections of the round-four audit were applied to the survey files on 2026-12-25, so `old` in that table is what the entry said before.

Build it with `python3 research/db/build.py`. The script checks every entry and refuses a bad one.

```sh
sqlite3 research/db/research.sqlite "SELECT round, title, finding FROM studies ORDER BY round"
sqlite3 research/db/research.sqlite "SELECT claim FROM findings WHERE basis = 'checked'"
sqlite3 -header -column research/db/research.sqlite "SELECT name, year, status, blocker, score FROM revival_candidates LIMIT 30"
sqlite3 -header -column research/db/research.sqlite "SELECT * FROM by_blocker"
```

## `findings.basis`

`measured` (ran on real software), `simulated` (the real core on a virtual clock), `modelled` (computed from list prices or assumptions), `checked` (a model checker searched every case of a small world), `reported` (somebody else's published number), `judgement`.

## A prior-art entry

One JSON object per line. Check a file with `python3 research/db/build.py --check research/revival/<area>.jsonl`.

| Field | Meaning |
|---|---|
| `id` | A short slug, unique in the file: `isis-virtual-synchrony` |
| `name` | The name people use for it |
| `year` | First publication or release, or `null` |
| `who` | People or organisation |
| `kind` | `paper`, `system`, `language`, `product`, `protocol` or `standard` |
| `what` | The mechanism in two or three sentences, for a reader who has not heard of it |
| `status` | `adopted` (widely used as designed), `absorbed` (the idea lives on inside something else), `niche` (used, by few), `never_adopted` (worked, was not taken up), `failed` (was tried and given up, or the product or company ended) |
| `why` | Why it ended up there, with the evidence. Say who says so |
| `blocker` | The main thing that held it back: `programmer_burden` (too much to write, annotate or get right by hand), `verification_cost` (proofs or specifications cost too much), `language_adoption` (needed a new language or a rewrite), `performance_then`, `hardware_then`, `network_then` (limits of its time), `ecosystem` (no tools, libraries or hosting), `business` (pricing, licence, company), `operations` (too hard to run or debug), `timing` (too early or too late), `fundamental` (a real impossibility or a trade-off nobody wants), `none` |
| `agent_unlock` | 0 to 3: how much of the blocker goes away when agents write, check and migrate the code. 0 none, 3 most of it |
| `agent_why` | The reason for that score, concretely: what the agent would do that people did not |
| `relevance` | 0 to 3: how much it bears on elastic objects or on a neighbouring primitive worth building |
| `relevance_why` | The reason for that score |
| `try` | One concrete thing to try, or `null` |
| `confidence` | `high`, `medium` or `low` in the entry as a whole |
| `sources` | A list. Each has `url`, `title`, `year`, a short direct `quote`, and `read`: `full`, `abstract` or `secondary` (you read about it, not it) |

"""What the subjects did, from their transcripts. usage: transcripts.py <folder with agent-*.jsonl> <folder of the subjects>  -> results/runs.json
The transcripts are not in the repository. Prints every path outside a subject's folder that its tool calls name."""
import collections, glob, json, os, re, sys
folder, subjects = sys.argv[1:3]
runs = {}
for f in glob.glob(folder + '/agent-*.jsonl'):
    rows = [json.loads(l) for l in open(f)]
    first = json.dumps(rows[0])
    m = re.search(r'/subjects/([ABC]-[a-z]+-\d)', first)
    if not m: continue
    name = m.group(1); calls = []; models = collections.Counter(); seen = set(); out = 0
    for r in rows:
        msg = r.get('message') or {}
        if msg.get('role') != 'assistant': continue
        if msg.get('id') not in seen:
            seen.add(msg.get('id')); models[str(msg.get('model'))] += 1
        for c in msg.get('content') or []:
            if isinstance(c, dict) and c.get('type') == 'tool_use': calls.append((c['name'], c['input']))
    t = [r['timestamp'] for r in rows if r.get('timestamp')]
    outside = []
    for tool, i in calls:
        s = json.dumps(i)
        if tool in ('Write', 'Edit'): s = json.dumps(i.get('file_path'))
        for p in re.findall(r'(?<![\w@.])(?:/(?:Users|private|tmp|etc|var|opt)[^\s"\'\\;|)]*|\.\./[^\s"\'\\;|)]*|~/[^\s"\'\\;|)]*)', s):
            if '/subjects/' + name not in p: outside.append(f'{tool}: {p}')
        if 'node_modules' in s and tool == 'Bash': outside.append(f'{tool}: node_modules: {s[:200]}')
    h = sorted(glob.glob(f'{subjects}/{name}/history/*.txt'))
    kinds = collections.Counter(re.sub(r'^\d+-|\.txt$', '', os.path.basename(x)) for x in h)
    failed = collections.Counter(re.sub(r'^\d+-|\.txt$', '', os.path.basename(x)) for x in h if not open(x).read().startswith('exit 0'))
    used = any('explore' in open(x).read() for x in glob.glob(f'{subjects}/{name}/*.ts'))
    runs[name] = dict(models=dict(models), turns=len(seen), tool_calls=len(calls), tools=dict(collections.Counter(c[0] for c in calls)), start=t[0], end=t[-1], outside=sorted(set(outside)), ran=dict(kinds), failed=dict(failed), explore=used, lines=sum(1 for _ in open(f'{subjects}/{name}/object.ts')))
for n in sorted(runs):
    r = runs[n]; print(n, r['models'], r['turns'], r['tool_calls'], r['ran'], 'failed', r['failed'], r['lines'], 'explore' if r['explore'] else '', r['outside'] or '')
here = os.path.dirname(os.path.abspath(__file__))
for r in runs.values(): r['outside'] = len(r['outside'])
json.dump(runs, open(here + '/../results/runs.json', 'w'), indent=1, sort_keys=True)

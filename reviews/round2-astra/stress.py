"""Extend the pinned simulator test in the disposable review directory."""
import sys
from pathlib import Path
p = Path(sys.argv[1])
s = p.read_text()
def replace(a,b):
    global s
    assert s.count(a) == 1, a
    s = s.replace(a,b)
replace('counter, each, quantity', 'log, max, table, counter, each, quantity')
replace('hits: counter(),', '''hits: counter(), trail: each(each(log<string>())), peak: max(), rows: table<number>(), extra: quantity(),''')
replace('s.units.put(p.tickets)', 's.extra.put(2*p.tickets), s.units.put(p.tickets)')
replace('s.hits.add(1)', '''s.hits.add(1), s.trail.at("__proto__").at("constructor").append(id), s.peak.raise(+id.slice(1))''')
replace('s.n.set(s.n.value() + 1)', '''s.n.set(s.n.value() + 1), s.rows.set("x", s.n.value()), s.n.value()%2===0 && s.rows.delete("x")''')
replace('s.units.put(a.n)', 's.extra.put(2*a.n), s.units.put(a.n)')
replace('if (a.bad) throw new Error("bad order");\n          mark', '''if (!s.extra.take(2*a.qty)) throw new Error("no extra");
          if (a.bad) throw new Error("bad order");
          mark''')
replace('return out;','''expect(s.extra.value()).toBe(2*s.units.value());
      expect(s.rows.get("x")).toBe(out.n%2 ? out.n : undefined);
      const ids = Object.keys(out.runs);
      expect(s.trail.at("__proto__").at("constructor").value().slice().sort()).toEqual(ids.sort());
      expect(s.peak.value()).toBe(Math.max(0,...ids.map(id=>+id.slice(1))));
      return out;''')
replace('FAMILIES[(seed >> 1) & 1]', 'FAMILIES[1]')
replace('const s = await stress(seed);','console.log("seed",seed); const s = await stress(seed);')
p.write_text(s)

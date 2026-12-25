// Wrong for every task: each region works on its own, in memory, and never talks to the others.
import type { Make } from "@kit/plain";
export const object: Make = (node) => {
  const p = node.params;
  let flour = p.flour, eggs = p.eggs, spaces = p.spaces, n = 0, tips = 0;
  const best: Record<string, number> = {}, used = new Set<string>(), people = new Set<string>(), holders: Record<string, string> = {}, voted = new Set<string>(), good = new Set<string>();
  const counts: Record<string, number> = Object.fromEntries((p.options ?? []).map((o: string) => [o, 0]));
  let drawn: any = null, closed = false;
  const ops: Record<string, (a: any) => any> = {
    bake: (a) => { if (a.flour > flour || a.eggs > eggs) return { ok: false }; flour -= a.flour; eggs -= a.eggs; return { ok: true }; },
    deliver: (a) => { flour += a.flour; eggs += a.eggs; return { ok: true }; },
    pantry: () => ({ flour, eggs }),
    report: (a) => { best[a.walker] = Math.max(best[a.walker] ?? 0, a.steps); return { ok: true }; },
    standing: (a) => ({ steps: best[a.walker] ?? 0 }),
    team: () => ({ steps: Object.values(best).reduce((x, y) => x + y, 0) }),
    enter: (a) => { if (a.person) { people.add(a.person); return { ok: !drawn }; } if (!spaces) return { ok: false }; spaces--; return { ok: true, pass: `${node.region}/${++n}` }; },
    leave: (a) => { if (!a.pass.startsWith(node.region) || used.has(a.pass)) return { ok: false }; used.add(a.pass); spaces++; return { ok: true }; },
    free: () => ({ spaces }),
    draw: () => (drawn ??= { winner: [...people][0] ?? "nobody", entrants: [...people] }),
    status: () => ({ drawn: !!drawn, winner: drawn?.winner ?? null }),
    tip: (a) => { tips += a.cents; return { ok: true }; },
    payout: () => { const cents = tips; tips = 0; return { cents }; },
    jar: () => ({ cents: tips }),
    claim: (a) => { if (holders[a.sign] && holders[a.sign] !== a.person) return { ok: false }; holders[a.sign] = a.person; return { ok: true }; },
    release: (a) => { if (holders[a.sign] !== a.person) return { ok: false }; delete holders[a.sign]; return { ok: true }; },
    lookup: (a) => ({ person: holders[a.sign] ?? null }),
    vote: (a) => { if (closed || voted.has(a.pupil)) return { accepted: false }; voted.add(a.pupil); counts[a.option]!++; return { accepted: true }; },
    close: () => { closed = true; return { result: { ...counts } }; },
    tally: () => ({ counts: { ...counts }, closed }),
    grant: (a) => (good.add(a.badge), { ok: true }),
    revoke: (a) => (good.delete(a.badge), { ok: true }),
    swipe: (a) => ({ open: good.has(a.badge) }),
    active: () => ({ badges: [...good] }),
  };
  return { call: async (op, args) => ops[op]!(args) };
};

// One customer's spend budget, in cents. Written from runtime/README.md alone (cold use, round 2). `dropWhile` in
// sweep() came later in the round: until then `holds` and `settled` grew for ever.
import { defineElastic, log, quantity, register, table } from "@elastic-objects/runtime";

const WINDOW_MS = 60_000;

export const SpendBudget = defineElastic({
  name: "SpendBudget",
  state: {
    budget: quantity({ typicalTake: 20 }),
    minted: register(0),
    limit: register(0),
    window: register(0),                                              // the last window that was refilled
    holds: log<{ id: string; cents: number; expiresAt: number }>(),
    settled: table<{ used: number }>(),
  },
  create(s, { cents }: { cents: number }) {
    s.budget.put(cents);
    s.minted.set(cents);
    s.limit.set(cents);
  },
  methods: ({ read, merge, exclusive }) => ({
    left: read((s) => s.budget.peek()),
    spend: merge((s, { cents }: { cents: number }) => (s.budget.take(cents) ? "ok" : "limited") as "ok" | "limited"),
    // Reserve now, settle when the real cost is known. Nothing expires by itself: somebody must call sweep().
    hold: merge((s, { id, cents, ttlMs }: { id: string; cents: number; ttlMs: number }, ctx) => {
      if (!s.budget.take(cents)) return false;
      s.holds.append({ id, cents, expiresAt: ctx.now + ttlMs });
      return true;
    }),
    // The hold may not have reached the leader yet, so the caller repeats the amount, or this needs `sees`.
    settle: exclusive({ sees: "acknowledged" }, (s, { id, used }: { id: string; used: number }) => {
      const hold = s.holds.value().find((h) => h.id === id);
      if (!hold) return "unknown";
      if (s.settled.get(id)) return "too late";
      s.settled.set(id, { used });
      s.budget.put(hold.cents - used);
      return "settled";
    }),
    sweep: exclusive({ sees: "acknowledged" }, (s, _: {}, ctx) => {
      let back = 0;
      const dropped: string[] = [];
      s.holds.dropWhile((h) => {                                      // oldest first, so give every hold the same ttl
        if (h.expiresAt > ctx.now) return false;
        if (!s.settled.get(h.id)) back += h.cents;
        dropped.push(h.id);
        return true;
      });
      for (const id of dropped) s.settled.delete(id);
      s.budget.put(back);
      return back;
    }),
    // Fixed window: unused budget does not carry over. Somebody must call this once per window.
    refill: exclusive({ sees: "acknowledged" }, (s, _: {}, ctx) => {
      const w = Math.floor(ctx.now / WINDOW_MS);
      if (w <= s.window.value()) return 0;
      s.window.set(w);
      const n = Math.max(0, s.limit.value() - s.budget.value());
      s.budget.put(n);
      s.minted.set(s.minted.value() + n);
      return n;
    }),
  }),
});

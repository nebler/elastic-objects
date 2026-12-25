/**
 * Three small definitions that cannot be imported: two sit in scripts that run
 * a benchmark when they are loaded, one needs a generated build directory.
 * Copied word for word on 25 December 2026.
 */
import { counter, defineElastic, log, quantity, register } from "@rt/index.js";

/** experiments/atlas/src/repro-scarcity.ts */
export const Stock = defineElastic({
  name: "Stock",
  state: { units: quantity({ typicalTake: 1 }), puts: register(0) },
  create(s, n: number) {
    s.units.put(n);
  },
  methods: ({ merge, exclusive }) => ({
    take: merge((s, n: number) => s.units.take(n) !== null),
    put: exclusive((s, n: number) => {
      s.puts.set(s.puts.value() + 1);
      s.units.put(n);
    }),
  }),
});

/** experiments/adaptive/src/today.ts */
export const Probe = defineElastic({
  name: "Probe",
  state: { n: counter(), v: register(0) },
  create() {},
  methods: ({ read, merge, exclusive }) => ({ look: read((s) => s.v.peek()), add: merge((s) => s.n.add(1)), put: exclusive((s, { v }: { v: number }) => s.v.set(v)) }),
});

/** experiments/failover/src/world.ts */
export const FailoverBudget = defineElastic({
  name: "Budget",
  state: { units: quantity(), n: register(0), spends: log<{ unit: number; id: string }>(), bumps: log<{ n: number; id: string }>(), hits: counter() },
  create: (s, { units }: { units: number }) => s.units.put(units),
  methods: ({ read, merge, exclusive }) => ({
    spend: merge((s, { id }: { id: string }) => {
      const t = s.units.take(1);
      if (!t) return { none: true } as const;
      s.spends.append({ unit: t.first, id });
      return { unit: t.first } as const;
    }),
    hit: merge((s, _: { id: string }) => s.hits.add(1)),
    bump: exclusive((s, { id }: { id: string }) => {
      const n = s.n.value() + 1;
      s.n.set(n);
      s.bumps.append({ n, id });
      return n;
    }),
    refuse: exclusive((s, _: { id: string }): number => {
      throw new Error(`n=${s.n.value()}`);
    }),
    look: read((s) => s.n.peek()),
  }),
});

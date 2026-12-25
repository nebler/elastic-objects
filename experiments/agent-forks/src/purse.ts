/**
 * What the patch in each-quantity.patch makes possible: a pass whose money is a
 * quantity of its own, so that copies of the object can hold a share of it.
 * `draw` is then a merge. It takes its arguments' runtime from outside,
 * because it only works on the patched copy in build/.
 */
export function definePurse({ defineElastic, each, quantity }: any) {
  return defineElastic({
    name: "Purse",
    state: { budget: quantity({ typicalTake: 12 }), purse: each(quantity({ typicalTake: 12 })) },
    create(s: any, { cents }: { cents: number }) {
      s.budget.put(cents);
    },
    methods: ({ merge, exclusive }: any) => ({
      open: exclusive((s: any, { pass, cents }: any) => {
        if (!s.budget.take(cents)) return false;
        s.purse.at(pass).put(cents);
        return true;
      }),
      /** Moves cents from one pass to another, or nothing. */
      split: exclusive((s: any, { from, to, cents }: any) => {
        if (!s.purse.at(from).take(cents)) return false;
        s.purse.at(to).put(cents);
        return true;
      }),
      /** One model call. `back`: what the last one did not use. */
      draw: merge((s: any, { pass, cents, back }: any) => {
        s.purse.at(pass).put(back);
        return s.purse.at(pass).take(cents) !== null;
      }),
    }),
  });
}

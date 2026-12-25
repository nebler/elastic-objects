import { counter, defineElastic, each, log, max, quantity, register, set, table } from "@elastic-objects/runtime";

/** One field of every kind. The figures in the Fields chapter run this object. */
export const Playground = defineElastic({
  name: "Playground",
  state: {
    likes: counter(),
    peak: max(),
    tags: set<string>(),
    notes: log<string>(),
    title: register("untitled"),
    tasks: table<{ done: boolean }>(),
    votes: each(counter()),
    stock: quantity(),
  },
  create(s, { stock }: { stock: number }) {
    s.stock.put(stock);
  },
  methods: ({ merge, exclusive }) => ({
    like: merge((s, { by }: { by: number }) => s.likes.add(by)),
    watch: merge((s, { viewers }: { viewers: number }) => s.peak.raise(viewers)),
    tag: merge((s, { tag }: { tag: string }) => s.tags.add(tag)),
    note: merge((s, { text }: { text: string }) => s.notes.append(text)),
    vote: merge((s, { option }: { option: string }) => s.votes.at(option).add(1)),
    take: merge((s, { n }: { n: number }) => s.stock.take(n)?.first ?? null),
    refund: merge((s, { n }: { n: number }) => s.stock.put(n)),
    rename: exclusive((s, { title }: { title: string }) => s.title.set(title)),
    toggle: exclusive((s, { id }: { id: string }) => s.tasks.set(id, { done: !s.tasks.get(id)?.done })),
    remove: exclusive((s, { id }: { id: string }) => s.tasks.delete(id)),
  }),
});

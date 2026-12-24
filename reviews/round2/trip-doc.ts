// A shared trip page: title, checklist, comments, votes, presence. Written from runtime/README.md alone (cold use, round 2).
import { counter, defineElastic, each, log, max, register, set, table } from "@elastic-objects/runtime";

export const TripDoc = defineElastic({
  name: "TripDoc",
  state: {
    title: register("Untitled"),
    todos: table<{ text: string; by: string; done: boolean }>(),
    comments: log<{ by: string; text: string; at: number }>(),
    votes: each(counter()),
    voters: each(set<string>()),
    seen: each(max()),
    locked: register(false),
  },
  create(s, { title }: { title: string }) {
    s.title.set(title);
  },
  methods: ({ read, merge, exclusive }) => ({
    page: read((s, _: { me: string }, ctx) => ({
      title: s.title.peek(),
      todos: [...s.todos.peekEntries()],
      comments: s.comments.peek().toSorted((a, b) => a.at - b.at),
      here: [...s.seen.peekEntries()].filter(([, at]) => ctx.now - at.peek() < 10_000).map(([who]) => who),
      top: [...s.votes.peekEntries()].map(([k, n]) => [k, n.peek()] as const).toSorted((a, b) => b[1] - a[1]),
    })),
    heartbeat: merge((s, { me }: { me: string }, ctx) => s.seen.at(me).raise(ctx.now)),
    comment: merge((s, c: { by: string; text: string }, ctx) => s.comments.append({ ...c, at: ctx.now })),
    vote: merge((s, { me, place }: { me: string; place: string }) => s.voters.at(place).add(me)),   // idempotent per voter
    addTodo: exclusive({ key: "id" }, (s, { id, text, by }: { id: string; text: string; by: string }) => {
      if (s.locked.value() || s.todos.get(id)) return false;
      s.todos.set(id, { text, by, done: false });
      return true;
    }),
    tick: exclusive({ key: "id" }, (s, { id }: { id: string }) => {
      const row = s.todos.get(id);
      if (!row) return "no such todo";
      s.todos.set(id, { ...row, done: true });
      return "ok";
    }),
    removeTodo: exclusive({ key: "id" }, (s, { id }: { id: string }) => s.todos.delete(id)),
    rename: exclusive((s, { title, expect }: { title: string; expect: string }) => {
      if (s.title.value() !== expect) return { ok: false, title: s.title.value() };
      s.title.set(title);
      return { ok: true, title };
    }),
    lock: exclusive({ sees: "acknowledged" }, (s) => {
      s.locked.set(true);
      return { comments: s.comments.value().length };
    }),
  }),
});

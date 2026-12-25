import { central } from "./lib.js";

export const object = central<{ counts: Record<string, number>; voted: Record<string, true>; closed: boolean }>((p) => ({ counts: Object.fromEntries(p.options.map((o: string) => [o, 0])), voted: {}, closed: false }), {
  vote(s, a) {
    if (s.closed || s.voted[a.pupil]) return { accepted: false };
    s.voted[a.pupil] = true;
    s.counts[a.option]!++;
    return { accepted: true };
  },
  close(s) {
    s.closed = true;
    return { result: { ...s.counts } };
  },
}, { tally: (s) => ({ counts: s.counts, closed: s.closed }) });

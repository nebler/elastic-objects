import { central } from "./lib.js";

export const object = central<Record<string, string>>(() => ({}), {
  claim(s, a) {
    if (s[a.sign] !== undefined && s[a.sign] !== a.person) return { ok: false };
    s[a.sign] = a.person;
    return { ok: true };
  },
  release(s, a) {
    if (s[a.sign] !== a.person) return { ok: false };
    delete s[a.sign];
    return { ok: true };
  },
}, { lookup: (s, a) => ({ person: s[a.sign] ?? null }) });

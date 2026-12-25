import { central } from "./lib.js";

export const object = central<Record<string, true>>(() => ({}), {
  grant: (s, a) => ((s[a.badge] = true), { ok: true }),
  revoke: (s, a) => (delete s[a.badge], { ok: true }),
}, { active: (s) => ({ badges: Object.keys(s) }) }, { swipe: (s, a) => ({ open: s[a.badge] === true }) });

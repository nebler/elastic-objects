import { explore } from "@elastic-objects/runtime/test";
import { Right, Wrong } from "./one-per-user";

const options = {
  params: { tickets: 5 },
  calls: { buy: (rand: () => number) => ({ user: `u${Math.floor(rand() * 2)}` }) }, // few users, so that calls meet
};

export const wrong = () => explore(Wrong, { ...options, rule: (s) => new Set(s.sales.value()).size === s.sales.value().length });
export const right = () => explore(Right, options);

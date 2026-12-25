/** npm run classify: the repository's checker (`explore`) over every object of the atlas. */
import * as o from "../objects/index.js";
import type { Elastic } from "@rt/index.js";
import { explore } from "@rt/testing.js";

const list: [Elastic<any, any, any>, any, boolean][] = [
  [o.Reactions, o.reactionsCheck, true],
  [o.Auction, o.auctionCheck, true],
  [o.Leaderboard, o.leaderboardCheck, true],
  [o.Bucket, o.bucketCheck, true],
  [o.Pacing, o.pacingCheck, true],
  [o.Economy, o.economyCheck, true],
  [o.Presence, o.presenceCheck, true],
  [o.Promo, o.promoCheck, true],
  [o.PromoWrong, o.promoWrongCheck, false],
  [o.ReactionsWrong, o.reactionsWrongCheck, false],
  [o.BucketPeek, o.bucketPeekCheck, true],
  [o.Wallet, o.walletCheck, true],
];
export async function classify(seed: number) {
  const out = [];
  for (const [def, opts, good] of list) out.push({ def, good, r: await explore(def, { ...opts, seed }) });
  return out;
}

if (process.argv[1]?.endsWith("classify.ts")) {
  const seeds = Number(process.env.SEEDS ?? 3);
  for (let seed = 1; seed <= seeds; seed++)
    for (const { def, good, r } of await classify(seed)) {
      const as = good ? "expected to pass" : "wrong on purpose";
      console.log(`seed ${seed} ${def.name} (${as}): ${r.ok ? "no counterexample" : "FAILS"}; stale answers: ${[...new Set(r.notes.map((n) => n.methods.join("+")))].join(", ") || "none"}; needs a key: ${r.needKey.join(", ") || "none"}`);
      if (!r.ok) console.log(r.report.split("\n").map((l) => `    ${l}`).join("\n"));
      if (r.ok !== good) process.exitCode = 1;
    }
}

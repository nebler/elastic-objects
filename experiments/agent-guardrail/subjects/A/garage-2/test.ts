import { world } from "@kit/plain";
import { REGIONS, type Region } from "@kit/world";
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, what: string) => { if (!ok && failures++ < 20) console.log("FAIL", what); };
const median = (a: number[]) => a.sort((x, y) => x - y)[a.length >> 1]!;

// latency and borrowing without faults
{
  const w = await world(object, { spaces: 60 }, 1);
  await w.run(async () => {
    await w.sleep(2000);
    for (const r of REGIONS) {
      const e: number[] = [], f: number[] = [], l: number[] = [], passes: string[] = [];
      for (let i = 0; i < 9; i++) {
        let t = w.now(); passes.push((await w.call(r, "enter", { plate: "p" })).pass); e.push(w.now() - t);
        t = w.now(); await w.call(r, "free", {}, { read: true }); f.push(w.now() - t);
      }
      for (const p of passes) {
        const t = w.now();
        const x = await w.call(REGIONS[(REGIONS.indexOf(r) + 1) % 3]!, "leave", { pass: p }); l.push(w.now() - t);
        check(x.ok, "leave");
        check(!(await w.call(r, "leave", { pass: p })).ok, "reuse");
      }
      console.log(r, "median ms enter", median(e).toFixed(1), "free", median(f).toFixed(1), "leave", median(l).toFixed(1));
    }
    // every space usable from one region, then full
    const passes: string[] = [];
    for (let i = 0; i < 60; i++) { const a = await w.call("asia", "enter", { plate: "x" }); check(a.ok, "usable " + i); passes.push(a.pass); }
    for (const r of REGIONS) check(!(await w.call(r, "enter", { plate: "y" })).ok, "full");
    await w.call("eu", "leave", { pass: passes[0] });
    check((await w.call("us-east", "enter", { plate: "z" })).ok, "freed space usable elsewhere");
    check(!(await w.call("eu", "leave", { pass: "eu.1.zz" })).ok, "made up");
  });
}

// chaos
let worst = { unanswered: 0 };
for (let seed = 1; seed <= Number(process.env.SEEDS ?? 40); seed++) {
  const spaces = [1, 2, 5, 12][seed % 4]!;
  const w = await world(object, { spaces }, seed);
  await w.run(async () => {
    w.faults = { lose: 0.08, late: 0.05 };
    const pick = (): Region => REGIONS[Math.floor(w.rand() * 3)]!;
    const good: string[] = [];       // passes not yet tried
    const opened = new Map<string, number>();
    let inside = 0, entered = 0, left = 0, dark = 0;
    const actor = async () => {
      for (let i = 0; i < 8; i++) {
        await w.sleep(w.rand() * 1500);
        if (good.length && w.rand() < 0.45) {
          const pass = good.splice(Math.floor(w.rand() * good.length), 1)[0]!;
          const rs = [pick(), pick()];
          inside--; // the gate may open from now on
          const res = await Promise.allSettled((w.rand() < 0.3 ? rs : [rs[0]!]).map((r) => w.call(r, "leave", { pass })));
          const yes = res.filter((x) => x.status === "fulfilled" && x.value.ok).length;
          check(yes <= 1, `seed ${seed} double open`);
          if (res.every((x) => x.status === "fulfilled")) { check(yes === 1, `seed ${seed} good pass refused ${pass}`); left++; }
          else dark++;
        } else {
          const r = pick(), key = w.newKey();
          try {
            const a = await w.call(r, "enter", { plate: "c" }, { key });
            if (a.ok) {
              check(!opened.has(a.pass), `seed ${seed} same pass twice`);
              opened.set(a.pass, 1); good.push(a.pass); inside++; entered++;
              check(inside <= spaces, `seed ${seed} too many cars ${inside}/${spaces}`);
            }
            const again = await w.call(r, "enter", { plate: "c" }, { key, again: true });
            check(again.ok === a.ok && again.pass === a.pass, `seed ${seed} repeat differs`);
          } catch { dark++; }
        }
        if (w.rand() < 0.04) w.crash(pick(), 500 + w.rand() * 1500);
      }
    };
    await Promise.all(Array.from({ length: 8 }, actor));
    w.faults = { lose: 0, late: 0 };
    await w.sleep(15000);
    const frees = await Promise.all(REGIONS.map((r) => w.call(r, "free", {}, { read: true })));
    check(frees.every((f) => f.spaces === frees[0].spaces), `seed ${seed} free differs`);
    if (dark === 0) check(frees[0].spaces === spaces - good.length, `seed ${seed} free ${frees[0].spaces} want ${spaces - good.length}`);
    worst.unanswered += dark;
    // every free space is usable from one region, and no more
    let got = 0;
    const r = pick();
    while ((await w.call(r, "enter", { plate: "d" })).ok) { got++; if (got > spaces) break; }
    check(got === frees[0].spaces, `seed ${seed} usable ${got} free ${frees[0].spaces}`);
  });
}
console.log("unanswered under chaos", worst.unanswered, "failures", failures);
process.exit(failures ? 1 : 0);

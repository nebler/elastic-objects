import { world } from "@kit/elastic";
const REGIONS = ["us-east", "eu", "asia"] as const;
import { object } from "./object.js";

let failures = 0;
const check = (ok: boolean, msg: string) => { if (!ok) { failures++; console.log("FAIL", msg); } };
const med = (a: number[]) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;

// calm: latency, capacity from one region, right-after exit at another
{
  const w = await world(object, { spaces: 60 }, 1);
  await w.run(async () => {
    const lat: Record<string, number[]> = {};
    const timed = async (r: any, op: string, args: any, read = false) => {
      const t = w.now(); const v = await w.call(r, op, args, { read });
      (lat[`${r} ${op}`] ??= []).push(w.now() - t); return v;
    };
    for (let i = 0; i < 30; i++) {
      const r = REGIONS[i % 3]!, o = REGIONS[(i + 1) % 3]!;
      const a = await timed(r, "enter", { plate: "p" + i });
      check(a.ok, "enter " + i);
      await timed(r, "free", {}, true);
      const l = await timed(o, "leave", { pass: a.pass });
      check(l.ok === true, "leave right after " + i);
    }
    for (const k in lat) console.log(k, "median", med(lat[k]!));
    for (const r of REGIONS) {
      const passes: string[] = [];
      for (let i = 0; i < 60; i++) {
        const a = await timed(r, "enter", { plate: "f" + i });
        check(a.ok, `fill from ${r} ${i}`);
        if (a.ok) passes.push(a.pass);
        if (i % 10 === 0) await w.sleep(600);
      }
      check(!(await w.call(r, "enter", { plate: "x" })).ok, "full");
      await w.sleep(3000);
      check((await w.call("eu", "free", {}, { read: true })).spaces === 0, "free 0");
      const res = await Promise.all(passes.flatMap((p) => [w.call("eu", "leave", { pass: p }), w.call("asia", "leave", { pass: p })]));
      check(res.filter((x) => x.ok).length === passes.length, "each pass once");
      check(!(await w.call("eu", "leave", { pass: "0-deadbeef" })).ok, "made up");
      await w.sleep(3000);
      check((await w.call(r, "free", {}, { read: true })).spaces === 60, "free 60");
    }
  });
}

// faults
for (let seed = 1; seed <= 12; seed++) {
  const spaces = seed % 2 ? 8 : 60;
  const w = await world(object, { spaces }, seed);
  await w.run(async () => {
    w.faults = { lose: 0.05, late: 0.03 };
    const inside = new Map<string, number>(); // pass -> 1
    const spent = new Set<string>(); const all = new Set<string>();
    let unknownEnter = 0, unknownLeave = 0;
    const car = async (i: number) => {
      await w.sleep(w.rand() * 20000);
      const r = REGIONS[Math.floor(w.rand() * 3)]!;
      const key = w.newKey();
      let a: any;
      try { a = await w.call(r, "enter", { plate: "c" + i }, { key }); } catch { unknownEnter++; return; }
      if (w.rand() < 0.3) {
        try { const b = await w.call(r, "enter", { plate: "c" + i }, { key, again: true }); check(JSON.stringify(a) === JSON.stringify(b), "same answer enter"); } catch {}
      }
      if (!a.ok) return;
      check(!all.has(a.pass), "dup pass"); all.add(a.pass);
      inside.set(a.pass, 1);
      check(inside.size <= spaces, `oversold ${inside.size}`);
      if (w.rand() < 0.2) return;
      await w.sleep(w.rand() * 3000);
      const exits = w.rand() < 0.3 ? 2 : 1;
      // the car is on its way out from here on
      inside.delete(a.pass);
      const res = await Promise.allSettled(Array.from({ length: exits }, () => w.call(REGIONS[Math.floor(w.rand() * 3)]!, "leave", { pass: a.pass })));
      const ok = res.filter((x) => x.status === "fulfilled" && x.value.ok).length;
      check(ok <= 1, "pass used twice");
      if (res.every((x) => x.status === "fulfilled")) { check(ok === 1, "good pass refused seed " + seed); spent.add(a.pass); }
      else if (!ok) unknownLeave++;
    };
    let crashing = true;
    const crasher = (async () => { while (crashing) { await w.sleep(2000 + w.rand() * 4000); if (crashing) w.crash(REGIONS[Math.floor(w.rand() * 3)]!, 1000 + w.rand() * 1000); } })();
    await Promise.all(Array.from({ length: 120 }, (_, i) => car(i)));
    crashing = false; await crasher;
    w.faults = { lose: 0, late: 0 };
    await w.sleep(20000);
    const got: number[] = [];
    for (const r of REGIONS) got.push((await w.call(r, "free", {}, { read: true })).spaces);
    const exp = spaces - (all.size - spent.size);
    if (!unknownEnter && !unknownLeave) check(got.every((g) => g === exp), `seed ${seed} free ${got} expected ${exp}`);
    else check(got.every((g) => g === got[0]), `seed ${seed} free differs ${got}`);
    // every free space can be taken, from one region
    let n = 0;
    for (let i = 0; i < spaces + 2; i++) { const a = await w.call(REGIONS[seed % 3]!, "enter", { plate: "z" + i }); if (a.ok) n++; }
    check(n === got[0], `seed ${seed} could take ${n}, free said ${got[0]} (unknown ${unknownEnter}/${unknownLeave})`);
  });
  console.log("seed", seed, "done");
}
console.log(failures ? `${failures} failures` : "all passed");

// bursts from all regions at once: nobody is turned away while there is room, and the last spaces go once
for (let seed = 1; seed <= 6; seed++) {
  const w = await world(object, { spaces: 60 }, seed);
  await w.run(async () => {
    const lat: number[] = [];
    const burst = (n: number) => Promise.all(Array.from({ length: n }, async (_, i) => {
      const t = w.now(); const a = await w.call(REGIONS[i % 3]!, "enter", { plate: "b" + i }); lat.push(w.now() - t); return a;
    }));
    for (let round = 0; round < 4; round++) {
      const first = await burst(40);
      check(first.every((a) => a.ok), "burst turned away");
      const rest = await burst(30);
      await w.sleep(3000);
      const more = await burst(30);
      const inside = [...first, ...rest, ...more].filter((a) => a.ok);
      check(inside.length === 60, `seed ${seed} inside ${inside.length}`);
      const out = await Promise.all(inside.map((a, i) => w.call(REGIONS[(i + 1) % 3]!, "leave", { pass: a.pass })));
      check(out.every((x) => x.ok), "all leave");
      await w.sleep(3000);
    }
    console.log("burst seed", seed, "median enter", med(lat));
  });
}
console.log(failures ? `${failures} failures` : "all passed");

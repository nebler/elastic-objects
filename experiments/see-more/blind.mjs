/** Edits that make the runtime worse in ways that no check looks at. Part 3 of the report: do they survive? */
const m = (id, file, what, from, to) => ({ id, what, edits: [[file, from, to]] });
export const blind = [
  m("blind-cost", "copy.ts", "an idle copy gossips at full speed, not once per heartbeat: about ten times the messages", "if (busy || now - this.syncedAt", "if (true || now - this.syncedAt"),
  m("blind-local", "copy.ts", "a copy forwards every merge to the leader: correct, and copies are useless", `    if (cls === "merge" && this.pendingCount >= config.maxPendingDeltas) return failure("overloaded", "no");`, `    if (cls === "merge") return this.forward(req);`),
  m("blind-refuse", "copy.ts", "a copy refuses every fourth merge as overloaded, for no reason", `    if (cls === "merge" && this.pendingCount >= config.maxPendingDeltas) return failure("overloaded", "no");`, `    if (cls === "merge" && (this.servedSinceGossip + this.logged) % 4 === 3 && this.deps.rand() < 0.9) return failure("overloaded", "no");`),
  m("blind-stale", "replica.ts", "every read says that it may be an hour older than it is", "stalenessMs: Math.min(STALE_UNKNOWN, stale)", "stalenessMs: Math.min(STALE_UNKNOWN, stale + 3_600_000)"),
  m("blind-growth", "keys.ts", "keys are never forgotten: the table grows for as long as the object lives", "const old = now - r.at > this.opts.ttlMs;", "const old = false;"),
  m("blind-code", "errors.ts", "every failure has the code `unreachable`, whatever went wrong", `  return { ok: false, reason, code, ran,`, `  if (code !== "retired" && code !== "bad_argument" && code !== "not_found") code = "unreachable";\n  return { ok: false, reason, code, ran,`),
  m("blind-slow", "copy.ts", "a merge waits 40 ms before it runs", `    if (!(await this.cpu.run(config.cpuMs[cls], () => true))) return failure("overloaded", "no");\n    this.load.add(req.origin);\n    this.servedSinceGossip++;`, `    if (!(await this.cpu.run(config.cpuMs[cls], () => true))) return failure("overloaded", "no");\n    if (cls === "merge") await this.deps.clock.sleep(40);\n    this.load.add(req.origin);\n    this.servedSinceGossip++;`),
  m("blind-policy", "leader.ts", "the leader never starts a copy by itself, however hot the object is", "  private spawnSoon(region: string, now: number) {\n", "  private spawnSoon(region: string, now: number) {\n    if (now >= 0) return;\n"),
];

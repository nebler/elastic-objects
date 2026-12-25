/** Print the events of one run around the point where the checker stops: tsx src/show.ts SEED MS [LINES] [--host] */
import { checkedRun } from "./runs.js";
const [seed, ms = 40000, lines = 60] = process.argv.slice(2).filter((x) => !x.startsWith("--")).map(Number);
const log: string[] = [];
const { c, problems } = await checkedRun({ seed, ms, log, host: process.argv.includes("--host") });
console.log(log.filter((l) => !(process.env.HIDE ? new RegExp(process.env.HIDE) : / (lease|landed|v.saves|reply|told|renewed|renew) |LeaseCounts|StopsC/).test(l)).slice(-lines).join("\n"));
console.log(JSON.stringify(c.findings.slice(-4), null, 1), problems.slice(0, 3));

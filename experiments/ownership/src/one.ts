import { type Scenario, scenario } from "./scenario.js";
/** `tsx src/one.ts '{"system":"O","load":{"perSec":400}}'` */
const t = Date.now();
const r = await scenario(JSON.parse(process.argv[2]!) as Scenario);
console.log(JSON.stringify(r), `${Date.now() - t} ms`);

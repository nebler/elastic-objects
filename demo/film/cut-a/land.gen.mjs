// Writes land.json: the site's own coarse continents as [lon, lat] dots. node land.gen.mjs
import { writeFileSync } from "node:fs";
import { landPoints } from "../../../site/src/lib/world.ts";
writeFileSync(new URL("land.json", import.meta.url), JSON.stringify(landPoints(2.6)));

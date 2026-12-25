// The site's pages in reading order, so that the check scripts cannot miss a new chapter.
import fs from "node:fs";
const docs = fs.readdirSync("src/content/docs").filter((f) => f.endsWith(".mdx")).sort();
export const pages = ["", ...docs.map((f) => `docs/${f.replace(/^\d+-/, "").replace(/\.mdx$/, "")}/`)];

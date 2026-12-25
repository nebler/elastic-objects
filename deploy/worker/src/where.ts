/**
 * The data centre that runs this code. Cloudflare has no documented API for
 * it. The trace endpoint reports the data centre of whoever asks, and
 * where.durableobjects.live works the same way. Null means "could not tell".
 */
import type { Env } from "./env.js";

export interface Where {
  colo: string | null;
}

export async function whereAmI(env: Pick<Env, "LOCAL">): Promise<Where> {
  if (env.LOCAL === "1") return { colo: "local" };
  try {
    const r = await fetch("https://www.cloudflare.com/cdn-cgi/trace", { signal: AbortSignal.timeout(5000) });
    return { colo: /^colo=([A-Z]{3})$/m.exec(await r.text())?.[1] ?? null };
  } catch {
    return { colo: null };
  }
}

/** `deploy/worker/src/objects.ts` also hosts its objects. This stands in for the two Cloudflare imports, so that the definitions load in Node. */
import { registerHooks } from "node:module";

registerHooks({
  resolve(name, ctx, next) {
    if (name === "cloudflare:workers" || name === "@elastic-objects/runtime/cloudflare") return { url: "stub:cloudflare", shortCircuit: true };
    return next(name, ctx);
  },
  load(url, ctx, next) {
    if (url === "stub:cloudflare") return { format: "module", shortCircuit: true, source: "export const env = { BUILD: 'v1' }; export class DurableObject {}; export const elasticObject = () => class {};" };
    return next(url, ctx);
  },
});

/**
 * Load the real Blood kernel (blood/ticket_sale.wasm, built by blood/build.sh)
 * in the browser. Vite copies the file into the build as an asset, so the site
 * always ships the module that is checked into the repo.
 */
import wasmUrl from "../../../blood/ticket_sale.wasm?url";

export interface Kernel {
  ts_stock(total: bigint, sold: bigint): bigint;
  ts_can_spend(share: bigint, want: bigint): number;
  ts_grant(pool: bigint, want: bigint): bigint;
  ts_borrow_size(rateMilliPerS: bigint, horizonMs: bigint, minChunk: bigint, need: bigint): bigint;
  ts_selftest(): number;
  __wasm_call_ctors?: () => void;
}

let p: Promise<{ k: Kernel; bytes: number; exports: string[]; imports: number }> | null = null;

export function loadKernel() {
  p ??= (async () => {
    const buf = await (await fetch(wasmUrl)).arrayBuffer();
    const mod = await WebAssembly.compile(buf);
    const inst = await WebAssembly.instantiate(mod, {});
    const k = inst.exports as unknown as Kernel;
    k.__wasm_call_ctors?.();
    return {
      k,
      bytes: buf.byteLength,
      exports: WebAssembly.Module.exports(mod).map((e) => e.name),
      imports: WebAssembly.Module.imports(mod).length,
    };
  })();
  return p;
}

/** The same grant rule in JS, used only if the module cannot load. */
export const grantJs = (pool: number, want: number) => Math.min(want, Math.max(Math.min(pool, 1), Math.floor((pool + 1) / 2)));

/**
 * The TicketSale kernel written in Blood (blood/ticket_sale.blood), compiled
 * to wasm32 and called from both modes for the pure ticket decisions:
 * remaining stock and "can this buy proceed". Rebuild with blood/build.sh.
 */
import wasm from "../../../blood/ticket_sale.wasm";

interface Kernel {
  ts_stock(total: bigint, sold: bigint): bigint;
  ts_can_spend(share: bigint, want: bigint): number;
  ts_grant(pool: bigint, want: bigint): bigint;
  ts_selftest(): number;
  __wasm_call_ctors?: () => void;
}

const k = new WebAssembly.Instance(wasm, {}).exports as unknown as Kernel;
k.__wasm_call_ctors?.();

export const blood = {
  stock: (total: number, sold: number) => Number(k.ts_stock(BigInt(total), BigInt(sold))),
  canSpend: (share: number, want: number) => k.ts_can_spend(BigInt(share), BigInt(want)) === 1,
  grant: (pool: number, want: number) => Number(k.ts_grant(BigInt(pool), BigInt(want))),
  selftest: () => k.ts_selftest() === 1,
  exports: WebAssembly.Module.exports(wasm).map((e) => e.name),
};

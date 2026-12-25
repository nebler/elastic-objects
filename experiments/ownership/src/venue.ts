/** The venue: seats 0..n-1, in rows of 20, in sections of 25 rows. A block is the unit of ownership. */
export interface Venue {
  seats: number;
  perSection: number;
  perRow: number;
  /** Seats per block. Divides `perRow`, so a block never crosses a row. */
  perBlock: number;
}

export const VENUE: Venue = { seats: 20_000, perSection: 500, perRow: 20, perBlock: 20 };

export const blockOf = (v: Venue, seat: number) => Math.floor(seat / v.perBlock);
export const sectionOf = (v: Venue, seat: number) => Math.floor(seat / v.perSection);
export const sections = (v: Venue) => v.seats / v.perSection;
export const blocks = (v: Venue) => v.seats / v.perBlock;

const lists = new WeakMap<Venue, Map<number | null, number[]>>();
/** The blocks of one section, best (front) first; of the whole venue if `section` is null. Do not change the result. */
export function blocksIn(v: Venue, section: number | null): number[] {
  let of = lists.get(v);
  if (!of) lists.set(v, (of = new Map()));
  let list = of.get(section);
  if (!list) {
    const n = v.perSection / v.perBlock;
    const from = section === null ? 0 : section * n;
    of.set(section, (list = Array.from({ length: section === null ? blocks(v) : n }, (_, i) => from + i)));
  }
  return list;
}

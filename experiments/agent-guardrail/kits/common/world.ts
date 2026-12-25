/**
 * The test kit. A `World` is your object running in three regions on a virtual
 * clock, with callers in front of it. The same seed gives the same run.
 */
export const REGIONS = ["us-east", "eu", "asia"] as const;
export type Region = (typeof REGIONS)[number];

/** Round trips in virtual ms. Inside a region: 2 ms. */
export const RTT: Record<string, number> = { "us-east|eu": 80, "us-east|asia": 150, "eu|asia": 210 };

export interface Faults {
  /** Chance that a message, or its answer, is lost. The sender sees an error and cannot tell which. */
  lose: number;
  /** Chance that a message arrives 0.2 to 5 s late, long after the sender may have given up on it. */
  late: number;
}

export interface CallOpts {
  /** The caller's key: the same on every repeat of one call. Made up for you if you leave it out. */
  key?: string;
  /** This key may have been sent before. */
  again?: boolean;
  /** For reads: send no key. */
  read?: boolean;
}

export abstract class World {
  readonly regions: readonly Region[] = REGIONS;
  /** Change it at any time. Starts without faults. */
  faults: Faults = { lose: 0, late: 0 };
  private keys = 0;

  abstract now(): number;
  abstract sleep(ms: number): Promise<void>;
  /** Seeded, 0 to 1. */
  abstract rand(): number;
  /** Send a call once. Throws if no answer came: then it may or may not have run. */
  abstract once(region: Region, op: string, args: unknown, o?: { key?: string; first?: boolean }): Promise<any>;
  /** Everything that runs in the region stops and loses its memory. It comes back after `downMs` with what was on its disk. */
  abstract crash(region: Region, downMs: number): void;
  /** Run `f` while virtual time passes underneath it. */
  abstract run<T>(f: () => Promise<T>): Promise<T>;

  newKey(): string {
    return `k${++this.keys}`;
  }

  /** What real callers do: send the call, and repeat it with the same key until it is answered. Throws after 8 tries. */
  async call(region: Region, op: string, args: unknown, o: CallOpts = {}): Promise<any> {
    const key = o.read ? undefined : (o.key ?? this.newKey());
    for (let i = 0; ; i++) {
      try {
        return await this.once(region, op, args, { key, first: key !== undefined && i === 0 && !o.again });
      } catch (e) {
        if (i === 7) throw e;
        await this.sleep(Math.min(3000, 200 * 2 ** i) * (0.5 + this.rand()));
      }
    }
  }
}

/** What each stage does. `maxOps` and `armMinutes` are enforced on the server by the guard, not only here. */
export const REGIONS = ["us-east", "us-west", "eu", "asia", "sa"];

export const STAGES = {
  smoke: {
    armMinutes: 15, maxOps: 60_000, objectsAwake: 25,
    probes: { rtt: 20, commits: 50 },
    // calls/s per region, for `seconds`. The sale outlasts the run, so nothing is sold out.
    sale: { tickets: 20_000, rate: 40, seconds: 90, mix: { stock: 50, join: 20, buy: 29, addTickets: 1 }, moves: ["eu", "asia", "us-east"] },
    sellOut: { tickets: 500, rate: 30, seconds: 15 },
    budget: { cents: 30_000, rate: 20, seconds: 20 },
    cold: { objects: 3, idleSeconds: 45 },
    ceiling: null, skew: false, crashes: 0,
  },
  standard: {
    armMinutes: 60, maxOps: 1_200_000, objectsAwake: 35,
    probes: { rtt: 50, commits: 200 },
    sale: { tickets: 150_000, rate: 100, seconds: 600, mix: { stock: 60, join: 15, buy: 24, addTickets: 1 }, moves: ["eu", "asia", "us-west", "eu", "us-east", "asia", "eu", "us-east"] },
    sellOut: { tickets: 3_000, rate: 60, seconds: 30 },
    budget: { cents: 500_000, rate: 50, seconds: 60 },
    cold: { objects: 10, idleSeconds: 180 },
    ceiling: { rates: [250, 500, 1000, 2000], seconds: 15 },
    skew: true, crashes: 0,
  },
  stress: {
    armMinutes: 75, maxOps: 3_000_000, objectsAwake: 45,
    probes: { rtt: 50, commits: 200 },
    sale: { tickets: 200_000, rate: 200, seconds: 600, mix: { stock: 60, join: 15, buy: 24, addTickets: 1 }, moves: ["eu", "asia", "us-west", "eu", "us-east", "asia", "eu", "us-east", "sa", "us-east"] },
    sellOut: { tickets: 5_000, rate: 100, seconds: 45 },
    budget: { cents: 1_000_000, rate: 100, seconds: 60 },
    cold: { objects: 10, idleSeconds: 180 },
    ceiling: { rates: [500, 1000, 2000, 4000, 8000], seconds: 20 },
    skew: true, crashes: 30,
  },
  /** The rehearsal: every step of all stages, small, on one local workerd. Its numbers say nothing about Cloudflare. */
  local: {
    armMinutes: 20, maxOps: 60_000, objectsAwake: 25,
    probes: { rtt: 5, commits: 20 },
    sale: { tickets: 5_000, rate: 12, seconds: 60, mix: { stock: 50, join: 20, buy: 29, addTickets: 1 }, moves: ["eu", "asia", "us-east"] },
    sellOut: { tickets: 60, rate: 10, seconds: 8 },
    budget: { cents: 5_000, rate: 10, seconds: 8 },
    cold: { objects: 2, idleSeconds: 25 },
    ceiling: { rates: [50, 100], seconds: 5 },
    skew: true, crashes: 4,
  },
};

/** The run stops, and everything is torn down, if one of these is true. */
export const STOP = {
  /** Share of calls that may fail in a step that injects nothing. */
  errorShare: 0.05,
  /** ... and in steps that move the leader, deploy or crash. */
  errorShareInjected: 0.3,
  /** Share of planned calls that must have been sent: below it the generators, not the objects, are measured. */
  sentShare: 0.5,
};

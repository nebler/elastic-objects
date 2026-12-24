/** Escrow tokens are cents here, so a share must cover several 12-cent reservations. The rest is the runtime's default. */
export const SWARM_CONFIG = { escrow: { minChunk: 200, horizonMs: 2000, lowWaterMs: 500, exhaustedBackoffMs: 100 } };

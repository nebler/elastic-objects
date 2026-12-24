/** Agents reserve every few seconds, so a share must cover several 12-cent reservations (`minChunk` counts typical takes). */
export const SWARM_CONFIG = { escrow: { minChunk: 16, horizonMs: 2000, lowWaterMs: 500 } };

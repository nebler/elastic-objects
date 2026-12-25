/**
 * Start the work while the budget is still being asked, with nothing but the public API.
 *
 *   const r = await alongside(
 *     budget.reserve({ units: hold }, { waits: false }),      // nobody waits: no copy is started for this
 *     (signal) => callModel(prompt, { signal }),
 *     async (partial) => { await budget.settle({ held: 0, cost: inputUnits }, { waits: false }); },
 *   );
 *
 * It works the same for a central object and for one with copies, also while a copy has to borrow. The promise that no
 * unit is spent twice does not change. What changes is that work can start that is then refused, and somebody pays for
 * its beginning: `settle` books that, as overrun if the budget is empty. So use it only for work that can be aborted
 * and that has no effect before it is finished.
 */
export type Beside<T> = { admitted: true; value: T } | { admitted: false; why: "refused" | "unknown" };

export async function alongside<T>(
  check: Promise<boolean>,
  start: (signal: AbortSignal) => Promise<T>,
  /** Book what the aborted work cost. */
  refund: () => Promise<void>,
): Promise<Beside<T>> {
  const stop = new AbortController();
  const work = start(stop.signal);
  work.catch(() => {}); // it is awaited below, or aborted
  let why: "refused" | "unknown" = "refused";
  try {
    if (await check) return { admitted: true, value: await work };
  } catch (e) {
    if (e instanceof Error && (e as { ran?: string }).ran === undefined) throw e; // the work failed, not the check
    // `ran: "unknown"`: the units may be taken. Nobody can give them back without an idempotency key.
    why = (e as { ran?: string }).ran === "no" ? "refused" : "unknown";
  }
  stop.abort();
  await refund();
  return { admitted: false, why };
}

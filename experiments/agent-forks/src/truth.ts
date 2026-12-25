/**
 * What really happened, as an all-seeing observer writes it down. Agents
 * forget and are copied; this record is not. Nothing here is told to an agent.
 */
export interface Grant { amount: number; spent: number; refunded: number }

export class Truth {
  start = 0;
  end = 0;
  events = 0;
  /** Processes started because of an event. */
  copies = 0;
  /** By the key that took them: a key runs once, so two answers for one key are one grant. */
  grants = new Map<string, Grant>();
  spentCents = 0;
  /** Cents spent on a turn of a task that somebody had already done. */
  repeatedCents = 0;
  private turns = new Set<string>();
  /** task -> how many times an agent finished it and was told "accepted". Each is a licence to publish the result. */
  goAheads = new Map<string, number>();
  /** Finished all the work, and was refused. */
  refusedFinishes = 0;
  /** task#fence -> processes that worked under this one lease. */
  workers = new Map<string, Set<number>>();
  /** A key came back with other arguments, and the object refused it. */
  clashes = 0;
  /** One key, two different answers. The contract forbids it. */
  keyMismatch = 0;
  private answers = new Map<string, string>();
  errors = 0;
  /** Agent name -> tokens really used; to compare with what the board thinks. */
  tokens = 0;
  latency: Record<string, number[]> = {};
  outOfMoney = 0;
  detected = 0;

  answer(key: string, value: unknown) {
    const text = JSON.stringify(value);
    const had = this.answers.get(key);
    if (had !== undefined && had !== text) this.keyMismatch++;
    this.answers.set(key, text);
  }
  grant(id: string, amount: number) {
    if (amount > 0 && !this.grants.has(id)) this.grants.set(id, { amount, spent: 0, refunded: 0 });
  }
  spend(taskId: string, turn: number, cents: number, from: { id: string; cents: number }[]) {
    this.spentCents += cents;
    this.tokens += cents * 1500;
    const t = `${taskId}/${turn}`;
    if (this.turns.has(t)) this.repeatedCents += cents;
    this.turns.add(t);
    for (const f of from) this.grants.get(f.id)!.spent += f.cents;
  }
  refund(from: { id: string; cents: number }[]) {
    for (const f of from) {
      const g = this.grants.get(f.id);
      if (g) g.refunded += f.cents;
    }
  }
  finish(taskId: string, accepted: boolean) {
    if (accepted) this.goAheads.set(taskId, (this.goAheads.get(taskId) ?? 0) + 1);
    else this.refusedFinishes++;
  }
  works(taskId: string, fence: number, proc: number) {
    const k = `${taskId}#${fence}`;
    (this.workers.get(k) ?? this.workers.set(k, new Set()).get(k)!).add(proc);
  }
  time(op: string, ms: number) {
    (this.latency[op] ??= []).push(ms);
  }
}

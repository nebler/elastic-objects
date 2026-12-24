/** Build the right node for a name. Hosts (a DO, the simulator) call this once per name. */
import { Copy } from "./copy.js";
import { Directory } from "./directory.js";
import { Leader } from "./leader.js";
import { type Deps, names } from "./node.js";

export interface ElasticNode {
  /**
   * Recover from storage and resume background work (ticks, retries). Every
   * message does this first anyway; a host calls it when it restarts a node
   * without a message, e.g. from an alarm.
   */
  wake?(): Promise<void>;
  handle(method: string, args: unknown): Promise<unknown>;
  tick?(): Promise<void>;
}

export function createNode(name: string, deps: Deps): ElasticNode {
  switch (names.parse(name).role) {
    case "directory": return new Directory(name, deps);
    case "leader": return new Leader(name, deps);
    case "copy": return new Copy(name, deps);
  }
}

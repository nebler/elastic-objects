/** What an elastic object is doing inside, read from the simulator. Nothing here is part of the public API. */
import type { ElasticSystem } from "../../allowance-bench/src/elastic.js";

export interface Inside {
  copies: number;
  regions: string[];
  /** Copies started in the life of the object. */
  started: number;
  moves: number;
  leader: string;
}

export function inside(sys: ElasticSystem): Inside {
  const out: Inside = { copies: 0, regions: [], started: 0, moves: 0, leader: "" };
  for (const cloud of sys.clouds.values())
    for (const n of cloud.nodes.values() as Iterable<any>) {
      if (!n.name.includes("/leader/") || !n.active || n.movedTo) continue;
      out.copies += n.copies.size;
      out.regions.push(...[...n.copies.values()].map((c: any) => c.region));
      out.started += n.nextCopy;
      out.moves += n.gen;
      out.leader = n.region;
    }
  return out;
}

// Trigger chaining (P6-07). Two kinds of edges make a directed graph of triggers:
//  - an event trigger listens to a source trigger:  source → event trigger
//  - a "chain" output action fires another trigger:   trigger → chained trigger
// A configuration is rejected when it would close a loop. At runtime each run carries its chain
// depth, and the execution engine (Phase 8) refuses to go deeper than the configured maximum.

export const DEFAULT_MAX_CHAIN_DEPTH = 5;

export interface ChainEdge {
  from: string;
  to: string;
}

/**
 * Returns the trigger IDs of a loop that `proposed` edges would create together with `existing`
 * ones (as a path that starts and ends at the same trigger), or null when there is none.
 */
export function findChainCycle(
  existing: readonly ChainEdge[],
  proposed: readonly ChainEdge[],
): string[] | null {
  const graph = new Map<string, string[]>();
  for (const edge of [...existing, ...proposed])
    graph.set(edge.from, [...(graph.get(edge.from) ?? []), edge.to]);
  for (const start of proposed) {
    // A loop through a new edge means its `to` can reach its `from`.
    const path = pathBetween(graph, start.to, start.from);
    if (path) return [start.from, ...path];
  }
  return null;
}

function pathBetween(graph: ReadonlyMap<string, string[]>, from: string, to: string): string[] | null {
  const parent = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const node = queue.shift() as string;
    if (node === to) {
      const path = [node];
      for (let p = parent.get(node); p != null; p = parent.get(p)) path.unshift(p);
      return path;
    }
    for (const next of graph.get(node) ?? []) {
      if (!parent.has(next)) {
        parent.set(next, node);
        queue.push(next);
      }
    }
  }
  return null;
}

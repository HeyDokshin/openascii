import type { ModManifest } from './manifest';
import { satisfies } from './semver';

export interface ResolveResult {
  order: string[];
  rejected: { id: string; reason: string }[];
}

/**
 * Decides which mods load and in what order.
 * Rejects: duplicate ids (the later one), SDK range mismatch, missing / disabled /
 * version-unsatisfied / rejected hard dependencies (transitively), every member of a
 * hard-dependency cycle, and a present optional dependency whose version does not match.
 * Disabled mods are neither ordered nor rejected.
 * Order: topological over hard dependencies; among mods ready to load, built-in mods (`builtIn`)
 * go first, then those whose
 * present optional dependencies and `loadAfter` targets are already placed go first,
 * then by position in `userOrder` (unlisted mods after listed ones), then by id.
 * Optional dependencies and `loadAfter` are preferences: cycles among them never reject.
 */
export function resolveOrder(
  mods: ModManifest[],
  userOrder: string[],
  disabled: string[],
  sdkVersion: string,
  builtIn: ReadonlySet<string> = new Set(),
): ResolveResult {
  const rejected: ResolveResult['rejected'] = [];
  const installed = new Map<string, ModManifest>();
  const disabledSet = new Set(disabled);
  const active = new Map<string, ModManifest>();
  const reject = (id: string, reason: string): void => {
    active.delete(id);
    rejected.push({ id, reason });
  };

  for (const m of mods) {
    if (installed.has(m.id)) {
      rejected.push({ id: m.id, reason: `duplicate mod id "${m.id}" (version ${m.version}); the first one found is used` });
      continue;
    }
    installed.set(m.id, m);
    if (disabledSet.has(m.id)) continue;
    if (!satisfies(sdkVersion, m.sdk)) {
      rejected.push({ id: m.id, reason: `requires SDK ${m.sdk}, but this game provides SDK ${sdkVersion}` });
      continue;
    }
    active.set(m.id, m);
  }

  const dependencyProblem = (m: ModManifest): string | null => {
    for (const [dep, range] of Object.entries(m.dependencies ?? {})) {
      const d = installed.get(dep);
      if (!d) return `missing dependency "${dep}" (${range})`;
      if (disabledSet.has(dep)) return `dependency "${dep}" is disabled`;
      if (!satisfies(d.version, range)) return `requires "${dep}" ${range}, but ${d.version} is installed`;
      if (!active.has(dep)) return `dependency "${dep}" was rejected`;
    }
    for (const [dep, range] of Object.entries(m.optionalDependencies ?? {})) {
      const d = active.get(dep);
      if (d && !satisfies(d.version, range))
        return `optional dependency "${dep}" ${range} is not satisfied by installed ${d.version}`;
    }
    return null;
  };
  const settleDependencies = (): void => {
    for (let changed = true; changed; ) {
      changed = false;
      for (const m of [...active.values()]) {
        const problem = dependencyProblem(m);
        if (problem) {
          reject(m.id, problem);
          changed = true;
        }
      }
    }
  };

  settleDependencies();
  for (const cycle of dependencyCycles(active)) {
    const members = cycle.join(', ');
    for (const id of cycle) reject(id, `dependency cycle among ${members}`);
  }
  settleDependencies();

  return { order: topoOrder(active, userOrder, builtIn), rejected };
}

const hardDeps = (m: ModManifest): string[] => Object.keys(m.dependencies ?? {});

/** Strongly connected components with more than one member (or a self-edge), via Tarjan. */
function dependencyCycles(active: Map<string, ModManifest>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const out: string[][] = [];
  let next = 0;

  const visit = (id: string): void => {
    index.set(id, next);
    low.set(id, next);
    next++;
    stack.push(id);
    onStack.add(id);
    for (const dep of hardDeps(active.get(id)!)) {
      if (!active.has(dep)) continue;
      if (!index.has(dep)) {
        visit(dep);
        low.set(id, Math.min(low.get(id)!, low.get(dep)!));
      } else if (onStack.has(dep)) {
        low.set(id, Math.min(low.get(id)!, index.get(dep)!));
      }
    }
    if (low.get(id) === index.get(id)) {
      const scc: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
      } while (w !== id);
      if (scc.length > 1 || hardDeps(active.get(id)!).includes(id)) out.push(scc.sort());
    }
  };

  for (const id of [...active.keys()].sort()) if (!index.has(id)) visit(id);
  return out;
}

function topoOrder(active: Map<string, ModManifest>, userOrder: string[], builtIn: ReadonlySet<string>): string[] {
  const rank = new Map<string, number>();
  userOrder.forEach((id, i) => {
    if (!rank.has(id)) rank.set(id, i);
  });
  const waiting = new Map<string, number>();
  const dependants = new Map<string, string[]>();
  for (const m of active.values()) {
    const deps = hardDeps(m).filter((d) => active.has(d));
    waiting.set(m.id, deps.length);
    for (const d of deps) dependants.set(d, [...(dependants.get(d) ?? []), m.id]);
  }

  const placed = new Set<string>();
  const softPending = (id: string): boolean => {
    const m = active.get(id)!;
    const soft = [...Object.keys(m.optionalDependencies ?? {}), ...(m.loadAfter ?? [])];
    return soft.some((s) => s !== id && active.has(s) && !placed.has(s));
  };
  const before = (a: string, b: string): boolean => {
    const ba = builtIn.has(a) ? 0 : 1;
    const bb = builtIn.has(b) ? 0 : 1;
    if (ba !== bb) return ba < bb;
    const sa = softPending(a) ? 1 : 0;
    const sb = softPending(b) ? 1 : 0;
    if (sa !== sb) return sa < sb;
    const ra = rank.get(a) ?? Infinity;
    const rb = rank.get(b) ?? Infinity;
    if (ra !== rb) return ra < rb;
    return a < b;
  };

  const ready = [...waiting].filter(([, n]) => n === 0).map(([id]) => id);
  const order: string[] = [];
  while (ready.length > 0) {
    let best = 0;
    for (let i = 1; i < ready.length; i++) if (before(ready[i]!, ready[best]!)) best = i;
    const id = ready.splice(best, 1)[0]!;
    order.push(id);
    placed.add(id);
    for (const d of dependants.get(id) ?? []) {
      const n = waiting.get(d)! - 1;
      waiting.set(d, n);
      if (n === 0) ready.push(d);
    }
  }
  return order;
}

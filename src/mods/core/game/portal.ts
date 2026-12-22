/**
 * The Portal's choices, on the hero alone. Pure: no world access.
 *
 * Every loaded dungeon is listed, in registry order (a mod's dungeon appears by itself; one whose mod is not loaded is
 * simply absent, whatever the hero reached there). A dungeon is open when it names no `unlock`, when the hero has
 * reached the depth its unlock names in the dungeon it names, or when the hero has been in it already. An open
 * dungeon offers every depth from 1 to the deepest the hero reached there (a depth unlocks on arrival, `reachDepth`).
 */

import type { Id } from '@openascii/sdk';
import type { DungeonDef } from './defs';
import type { HeroSave } from './hero';

/** A dungeon as the Portal lists it. */
export interface PortalDungeon {
  id: Id;
  def: DungeonDef;
  open: boolean;
  /** What opens it (when it names something). */
  unlock: DungeonDef['unlock'];
}

/** What the portal reads of the registries. */
export interface PortalRegs {
  get<T>(kind: string, id: Id): T | undefined;
  ids(kind: string): readonly Id[];
}

const reached = (h: HeroSave, id: Id): number => {
  const d = h.unlocked[id];
  return d !== undefined && Number.isFinite(d) ? d : 0;
};

/** The loaded dungeons and whether each is open to `h`. */
export function portalDungeons(regs: PortalRegs, h: HeroSave): PortalDungeon[] {
  return regs.ids('dungeons').map((id) => {
    const def = regs.get<DungeonDef>('dungeons', id)!;
    const u = def.unlock;
    const open = u === undefined || reached(h, id) > 0 || reached(h, u.dungeon) >= u.depth;
    return { id, def, open, unlock: u };
  });
}

/**
 * Where a hero who fell in `diedIn` goes back in: the newest dungeon it has opened, which is the last one open to `h`
 * that names an `unlock`, or `diedIn` itself. A dungeon open from the start never draws the hero away from another.
 */
export function retryDungeon(regs: PortalRegs, h: HeroSave, diedIn: Id): Id {
  const theirs = portalDungeons(regs, h).filter((d) => d.open && (d.unlock !== undefined || d.id === diedIn));
  return theirs.at(-1)?.id ?? diedIn;
}

/** The deepest depth `h` may start `id` from: 1 to it are offered. */
export const startDepths = (h: HeroSave, id: Id): number => Math.max(1, Math.floor(reached(h, id)));

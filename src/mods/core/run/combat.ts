import { TICK_HZ, type Id, type World } from '@openascii/sdk';
import type { Run } from './components';
import { activeRun, inLane, paletteColor, warnOnce, type Core } from './context';
import type { BiomeDef, WeaponDef } from './defs';
import { spawnPickup } from './pickups';
import type { RunResult } from './summary';

const DEFAULT_PROJECTILE_FG = 0xf0e080;
const NO_PALETTE: Readonly<Record<string, number>> = Object.freeze({});
export const XP_DROPS = '#core:xp_drops' as const;
const COIN_DROPS = '#core:coin_drops' as const;

/** Creates a projectile at screen x / lane; it does not scroll. */
export function spawnProjectile(
  c: Core,
  w: World,
  x: number,
  lane: number,
  ch: number,
  fg: number,
  speed: number,
  damage: number,
  pierce: number,
  hostile: boolean,
): number {
  const e = w.entities.create();
  const pos = c.pos.add(e);
  pos.x = x;
  pos.lane = lane;
  const g = c.glyph.add(e);
  g.ch = ch;
  g.fg = fg;
  c.body.add(e).lastX = x;
  const p = c.projectile.add(e);
  p.speed = speed;
  p.damage = damage;
  p.pierce = pierce;
  p.hostile = hostile;
  return e;
}

/** Flags the run ended and emits `core:run_ended` with its {@link RunResult}, once. */
export function endRun(w: World, run: Run, won: boolean): void {
  if (run.ended) return;
  run.ended = true;
  const result: RunResult = {
    won,
    distance: run.distance,
    kills: run.kills,
    coins: run.coins,
    level: run.level,
    biome: run.biome,
    biomeIndex: run.biomeIndex,
  };
  w.events.emit('core:run_ended', result);
}

/** Deals `amount` to the hero unless it is invulnerable; ends the run at hp ≤ 0. Returns whether it landed. */
export function damageHero(c: Core, w: World, run: Run, amount: number): boolean {
  const h = c.hero.get(run.hero);
  const health = c.health.get(run.hero);
  if (h === undefined || health === undefined || h.invulnerable) return false;
  health.hp -= amount;
  w.events.emit('core:hero_damaged', { amount });
  if (health.hp <= 0) endRun(w, run, false);
  return true;
}

/** Drops one pickup tagged `tag` (picked with the run Rng) carrying `amount`. */
export function dropFrom(c: Core, w: World, tag: typeof XP_DROPS | typeof COIN_DROPS, x: number, lane: number, amount: number): void {
  const ids = w.registries.resolve('pickups', tag);
  if (ids.length === 0) {
    warnOnce(c, tag, `no pickups tagged ${tag}; nothing dropped`);
    return;
  }
  spawnPickup(c, w, ids.length === 1 ? ids[0]! : ids[c.runRng.int(ids.length)]!, x, lane, amount);
}

/** Emits `core:enemy_killed`, drops an xp shard (and a coin with `coinDropChance`), counts the kill, destroys it. */
export function killEnemy(c: Core, w: World, run: Run, e: number): void {
  const en = c.enemy.get(e)!;
  const pos = c.pos.get(e)!;
  w.events.emit('core:enemy_killed', { enemy: e, id: en.def });
  if (en.xp > 0) dropFrom(c, w, XP_DROPS, pos.x, pos.lane, en.xp);
  if (en.coin > 0 && c.runRng.next() < c.cfg().coinDropChance) dropFrom(c, w, COIN_DROPS, pos.x, pos.lane, en.coin);
  run.kills++;
  w.entities.destroy(e);
}

/** The lane `e` occupies that is nearest to `lane` (a boss spans several). */
function nearestLaneOf(c: Core, e: number, lane: number): number {
  if (!c.boss.has(e)) return c.pos.get(e)!.lane;
  let best = -1;
  for (let l = 0; l < c.cfg().lanes; l++) if (inLane(c, e, l) && (best < 0 || Math.abs(l - lane) < Math.abs(best - lane))) best = l;
  return best < 0 ? c.pos.get(e)!.lane : best;
}

/**
 * `core:weapons`: each hero weapon counts down `cooldownTicks / core:attack_rate`; when ready and a
 * target is on screen ahead of the hero (`lane`: in the hero's lane; `nearest`: nearest by
 * dx + lane gap × laneHeight; a boss counts in each lane it occupies), fires a projectile from the hero down the target's lane.
 * Damage is the weapon's × `core:damage` / `damageStatUnit`.
 */
export function weaponsSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const arsenal = c.arsenal.get(run.hero);
    const heroPos = c.pos.get(run.hero);
    if (arsenal === undefined || heroPos === undefined) return;
    const cfg = c.cfg();
    const stats = w.stats(run.hero);
    const rate = stats.get('core:attack_rate' as Id);
    const dmgScale = stats.get('core:damage' as Id) / cfg.damageStatUnit;
    const cols = w.grid.cols;
    const slots = arsenal.slots;
    const enemies = c.enemies.ids;
    let fg = -1;
    for (let s = 0; s < slots.length; s++) {
      const slot = slots[s]!;
      if (slot.cd > 0) slot.cd--;
      if (slot.cd > 0 || rate <= 0) continue;
      const def = w.registries.get<WeaponDef>('weapons', slot.id);
      if (def === undefined) {
        warnOnce(c, `weapon:${slot.id}`, `unknown weapon "${slot.id}" ignored`);
        slot.cd = Number.POSITIVE_INFINITY;
        continue;
      }
      let lane = -1;
      let best = Infinity;
      for (let i = 0; i < enemies.length; i++) {
        const e = enemies[i]!;
        const p = c.pos.get(e)!;
        if (p.x < heroPos.x || p.x >= cols) continue;
        if (def.targeting === 'lane') {
          if (inLane(c, e, heroPos.lane)) {
            lane = heroPos.lane;
            break;
          }
        } else {
          const l = nearestLaneOf(c, e, heroPos.lane);
          const d = p.x - heroPos.x + Math.abs(l - heroPos.lane) * cfg.laneHeight;
          if (d < best) {
            best = d;
            lane = l;
          }
        }
      }
      if (lane < 0) continue;
      if (fg < 0) {
        const biome = w.registries.get<BiomeDef>('biomes', run.biome);
        fg = paletteColor(biome?.palette ?? NO_PALETTE, 'projectile', DEFAULT_PROJECTILE_FG);
      }
      const pr = def.projectile;
      spawnProjectile(c, w, heroPos.x, lane, pr.glyph.codePointAt(0)!, fg, pr.speed, def.damage * dmgScale, pr.pierce, false);
      slot.cd = def.cooldownTicks / rate;
    }
  };
}

/** `core:projectiles`: moves projectiles by their speed; destroys those off either side of the grid. */
export function projectilesSystem(c: Core): (w: World) => void {
  return (w) => {
    if (activeRun(c) === undefined) return;
    const cfg = c.cfg();
    const maxX = w.grid.cols + cfg.projectileDespawnMargin;
    const ids = c.projectiles.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      const pos = c.pos.get(e)!;
      pos.x += c.projectile.get(e)!.speed / TICK_HZ;
      if (pos.x > maxX || pos.x < cfg.despawnX) w.entities.destroy(e);
    }
  };
}

/** Same lane and the swept spans [lastX, x] of a and b come within `r`. */
function touches(aLast: number, aX: number, bLast: number, bX: number, r: number): boolean {
  const aLo = aLast < aX ? aLast : aX;
  const aHi = aLast < aX ? aX : aLast;
  const bLo = bLast < bX ? bLast : bX;
  const bHi = bLast < bX ? bX : bLast;
  return aLo - r <= bHi && bLo - r <= aHi;
}

/**
 * `core:collide`: grid collisions along each body's swept span since the last pass.
 * Hero projectiles damage enemies (each once; `pierce` extra hits), enemies at hp ≤ 0 die;
 * hostile projectiles and enemies touching the hero deal their damage and are destroyed
 * (they pass through while it is invulnerable); a hazard hurts the hero once.
 * A boss is hit in every lane it occupies; at hp ≤ 0 it is left for `core:boss` (and no longer hit),
 * and it never touches the hero.
 */
export function collideSystem(c: Core): (w: World) => void {
  return (w) => {
    const run = activeRun(c);
    if (run === undefined) return;
    const heroPos = c.pos.get(run.hero);
    if (heroPos === undefined) return;
    const r = c.cfg().hitRadius;
    const hx = heroPos.x;
    const entities = w.entities;

    const projectiles = c.projectiles.ids;
    for (let i = 0; i < projectiles.length && !run.ended; i++) {
      const pe = projectiles[i]!;
      if (!entities.alive(pe)) continue;
      const p = c.projectile.get(pe)!;
      const pp = c.pos.get(pe)!;
      const pl = c.body.get(pe)!.lastX;
      if (p.hostile) {
        if (pp.lane === heroPos.lane && touches(pl, pp.x, hx, hx, r) && damageHero(c, w, run, p.damage)) entities.destroy(pe);
        continue;
      }
      const enemies = c.enemies.ids;
      for (let j = 0; j < enemies.length; j++) {
        const ee = enemies[j]!;
        if (!entities.alive(ee)) continue;
        const ep = c.pos.get(ee)!;
        const health = c.health.get(ee)!;
        if (health.hp <= 0 || !inLane(c, ee, pp.lane) || p.hits.includes(ee) || !touches(pl, pp.x, c.body.get(ee)!.lastX, ep.x, r)) continue;
        p.hits.push(ee);
        health.hp -= p.damage;
        if (health.hp <= 0 && !c.boss.has(ee)) killEnemy(c, w, run, ee);
        if (p.pierce === 0) {
          entities.destroy(pe);
          break;
        }
        p.pierce--;
      }
    }

    const enemies = c.enemies.ids;
    for (let i = 0; i < enemies.length && !run.ended; i++) {
      const e = enemies[i]!;
      if (!entities.alive(e) || c.boss.has(e)) continue;
      const pos = c.pos.get(e)!;
      if (pos.lane !== heroPos.lane || !touches(c.body.get(e)!.lastX, pos.x, hx, hx, r)) continue;
      if (damageHero(c, w, run, c.enemy.get(e)!.contactDamage)) entities.destroy(e);
    }

    const hazards = c.hazards.ids;
    for (let i = 0; i < hazards.length && !run.ended; i++) {
      const e = hazards[i]!;
      const hz = c.hazard.get(e)!;
      const pos = c.pos.get(e)!;
      if (hz.spent || pos.lane !== heroPos.lane || !touches(c.body.get(e)!.lastX, pos.x, hx, hx, r)) continue;
      if (damageHero(c, w, run, hz.damage)) hz.spent = true;
    }

    const bodies = c.bodies.ids;
    for (let i = 0; i < bodies.length; i++) {
      const e = bodies[i]!;
      if (entities.alive(e)) c.body.get(e)!.lastX = c.pos.get(e)!.x;
    }
  };
}

import type { World } from '@openascii/sdk';
import { activeRun, type Core } from './context';

/**
 * `core:input`: lane switching and dash for every hero, while a run is being played.
 * A press moves one lane at once; a held key repeats every `laneSwitchTicks`.
 * A dash spends a charge and makes the hero invulnerable for `dashTicks`;
 * spent charges return one at a time, each after `dashCooldownTicks`.
 */
export function heroSystem(c: Core): (w: World) => void {
  return (w) => {
    if (activeRun(c) === undefined) return;
    const cfg = c.cfg();
    const input = w.input;
    const ids = c.heroes.ids;
    for (let i = 0; i < ids.length; i++) {
      const e = ids[i]!;
      const pos = c.pos.get(e)!;
      const h = c.hero.get(e)!;

      let dir = 0;
      if (input.pressedTick('up')) dir = -1;
      else if (input.pressedTick('down')) dir = 1;
      if (dir !== 0) h.laneCd = cfg.laneSwitchTicks;
      else {
        const held = (input.held('down') ? 1 : 0) - (input.held('up') ? 1 : 0);
        if (held === 0) h.laneCd = 0;
        else if (--h.laneCd <= 0) {
          dir = held;
          h.laneCd = cfg.laneSwitchTicks;
        }
      }
      if (dir !== 0) pos.lane = Math.min(cfg.lanes - 1, Math.max(0, pos.lane + dir));

      if (h.dashLeft > 0) h.dashLeft--;
      if (input.pressedTick('dash') && h.dashCharges > 0) {
        h.dashCharges--;
        h.dashLeft = cfg.dashTicks;
      }
      h.invulnerable = h.dashLeft > 0;

      if (h.dashCharges < cfg.dashCharges) {
        if (h.dashCd === 0) h.dashCd = cfg.dashCooldownTicks;
        if (--h.dashCd === 0) h.dashCharges++;
      } else h.dashCd = 0;
    }
  };
}

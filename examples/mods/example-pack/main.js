/**
 * Entry script of the example pack. The game imports this file as an ES module and calls its default export with the
 * mod's `api` (the SDK, scoped to the `example_pack` namespace) BEFORE the mod's data files are applied, so what it
 * registers here can be named by its data. Its sprite files and language strings are read before this runs.
 *
 * Everything else the pack adds is data (`data/`). The script adds what data cannot:
 * - the skill effect `example_pack:flare`, which `data/skills/flare.json` casts (a Warden skill);
 * - a setting (`glare`, how long the flare dazzles, as a multiple), shown in Settings under the pack's name;
 * - a saved section counting the moths slain, kept with the account;
 * - the Lamplighter's screen, which `data/vendors/lamplighter.json` opens from the town: it shows the count and, on
 *   Enter, opens core's shop on the Lamplighter's wares.
 *
 * A script cannot `import` the game's SDK module: `api.z` is the game's zod, for the schemas below, and `api.sdk` holds
 * the SDK's other exports (`box`, `TICK_HZ`, ...).
 */

/** The box the Lamplighter's screen draws over the town, and its colours. */
const BOX = { x: 14, y: 6, w: 52, h: 11 };
const TEXT_FG = 0xc8c0a8;
const COUNT_FG = 0xd8a048;
const HINT_FG = 0x807868;
const BG = 0x000000;
/** How often the lamps in the title flicker, in seconds. */
const FLICKER = 0.5;
const SHOP = 'core:shop';
const VENDOR = 'example_pack:lamplighter';

export default function main(api) {
  const z = api.z;
  const { box } = api.sdk;

  // A setting: Settings shows it under the pack's name, labelled by the string `config.glare` from `lang/`.
  const settings = api.config.define(z.object({ glare: z.number().min(0.5).max(3).default(1) }));

  // Saved with the account. Any change of this shape bumps `version` and adds a `migrate` step from the old one.
  const saved = api.save.define({ version: 1, schema: z.object({ moths: z.number().int().min(0) }), migrate: {} }, () => ({ moths: 0 }));

  // Core's components, reached by name (core loads first: the pack depends on it). The query is made once.
  const entities = api.world.entities;
  const pos = entities.component('core:pos');
  const units = entities.component('core:unit');
  const fighters = entities.defineQuery('core:unit', 'core:pos', 'core:fighter');
  // Columns between two units' edges, as core measures every range: `core:pos` is `{ x, w }`, `x` the column of the
  // unit's anchor (its middle) and `w` its width.
  const left = (p) => p.x - (p.w >> 1);
  const gap = (a, b) => (b.x >= a.x ? left(b) - (left(a) + a.w) : left(a) - (left(b) + b.w));

  // The stun to cast, one list per length. Core reads an effect's params once per params object, so a params object
  // is never changed after it is handed over: a new length gets a new object (there are only a few: ranks × setting).
  const stuns = new Map();
  const stunFor = (seconds) => {
    let list = stuns.get(seconds);
    if (list === undefined) stuns.set(seconds, (list = [{ effect: 'core:stun', params: { seconds } }]));
    return list;
  };

  // The skill effect: every monster within `range` columns of the caster is stunned with core's own `core:stun`.
  // A skill's effects run with the hero as `target`; `params` already carry the skill's rank (`ranks.perRank`).
  api.effects.register('flare', (_world, target, params) => {
    const from = pos.get(target);
    if (from === undefined) return;
    const range = typeof params.range === 'number' ? params.range : 0;
    const stun = stunFor((typeof params.seconds === 'number' ? params.seconds : 0) * settings().glare);
    for (const e of fighters.ids) {
      const unit = units.get(e);
      const at = pos.get(e);
      if (unit !== undefined && at !== undefined && unit.team === 1 && gap(from, at) <= range) api.effects.apply(e, stun);
    }
  });

  // Moths slain, counted from core's event. Its payload is reused from one kill to the next: read it at once.
  let moths = null;
  api.events.on('core:killed', (p) => {
    moths ??= new Set(api.registries.resolve('enemies', '#example_pack:moths'));
    if (!p.summoned && moths.has(p.def)) saved.set({ moths: saved.get().moths + 1 });
  });

  // The Lamplighter's screen, drawn over the town (`opaque: false`). Its text is rebuilt only when the language or
  // the count changes: screens draw every frame.
  let revision = -1;
  let count = -1;
  let lines = [];
  /** The title with its lamps lit and dimmed (the flicker), built with the lines. */
  let titles = ['', ''];
  const text = () => {
    if (api.lang.revision() !== revision || saved.get().moths !== count) {
      revision = api.lang.revision();
      count = saved.get().moths;
      const title = api.t('lamplighter.title');
      titles = [` * ${title} * `, ` + ${title} + `];
      lines = [
        [api.t('lamplighter.greeting'), TEXT_FG],
        [api.t('lamplighter.tally', { n: count }), COUNT_FG],
        [api.t('lamplighter.hint'), HINT_FG],
      ];
    }
    return lines;
  };
  let time = 0;

  api.ui.screen('lamplighter', {
    opaque: false,
    enter() {
      time = 0;
    },
    update(ctx, dt) {
      time += dt;
      if (ctx.input.pressed('back')) ctx.stack.pop();
      else if (ctx.input.pressed('confirm')) ctx.stack.push(SHOP, { vendor: VENDOR });
    },
    draw(_ctx, g) {
      for (let y = BOX.y; y < BOX.y + BOX.h; y++) for (let x = BOX.x; x < BOX.x + BOX.w; x++) g.set(x, y, ' ', TEXT_FG, BG);
      const all = text();
      box(g, BOX.x, BOX.y, BOX.w, BOX.h);
      g.text(BOX.x + 2, BOX.y, titles[Math.floor(time / FLICKER) % 2], COUNT_FG);
      for (let i = 0; i < all.length; i++) g.text(BOX.x + 3, BOX.y + 2 + i * 3, all[i][0], all[i][1]);
    },
  });
}

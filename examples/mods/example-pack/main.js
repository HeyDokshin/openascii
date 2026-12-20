/**
 * Entry script of the example pack. The game imports this file as an ES module and calls its default
 * export with the mod's `api` (the SDK, scoped to the `example_pack` namespace) BEFORE the mod's data
 * files are applied, so registrations made here can be used by its data. Its sprite files are read
 * before this runs, so its models can be used here.
 *
 * It defines a setting and a saved section and adds one main-menu page that shows the pack's moth.
 * Everything else the pack does is data. A script cannot `import` the game's SDK module: `api.z` is the
 * game's zod, for the schemas below, and `api.sdk` holds the SDK's other exports.
 */

/** Grid row of the page's first line, and its left margin. */
const TOP = 3;
const LEFT = 4;
/** Where the moth stands (the cell of its anchor). */
const MOTH_X = 40;
const MOTH_Y = 16;
const TITLE_FG = 0xd8c890;
const TEXT_FG = 0xc8c8c8;
const HINT_FG = 0x808080;
/** Setting value → the palette the moth is drawn with: two of its own (`moth.sprite`), one data entry. */
const PALETTES = { pale: 'default', ember: 'ember', frost: 'example_pack:frost' };

export default function main(api) {
  const z = api.z;
  const { TICK_HZ, play } = api.sdk;
  const tick = 1 / TICK_HZ;

  // A setting, shown in Settings under the pack's name with the label `config.wings` from `lang`.
  const settings = api.config.define(z.object({ wings: z.enum(['pale', 'ember', 'frost']).default('pale') }));

  // Saved with the account. Any change of this shape bumps `version` and adds a `migrate` step from the old one.
  const saved = api.save.define({ version: 1, schema: z.object({ visits: z.number().int().min(0) }), migrate: {} }, () => ({
    visits: 0,
  }));

  // A scene with room for one model. It is stepped at the simulation's tick rate while the page is open.
  const scene = api.sprites.scene({ instances: 1 });
  const rng = api.rng('moth');
  const noEvents = () => {};
  let moth = null;
  let acc = 0;

  // The page's text, rebuilt only when the language or the count changes (screens draw every frame).
  let revision = -1;
  let visits = -1;
  let lines = [];
  const text = () => {
    if (api.lang.revision() !== revision || saved.get().visits !== visits) {
      revision = api.lang.revision();
      visits = saved.get().visits;
      lines = [
        [api.t('about.title'), TITLE_FG],
        ['', TEXT_FG],
        [api.t('about.line1'), TEXT_FG],
        [api.t('about.line2'), TEXT_FG],
        ['', TEXT_FG],
        [api.t('about.visits', { n: visits }), TEXT_FG],
        ['', TEXT_FG],
        [api.t('about.hint'), HINT_FG],
      ];
    }
    return lines;
  };

  // Screens read presses with `input.pressed` (once per frame); systems use `pressedTick`.
  api.ui.screen('about', {
    enter() {
      saved.set({ visits: saved.get().visits + 1 });
      const model = api.sprites.model('example_pack:moth');
      moth = scene.add(model, api.sprites.palette(model, PALETTES[settings().wings]));
      moth.x = MOTH_X;
      moth.y = MOTH_Y;
      play(moth.anim, model, 'idle');
      acc = 0;
    },
    update(ctx, dt) {
      if (ctx.input.pressed('back') || ctx.input.pressed('confirm')) {
        ctx.stack.pop();
        return;
      }
      for (acc += dt; acc >= tick; acc -= tick) scene.step(rng, noEvents);
    },
    draw(_ctx, g) {
      const all = text();
      for (let i = 0; i < all.length; i++) g.text(LEFT, TOP + i, all[i][0], all[i][1]);
      scene.draw(g);
    },
    exit() {
      if (moth !== null) scene.remove(moth);
      moth = null;
    },
  });

  // A function label follows the player's language. Core's own entries use orders 10–60.
  api.ui.menuEntry({ label: () => api.t('menu.about'), screen: 'example_pack:about', order: 70 });
}

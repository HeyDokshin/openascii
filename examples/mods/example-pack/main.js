/**
 * Entry script of the example pack. The game imports this file as an ES module and calls its default
 * export with the mod's `api` (the SDK, scoped to the `example_pack` namespace) BEFORE the mod's data
 * files are applied, so registrations made here can be used by its data.
 *
 * It registers one effect handler and one main-menu page. Everything else the pack does is data.
 */

/** Grid row of the page's first line, and its left margin. */
const TOP = 3;
const LEFT = 4;
const TITLE_FG = 0xd8f070;
const TEXT_FG = 0xc8c8c8;
const HINT_FG = 0x808080;

export default function main(api) {
  // Core's components are reached by name. `run` holds the current run (one entity, created by core).
  const runs = api.world.entities.component('run');
  const runQuery = api.world.entities.defineQuery('run');

  // `example_pack:add_coins { amount }`: adds `amount` coins per stack to the current run.
  api.effects.register('add_coins', (_world, _target, params, stacks) => {
    const amount = params !== null && typeof params === 'object' ? params.amount : undefined;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new Error('add_coins needs { amount: number }');
    const e = runQuery.ids[0];
    const run = e === undefined ? undefined : runs.get(e);
    if (run !== undefined && !run.ended) run.coins += amount * stacks;
  });

  // The page's text, rebuilt only when the language changes (screens draw every frame).
  let revision = -1;
  let lines = [];
  const text = () => {
    if (api.lang.revision() !== revision) {
      revision = api.lang.revision();
      lines = [
        [api.t('about.title'), TITLE_FG],
        ['', TEXT_FG],
        [api.t('about.line1'), TEXT_FG],
        [api.t('about.line2'), TEXT_FG],
        [api.t('about.line3'), TEXT_FG],
        ['', TEXT_FG],
        [api.t('about.hint'), HINT_FG],
      ];
    }
    return lines;
  };

  // Screens read presses with `input.pressed` (once per frame); systems use `pressedTick`.
  api.ui.screen('about', {
    update(ctx) {
      if (ctx.input.pressed('back') || ctx.input.pressed('confirm')) ctx.stack.pop();
    },
    draw(_ctx, g) {
      const all = text();
      for (let i = 0; i < all.length; i++) g.text(LEFT, TOP + i, all[i][0], all[i][1]);
    },
  });

  // A function label follows the player's language. Core's own entries use orders 10–60.
  api.ui.menuEntry({ label: () => api.t('menu.about'), screen: 'example_pack:about', order: 70 });
}

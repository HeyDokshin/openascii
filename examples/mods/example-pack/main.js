/**
 * Entry script of the example pack. The game imports this file as an ES module and calls its default
 * export with the mod's `api` (the SDK, scoped to the `example_pack` namespace) BEFORE the mod's data
 * files are applied, so registrations made here can be used by its data.
 *
 * It defines a setting and a saved section, registers one effect handler and one main-menu page.
 * Everything else the pack does is data. A script cannot `import` the game's SDK module: `api.z` is the
 * game's zod, for the schemas below, and `api.sdk` holds the SDK's other exports.
 */

/** Grid row of the page's first line, and its left margin. */
const TOP = 3;
const LEFT = 4;
const TITLE_FG = 0xd8f070;
const TEXT_FG = 0xc8c8c8;
const HINT_FG = 0x808080;

export default function main(api) {
  const z = api.z;

  // A setting, shown in Settings under the pack's name with the label `config.coinMultiplier` from `lang`.
  const settings = api.config.define(z.object({ coinMultiplier: z.number().int().min(1).max(5).default(1) }));

  // Saved with the account. Any change of this shape bumps `version` and adds a `migrate` step from the old one.
  const saved = api.save.define({ version: 1, schema: z.object({ coinsPaid: z.number().int().min(0) }), migrate: {} }, () => ({
    coinsPaid: 0,
  }));

  // Core's components are reached by name. `run` holds the current run (one entity, created by core).
  const runs = api.world.entities.component('run');
  const runQuery = api.world.entities.defineQuery('run');

  // `example_pack:add_coins { amount }`: adds `amount` × the setting's multiplier coins per stack to the current
  // run, and counts them in the saved section (core writes the account to storage when the run ends).
  api.effects.register('add_coins', (_world, _target, params, stacks) => {
    const amount = params !== null && typeof params === 'object' ? params.amount : undefined;
    if (typeof amount !== 'number' || !Number.isFinite(amount)) throw new Error('add_coins needs { amount: number }');
    const e = runQuery.ids[0];
    const run = e === undefined ? undefined : runs.get(e);
    if (run === undefined || run.ended) return;
    const coins = amount * settings().coinMultiplier * stacks;
    run.coins += coins;
    saved.set({ coinsPaid: saved.get().coinsPaid + coins });
  });

  // The page's text, rebuilt only when the language or the count changes (screens draw every frame).
  let revision = -1;
  let paid = -1;
  let lines = [];
  const text = () => {
    if (api.lang.revision() !== revision || saved.get().coinsPaid !== paid) {
      revision = api.lang.revision();
      paid = saved.get().coinsPaid;
      lines = [
        [api.t('about.title'), TITLE_FG],
        ['', TEXT_FG],
        [api.t('about.line1'), TEXT_FG],
        [api.t('about.line2'), TEXT_FG],
        [api.t('about.line3'), TEXT_FG],
        ['', TEXT_FG],
        [api.t('about.paid', { coins: paid }), TEXT_FG],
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

/**
 * Saves as earlier releases wrote them, for the migration tests (`tests/save-migrations.test.ts`) and the CI check
 * that the built game still loads them (`e2e/ci/saves.spec.ts`).
 */

/** A runner-era character (account v1/v2): coins, an upgrade tree, run records. */
export const runnerSlot = (name: string, classId: string, coins: number) => ({
  name,
  classId,
  metaCurrency: coins,
  treeNodes: [`${classId}/vigor`],
  stats: { runs: 4, wins: 1, bestDistance: 900, kills: 30 },
});

/** A runner-era account at version 1 (no parked lists yet): two characters, runner settings of core, a mod's section. */
export const runnerAccountV1 = () => ({
  slots: [runnerSlot('Ada', 'core:wanderer', 120), null, runnerSlot('Bo', 'core:lamplighter', 2400), null, null, null],
  activeSlot: 2,
  unlocks: ['core:wanderer', 'core:lamplighter'],
  settings: { core: { lanes: 5 }, $display: { v: 2, data: { backend: 'auto', reducedMotion: false, language: 'ru' } } },
  mods: { order: ['x'], disabled: [] },
  writtenWith: { core: '0.1.3', x: '1.0.0' },
  modData: { x: { v: 1, data: { medals: 3 } } },
});

/** The same account as version 2 wrote it. */
export const runnerAccountV2 = () => {
  const v1 = runnerAccountV1();
  return { ...v1, parkedUnlocks: [], slots: v1.slots.map((s) => (s === null ? null : { ...s, parkedNodes: [] })) };
};

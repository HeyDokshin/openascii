/**
 * `core:bestiary`: the sprite engine's test bench. The left column lists every loaded model (`sprites` registry, by
 * id); the right pane plays the selected one at grid scale in its own scene, with its size, the action, frame n/N,
 * the events of the frame shown, the palette, facing, effect, attachment points (toggled) and the problems of its
 * file. ↑/↓ choose the model, ←/→ the action; `sprite_palette` (P) cycles the model's palettes then the `palettes`
 * entries, `sprite_mirror` (M) turns it, `sprite_effect` (F) cycles the `sprite_effects` entries, `sprite_points` (O)
 * marks the attachment points; confirm pauses, `sprite_step` (.) advances one frame while paused; `back` closes.
 * A one-shot action holds its last frame for `HOLD_TICKS` and starts again; a timed effect restarts when it ends.
 *
 * Opened with a `SpritePreview` (a `.sprite` file dropped on the game), it shows only that file, parsed without
 * registering anything: a file that cannot be read shows the fallback block and its problems, with their lines.
 * Models are re-read when `api.sprites.revision()` changes (with the dev server, an edited core sprite shows at once).
 *
 * Its scene holds one instance; when the scene has no room (`add` hands back a hidden stand-in) it says so and keeps
 * working. Text is built when the selection changes; drawing and stepping allocate nothing. While open it asks the game
 * under it to pause (`core:pause`, then `core:resume` on exit).
 */

import {
  TICK_HZ,
  addEffect,
  fallbackModel,
  play,
  recolorParam,
  removeEffect,
  STANDARD_ACTIONS,
  type Cell,
  type GridBuffer,
  type Id,
  type Screen,
  type SpriteEffectDef,
  type SpriteInstance,
  type SpriteModel,
  type SpritePreview,
  type SpriteProblem,
  type SpriteScene,
} from '@openascii/sdk';
import type { Core } from '../core';
import { ACCENT_FG, BAD_FG, CURSOR_BG, DIM_FG, HINT_FG, LABEL_FG, MARKER, TEXT_FG, drawFrame } from './frame';
import { localized, t, textRevision } from '../strings';
import { codes, highlight, put, wrap } from './text';

const LIST_X = 2;
const LIST_Y = 2;
const LIST_W = 22;
const LIST_ROWS = 22;
const PANE_X = 27;
const PANE_W = 50;
/** Where the model is drawn (`x1`/`y1` exclusive); tall enough for the largest model. */
const STAGE = { x0: PANE_X, y0: 2, x1: PANE_X + PANE_W, y1: 11 };
const INFO_Y = 12;
const PROBLEMS_Y = 21;
const PROBLEM_ROWS = 4;
/** Rows above the frame's own hint row for the second hint line. */
const KEYS_HINT_UP = 1;
const POINT_BG = 0x3a5a3a;
/** A one-shot action holds its last frame this long before starting again. */
const HOLD_TICKS = TICK_HZ / 2;
/** Ticks one rendered frame may catch up; a longer stall is dropped rather than fast-forwarded. */
const MAX_CATCHUP_TICKS = 8;
/** Stepping one frame gives up after this many ticks (an action at a very low fps). */
const MAX_STEP_TICKS = TICK_HZ * 10;
const TICK = 1 / TICK_HZ;
const SCENE_OPTS = { instances: 1, particles: 1, maxInstances: 1 };
/** The param each built-in effect is shown with; other effects get `DEFAULT_EFFECT_PARAM`. */
const TINT_DEMO = 0x4060c0;
const FLASH_DEMO = 0xffffff;
const FADE_DEMO = 0x000000;
const SILHOUETTE_DEMO = 0x303030;
const SEED_DEMO = 7;
const RECOLOR_DEMO = 0xc04040;
const EFFECT_PARAMS: Readonly<Record<string, number>> = {
  'core:tint': TINT_DEMO,
  'core:flash': FLASH_DEMO,
  'core:fade': FADE_DEMO,
  'core:dissolve': SEED_DEMO,
  'core:silhouette': SILHOUETTE_DEMO,
  'core:scramble': SEED_DEMO,
  'core:recolor': recolorParam(0, RECOLOR_DEMO),
};
const DEFAULT_EFFECT_PARAM = 0xffffff;

interface Entry {
  /** null for a previewed file. */
  id: Id | null;
  label: number[];
  model: SpriteModel;
  problems: readonly SpriteProblem[];
  /** The file could not be read as a model (preview only; a registered one already is the fallback). */
  unreadable: boolean;
}

interface Line {
  cps: number[];
  fg: number;
}

export interface BestiaryOptions {
  /** The scene the model is drawn in (default: a one-instance scene from `api.sprites.scene`). */
  scene?: () => SpriteScene;
}

const isPreview = (p: unknown): p is SpritePreview => {
  const v = (p as { preview?: { file?: unknown; text?: unknown } } | undefined)?.preview;
  return typeof v === 'object' && v !== null && typeof v.file === 'string' && typeof v.text === 'string';
};

/** The model's actions, the standard ones first in their usual order, then the rest by name. */
function actionNames(m: SpriteModel): string[] {
  const std: readonly string[] = STANDARD_ACTIONS;
  return [...std.filter((a) => m.actions.has(a)), ...[...m.actions.keys()].filter((a) => !std.includes(a)).sort()];
}

/** The attachment points shown with a frame: the model's, then the frame's own over them. */
function pointsOf(m: SpriteModel, frame: { attach: ReadonlyMap<string, Cell> } | undefined): [string, Cell][] {
  const all = new Map(m.attach);
  for (const [name, cell] of frame?.attach ?? []) all.set(name, cell);
  return [...all];
}

export function bestiaryScreen(c: Core, opts: BestiaryOptions = {}): Omit<Screen, 'id'> {
  const api = c.api;
  const strings = localized(c, () => ({
    title: codes(` ${t(c, 'bestiary.title')} `, 60),
    hint: codes(t(c, 'bestiary.hint'), 76),
    keys: codes(t(c, 'bestiary.hint_keys'), 76),
    empty: codes(t(c, 'bestiary.empty'), PANE_W),
    paused: codes(` ${t(c, 'bestiary.paused')}`, PANE_W),
    hidden: codes(t(c, 'bestiary.points_hidden'), PANE_W),
    noRoom: codes(t(c, 'bestiary.no_room'), PANE_W),
    previewNote: wrap(t(c, 'bestiary.preview_note'), LIST_W).map((l) => codes(l, LIST_W)),
  }));
  const scene = opts.scene?.() ?? api.sprites.scene(SCENE_OPTS);
  scene.clip = { ...STAGE };
  const rng = api.rng('bestiary');
  const onEvent = (): void => {};

  let entries: Entry[] = [];
  let preview: Entry | null = null;
  let previewTitle: number[] = [];
  let selected = 0;
  let scroll = 0;
  let actions: string[] = [];
  let action = 0;
  /** Palette keys: the model's palette names, then `palettes` entry ids. */
  let palettes: string[] = [];
  let palette = 0;
  let effects: Id[] = [];
  /** -1: no effect. */
  let effect = -1;
  let effectDef: SpriteEffectDef | null = null;
  let mirror = false;
  let paused = false;
  let showPoints = false;
  let inst: SpriteInstance | null = null;
  let overflow = false;
  let acc = 0;
  let held = 0;
  let spriteRevision = NaN;
  let langRevision = NaN;
  /** Whether this screen asked the game under it to pause (and so resumes it on exit). */
  let pausing = false;

  // Text of the selection, built when it changes.
  let info: Line[] = [];
  let frameLabels: number[][] = [];
  let eventLabels: number[][] = [];
  let pointLabels: number[][] = [];
  /** Per frame of the action, the attachment points as drawn (facing included). */
  let points: Cell[][] = [];
  let problems: Line[] = [];

  const current = (): Entry | undefined => (preview !== null ? preview : entries[selected]);

  const effectParam = (id: Id): number => EFFECT_PARAMS[id] ?? DEFAULT_EFFECT_PARAM;

  /** Builds the selection's text: info lines, and per frame its label, events and attachment points. */
  const buildText = (): void => {
    const e = current();
    if (e === undefined) return;
    const m = e.model;
    const name = actions[action] ?? 'idle';
    const a = m.actions.get(name);
    const count = a?.frames.length ?? 1;
    const facing = mirror && inst !== null ? inst.left : m;
    const fa = facing.actions.get(name);
    const none = t(c, 'bestiary.none');
    const line = (s: string, fg: number): Line => ({ cps: codes(s, PANE_W), fg });
    info = [
      line(e.id ?? '', ACCENT_FG),
      line(t(c, 'bestiary.size', { w: m.w, h: m.h, col: m.anchor.col, row: m.anchor.row }), TEXT_FG),
      line(t(c, 'bestiary.action', { name, n: action + 1, count: actions.length, fps: a?.fps ?? 0, mode: t(c, a?.loop === true ? 'bestiary.loop' : 'bestiary.once') }), TEXT_FG),
      line(t(c, 'bestiary.palette', { name: palettes[palette] ?? none }), TEXT_FG),
      line(t(c, mirror ? 'bestiary.mirror_on' : 'bestiary.mirror_off'), TEXT_FG),
      line(t(c, 'bestiary.effect', { name: effect >= 0 ? effects[effect]! : none }), TEXT_FG),
    ];
    frameLabels = [];
    eventLabels = [];
    pointLabels = [];
    points = [];
    for (let f = 0; f < count; f++) {
      frameLabels.push(codes(t(c, 'bestiary.frame', { n: f + 1, count }), PANE_W));
      const events = a?.frames[f]?.events ?? [];
      eventLabels.push(codes(t(c, 'bestiary.events', { list: events.length > 0 ? events.join(', ') : none }), PANE_W));
      const pts = pointsOf(facing, fa?.frames[f]);
      points.push(pts.map(([, cell]) => cell));
      pointLabels.push(codes(t(c, 'bestiary.points', { list: pts.length > 0 ? pts.map(([n, p]) => `${n} ${p.col},${p.row}`).join('  ') : none }), PANE_W));
    }
    problems = [];
    if (e.unreadable) for (const l of wrap(t(c, 'bestiary.unreadable'), PANE_W)) problems.push(line(l, BAD_FG));
    if (e.problems.length === 0) {
      if (problems.length === 0) problems.push(line(t(c, 'bestiary.no_problems'), DIM_FG));
    } else {
      problems.push(line(t(c, 'bestiary.problems', { file: e.problems[0]!.file }), BAD_FG));
      for (const p of e.problems) {
        const text = p.line > 0 ? t(c, 'bestiary.problem', { line: p.line, message: p.message }) : p.message;
        for (const l of wrap(text, PANE_W - 2)) problems.push(line(`  ${l}`, BAD_FG));
      }
    }
    if (problems.length > PROBLEM_ROWS) {
      const more = problems.length - (PROBLEM_ROWS - 1);
      problems = [...problems.slice(0, PROBLEM_ROWS - 1), line(`  ${t(c, 'bestiary.more', { n: more })}`, BAD_FG)];
    }
  };

  const colors = (m: SpriteModel): Uint32Array => api.sprites.palette(m, palettes[palette]);

  /** Starts the selected effect on the instance (removing the one before). */
  const applyEffect = (): void => {
    if (inst === null) return;
    if (effectDef !== null) removeEffect(inst, effectDef);
    const id = effect >= 0 ? effects[effect] : undefined;
    effectDef = id !== undefined ? (api.registries.get<SpriteEffectDef>('sprite_effects', id) ?? null) : null;
    if (effectDef !== null) addEffect(inst, effectDef, effectParam(id!));
  };

  /** Puts the selected model in the scene, playing the selected action. */
  const respawn = (): void => {
    if (inst !== null) scene.remove(inst);
    inst = null;
    effectDef = null;
    const e = current();
    if (e === undefined) return;
    const m = e.model;
    const keep = actions[action];
    actions = actionNames(m);
    action = keep !== undefined && actions.includes(keep) ? actions.indexOf(keep) : 0;
    const keepPalette = palettes[palette];
    palettes = [...m.palettes.map((p) => p.name), ...api.world.registries.ids('palettes')];
    palette = keepPalette !== undefined && palettes.includes(keepPalette) ? palettes.indexOf(keepPalette) : 0;
    const keepEffect = effect >= 0 ? effects[effect] : undefined;
    effects = [...api.world.registries.ids('sprite_effects')];
    effect = keepEffect !== undefined ? effects.indexOf(keepEffect) : -1;
    const i = scene.add(m, colors(m));
    overflow = !i.visible;
    i.x = Math.floor((STAGE.x0 + STAGE.x1) / 2) - (m.w >> 1) + m.anchor.col;
    i.y = STAGE.y0 + ((STAGE.y1 - STAGE.y0 - m.h) >> 1) + m.anchor.row;
    i.facing = mirror ? -1 : 1;
    inst = i;
    play(i.anim, m, actions[action] ?? 'idle', { force: true, fallback: actions[action] ?? 'idle' });
    applyEffect();
    held = 0;
    acc = 0;
    buildText();
  };

  /** Re-reads the model list (models loaded, updated or removed; or the language changed), keeping the selection. */
  const refresh = (): void => {
    spriteRevision = api.sprites.revision();
    langRevision = textRevision(c);
    if (preview === null) {
      const keep = entries[selected]?.id;
      const ids = [...api.world.registries.ids('sprites')].sort();
      entries = ids.map((id) => ({ id, label: codes(id, LIST_W - 2), model: api.sprites.model(id), problems: api.sprites.problemsOf(id), unreadable: false }));
      selected = keep !== undefined && keep !== null && ids.includes(keep) ? ids.indexOf(keep) : Math.min(selected, Math.max(0, entries.length - 1));
    }
    respawn();
  };

  /** Restarts a finished one-shot after a pause, and a timed effect when it has ended. */
  const keepPlaying = (): void => {
    if (inst === null) return;
    if (inst.anim.done && ++held >= HOLD_TICKS) {
      held = 0;
      const name = actions[action] ?? 'idle';
      play(inst.anim, inst.model, name, { force: true, fallback: name });
    }
    if (effectDef === null || effectDef.ticks === 0) return;
    for (let k = 0; k < inst.effectCount; k++) if (inst.effects[k]!.def === effectDef) return;
    addEffect(inst, effectDef, effectParam(effects[effect]!));
  };

  const tick = (): void => {
    scene.step(rng, onEvent);
    keepPlaying();
  };

  /** Steps until the frame shown changes (or `MAX_STEP_TICKS`). */
  const stepFrame = (): void => {
    if (inst === null) return;
    const from = inst.anim.frame;
    for (let k = 0; k < MAX_STEP_TICKS; k++) {
      tick();
      if (inst.anim.frame !== from) return;
    }
  };

  const frameIndex = (): number => (inst === null ? 0 : Math.min(inst.anim.frame, frameLabels.length - 1));

  const move = (dir: number): void => {
    const n = entries.length;
    if (preview !== null || n === 0) return;
    selected = (selected + dir + n) % n;
    if (selected < scroll) scroll = selected;
    if (selected >= scroll + LIST_ROWS) scroll = selected - LIST_ROWS + 1;
    respawn();
  };

  const drawPoints = (g: GridBuffer): void => {
    if (inst === null || overflow) return;
    const m = inst.facing < 0 ? inst.left : inst.model;
    const left = Math.round(inst.x + inst.dx) - scene.camX - m.anchor.col;
    const top = Math.round(inst.y + inst.dy) - m.anchor.row;
    const pts = points[frameIndex()];
    if (pts === undefined) return;
    for (let k = 0; k < pts.length; k++) {
      const x = left + pts[k]!.col;
      const y = top + pts[k]!.row;
      if (x >= STAGE.x0 && x < STAGE.x1 && y >= STAGE.y0 && y < STAGE.y1) highlight(g, x, y, 1, POINT_BG);
    }
  };

  return {
    enter(_ctx, params) {
      preview = null;
      if (isPreview(params)) {
        const { file, text } = params.preview;
        const parsed = api.sprites.preview(text, file);
        preview = { id: null, label: codes(file, LIST_W - 2), model: parsed.model ?? fallbackModel(file), problems: parsed.problems, unreadable: parsed.model === null };
        previewTitle = codes(` ${t(c, 'bestiary.preview_title', { file })} `, 60);
      }
      selected = 0;
      scroll = 0;
      action = 0;
      palette = 0;
      effect = -1;
      mirror = false;
      paused = false;
      showPoints = false;
      refresh();
      pausing = true;
      api.events.emit('core:pause');
    },
    update(ctx, dt) {
      const input = ctx.input;
      input.consumeText();
      if (input.pressed('back')) {
        ctx.stack.pop();
        return;
      }
      if (api.sprites.revision() !== spriteRevision || textRevision(c) !== langRevision) refresh();
      if (current() === undefined) return;
      if (input.pressed('up')) move(-1);
      if (input.pressed('down')) move(1);
      if (input.pressed('left') || input.pressed('right')) {
        const n = actions.length;
        action = (action + (input.pressed('left') ? n - 1 : 1)) % n;
        respawn();
      }
      if (input.pressed('sprite_palette') && palettes.length > 0) {
        palette = (palette + 1) % palettes.length;
        if (inst !== null) inst.palette = colors(inst.model);
        buildText();
      }
      if (input.pressed('sprite_mirror')) {
        mirror = !mirror;
        if (inst !== null) inst.facing = mirror ? -1 : 1;
        buildText();
      }
      if (input.pressed('sprite_effect')) {
        effect = effect + 1 < effects.length ? effect + 1 : -1;
        applyEffect();
        buildText();
      }
      if (input.pressed('sprite_points')) showPoints = !showPoints;
      if (input.pressed('confirm')) {
        paused = !paused;
        acc = 0;
      }
      if (paused) {
        if (input.pressed('sprite_step')) stepFrame();
        return;
      }
      acc += dt;
      let n = 0;
      for (; acc >= TICK && n < MAX_CATCHUP_TICKS; n++) {
        acc -= TICK;
        tick();
      }
      if (n === MAX_CATCHUP_TICKS) acc = 0;
    },
    draw(_ctx, g) {
      const s = strings();
      drawFrame(g, preview !== null ? previewTitle : s.title, s.hint);
      put(g, 2, g.rows - 1 - 2 - KEYS_HINT_UP, s.keys, HINT_FG);
      const e = current();
      if (e === undefined) {
        put(g, PANE_X, INFO_Y, s.empty, LABEL_FG);
        return;
      }
      if (preview !== null) {
        put(g, LIST_X + 2, LIST_Y, preview.label, ACCENT_FG);
        g.set(LIST_X, LIST_Y, MARKER, ACCENT_FG);
        for (let i = 0; i < s.previewNote.length; i++) put(g, LIST_X, LIST_Y + 2 + i, s.previewNote[i]!, DIM_FG);
      } else {
        for (let i = 0; i < LIST_ROWS && scroll + i < entries.length; i++) {
          const k = scroll + i;
          const y = LIST_Y + i;
          if (k === selected) {
            g.set(LIST_X, y, MARKER, ACCENT_FG);
            put(g, LIST_X + 2, y, entries[k]!.label, ACCENT_FG);
            highlight(g, LIST_X - 1, y, LIST_W + 1, CURSOR_BG);
          } else put(g, LIST_X + 2, y, entries[k]!.label, TEXT_FG);
        }
      }
      scene.draw(g);
      if (overflow) put(g, PANE_X, STAGE.y0, s.noRoom, BAD_FG);
      if (showPoints) drawPoints(g);
      let y = INFO_Y;
      for (let i = 0; i < info.length; i++) put(g, PANE_X, y++, info[i]!.cps, info[i]!.fg);
      const f = frameIndex();
      const label = frameLabels[f];
      if (label !== undefined) {
        put(g, PANE_X, y, label, TEXT_FG);
        if (paused) put(g, PANE_X + label.length, y, s.paused, ACCENT_FG);
      }
      y++;
      const events = eventLabels[f];
      if (events !== undefined) put(g, PANE_X, y, events, LABEL_FG);
      y++;
      const pts = showPoints ? pointLabels[f] : s.hidden;
      if (pts !== undefined) put(g, PANE_X, y, pts, LABEL_FG);
      for (let i = 0; i < problems.length; i++) put(g, PANE_X, PROBLEMS_Y + i, problems[i]!.cps, problems[i]!.fg);
    },
    exit() {
      if (inst !== null) scene.remove(inst);
      inst = null;
      effectDef = null;
      preview = null;
      if (!pausing) return;
      pausing = false;
      api.events.emit('core:resume');
    },
  };
}

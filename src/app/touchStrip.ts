/**
 * The touch strip: a `div#touch-strip` of `button[data-action]` in the letterbox beside the grid (a row across
 * the bottom or a column on the right, `stripPlace`), each pressing its action on the input map as its key would. It
 * shows the buttons the screen on top set for itself (`api.ui.touchStrip`: the delve's, the bag's), and on every other screen the menu's
 * (`setMenu`: back, the arrows, confirm), so no screen is left to gestures alone. It is shown only once the player has
 * touched the game and while the letterbox has room for it. Built with `createElement` and `addEventListener` (the
 * build's content security policy refuses inline handlers); its page changes only when one of those changes.
 */

import type { InputMap } from '../engine/input';
import type { StripPlace } from '../render/fit';
import type { HostTouch, Id, TouchButton } from '../sdk/index';

/** The strip's look: the game's shadow, bone and rust; `gapPx`/`padPx` in CSS px; a label's size from its button's. */
const LOOK = Object.freeze({ bg: '#141210', button: '#221d18', pressed: '#3a2a18', text: '#d8cfb8', border: '#8e4f30', gapPx: 4, padPx: 4 });
/**
 * A label's font size (CSS px): at most `ofHeight` of its button's height, and small enough for `labelCells` glyphs of
 * `glyphEm` (a monospace glyph's width in em) across it; never under `minPx`.
 */
const FONT = Object.freeze({ ofHeight: 0.45, labelCells: 8, glyphEm: 0.6, minPx: 9 });

/** The canvas's box on the page (client CSS px) and its backing store's size (device px). */
export interface CanvasBox {
  left: number;
  top: number;
  width: number;
  height: number;
  viewW: number;
  viewH: number;
}

export interface TouchStrip extends HostTouch {
  readonly element: HTMLDivElement;
  /** Where the strip goes now (after each re-fit). */
  place(p: StripPlace, canvas: CanvasBox): void;
  /** The buttons of every screen that sets none of its own (null: none). */
  setMenu(buttons: readonly TouchButton[] | null): void;
  /** The player touched the game: from now on the strip may show. */
  touched(): void;
  /** Shows or hides the strip for the screen on top now (each frame; touches the page only when that changes). */
  sync(top: Id | undefined): void;
}

export function createTouchStrip(doc: Document, input: InputMap, fontFamily: string): TouchStrip {
  const element = doc.createElement('div');
  element.id = 'touch-strip';
  const st = element.style;
  st.position = 'fixed';
  st.display = 'none';
  st.boxSizing = 'border-box';
  st.gap = `${LOOK.gapPx}px`;
  st.padding = `${LOOK.padPx}px`;
  st.background = LOOK.bg;
  st.touchAction = 'none';
  st.userSelect = 'none';
  doc.body.append(element);

  /** What each screen set for itself, the menu's buttons, and the ones built on the page now. */
  const own = new Map<Id, readonly TouchButton[]>();
  let menu: readonly TouchButton[] | null = null;
  let buttons: readonly TouchButton[] | null = null;
  let active = false;
  let where: StripPlace['where'] = 'grid';
  let shown = false;
  /** The strip's box in CSS px, and whether its buttons stand in a column. */
  const box = { x: 0, y: 0, w: 0, h: 0, column: false };

  const fontPx = (): number => {
    const n = Math.max(1, buttons?.length ?? 1);
    const bw = box.column ? box.w - 2 * LOOK.padPx : (box.w - 2 * LOOK.padPx - (n - 1) * LOOK.gapPx) / n;
    const bh = box.column ? (box.h - 2 * LOOK.padPx - (n - 1) * LOOK.gapPx) / n : box.h - 2 * LOOK.padPx;
    return Math.max(FONT.minPx, Math.floor(Math.min(bh * FONT.ofHeight, bw / (FONT.labelCells * FONT.glyphEm))));
  };

  const layout = (): void => {
    st.left = `${box.x}px`;
    st.top = `${box.y}px`;
    st.width = `${box.w}px`;
    st.height = `${box.h}px`;
    st.flexDirection = box.column ? 'column' : 'row';
    const size = `${fontPx()}px`;
    const children = element.children;
    for (let i = 0; i < children.length; i++) (children[i] as HTMLElement).style.fontSize = size;
  };

  const build = (): void => {
    element.replaceChildren();
    if (buttons === null) return;
    for (const def of buttons) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.tabIndex = -1;
      b.dataset.action = def.action;
      b.textContent = def.label;
      const bs = b.style;
      bs.flex = '1 1 0';
      bs.minWidth = '0';
      bs.minHeight = '0';
      bs.margin = '0';
      bs.padding = '0';
      bs.overflow = 'hidden';
      bs.whiteSpace = 'nowrap';
      bs.textOverflow = 'ellipsis';
      bs.fontFamily = `'${fontFamily}', monospace`;
      bs.color = LOOK.text;
      bs.background = LOOK.button;
      bs.border = `1px solid ${LOOK.border}`;
      bs.borderRadius = '0';
      bs.touchAction = 'none';
      const action = def.action;
      b.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        bs.background = LOOK.pressed;
        input.press(action);
      });
      const release = (): void => {
        bs.background = LOOK.button;
      };
      b.addEventListener('pointerup', release);
      b.addEventListener('pointercancel', release);
      b.addEventListener('pointerleave', release);
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      element.append(b);
    }
    layout();
  };

  return {
    element,
    setStrip(next, top) {
      if (top === undefined) return;
      if (next === null || next.length === 0) own.delete(top);
      else own.set(top, next);
    },
    setMenu(next) {
      menu = next;
    },
    active: () => active,
    stripPlaced: () => where !== 'grid',
    touched() {
      active = true;
    },
    place(p, canvas) {
      where = p.where;
      const sx = canvas.width / Math.max(1, canvas.viewW);
      const sy = canvas.height / Math.max(1, canvas.viewH);
      box.x = canvas.left + p.x * sx;
      box.y = canvas.top + p.y * sy;
      box.w = p.w * sx;
      box.h = p.h * sy;
      box.column = p.where === 'side';
      layout();
    },
    sync(top) {
      const want = top === undefined ? null : (own.get(top) ?? menu);
      if (want !== buttons) {
        buttons = want;
        build();
      }
      const show = buttons !== null && buttons.length > 0 && active && where !== 'grid';
      if (show === shown) return;
      shown = show;
      st.display = show ? 'flex' : 'none';
    },
  };
}

/** Draws a GridBuffer as one instanced quad mesh on three's WebGPURenderer (WebGPU or WebGL2). */

import {
  InstancedBufferAttribute,
  InstancedMesh,
  LinearSRGBColorSpace,
  Matrix4,
  MeshBasicNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  WebGPURenderer,
  type TextureNode,
} from 'three/webgpu';
import { attribute, float, floor, mix, mod, texture, uv, vec2, vec4 } from 'three/tsl';
import type { GridBuffer } from '../engine/grid';
import { buildAtlas, type GlyphAtlas } from './atlas';
import { pickBackend, type Backend, type BackendCaps, type BackendPref } from './backend';
import { cellAt, fitGrid, type GridFit } from './fit';
import fontUrl from '../assets/font/dejavu-sans-mono-400-normal.woff2?inline';

export const FONT_FAMILY = 'OpenASCII Mono';
/** Where the grid is drawn in the canvas, in device pixels (`GridRenderer.layout`). */
export interface GridLayout {
  fit: GridFit;
  /** One cell at scale 1 (the atlas's cell). */
  cellW: number;
  cellH: number;
  dpr: number;
  /** The canvas's backing store. */
  viewW: number;
  viewH: number;
}

/** Font size in CSS pixels at integer scale 1; the atlas is rasterised at this times devicePixelRatio. */
const BASE_FONT_PX = 16;
const INV_255 = 1 / 255;

let fontLoad: Promise<void> | null = null;

/** Loads the bundled font once through the FontFace API. */
function loadFont(): Promise<void> {
  fontLoad ??= (async () => {
    const face = new FontFace(FONT_FAMILY, `url(${fontUrl})`);
    await face.load();
    document.fonts.add(face);
  })();
  return fontLoad;
}

interface GpuNavigator {
  gpu?: { requestAdapter(): Promise<unknown> };
}

/** Probes which backends this browser can actually start. */
export async function probeBackendCaps(): Promise<BackendCaps> {
  let webgpu = false;
  const gpu = (navigator as GpuNavigator).gpu;
  if (gpu) {
    try {
      webgpu = (await gpu.requestAdapter()) != null;
    } catch {
      webgpu = false;
    }
  }
  const probe = document.createElement('canvas').getContext('webgl2');
  const webgl2 = probe !== null;
  probe?.getExtension('WEBGL_lose_context')?.loseContext();
  return { webgpu, webgl2 };
}

function cellPxFor(dpr: number): number {
  return Math.max(1, Math.round(BASE_FONT_PX * dpr));
}

async function startRenderer(canvas: HTMLCanvasElement, backend: Backend): Promise<{ renderer: WebGPURenderer; actual: Backend }> {
  const renderer = new WebGPURenderer({ canvas, forceWebGL: backend === 'webgl2', antialias: false, alpha: false });
  // Grid colours are display values; pass them through without a colour-space transform.
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.setClearColor(0x000000, 1);
  await renderer.init();
  const actual: Backend = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
  return { renderer, actual };
}

export class GridRenderer {
  static async create(canvas: HTMLCanvasElement, grid: GridBuffer, pref: BackendPref): Promise<GridRenderer> {
    const choice = pickBackend(pref, await probeBackendCaps());
    if (choice.backend === null) throw new Error(choice.notice);
    await loadFont();
    const dpr = window.devicePixelRatio || 1;
    const atlas = await buildAtlas(FONT_FAMILY, cellPxFor(dpr));
    const { renderer, actual } = await startRenderer(canvas, choice.backend);
    let notice = choice.notice;
    if (actual !== choice.backend) notice = `${choice.backend} could not start; using ${actual} instead.`;
    return new GridRenderer(canvas, grid, renderer, actual, atlas, dpr, notice);
  }

  /** Human-readable note when the preferred backend could not be used, or after recovery. */
  notice: string | undefined;
  /** Set when recovery from a lost device failed: why. Nothing is drawn any more. */
  failure: string | undefined;

  private canvas: HTMLCanvasElement;
  private renderer: WebGPURenderer;
  private currentBackend: Backend;
  private atlas: GlyphAtlas;
  private atlasDpr: number;
  private readonly grid: GridBuffer;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(0, 1, 0, -1, -1, 1);
  private readonly geometry: PlaneGeometry;
  private readonly material: MeshBasicNodeMaterial;
  private readonly mesh: InstancedMesh;
  private readonly atlasNode: TextureNode;
  private readonly glyphAttr: InstancedBufferAttribute;
  private readonly fgAttr: InstancedBufferAttribute;
  private readonly bgAttr: InstancedBufferAttribute;
  private readonly dirty: Uint32Array;
  private ready = true;
  private disposed = false;
  private readonly current: GridLayout = { fit: { scale: 1, offX: 0, offY: 0 }, cellW: 1, cellH: 1, dpr: 1, viewW: 1, viewH: 1 };
  private fullRefresh = true;

  private constructor(
    canvas: HTMLCanvasElement,
    grid: GridBuffer,
    renderer: WebGPURenderer,
    backend: Backend,
    atlas: GlyphAtlas,
    dpr: number,
    notice: string | undefined,
  ) {
    this.canvas = canvas;
    this.grid = grid;
    this.renderer = renderer;
    this.currentBackend = backend;
    this.atlas = atlas;
    this.atlasDpr = dpr;
    this.notice = notice;

    const n = grid.cols * grid.rows;
    this.dirty = new Uint32Array(n);

    // Unit quad covering [0,1] x [-1,0]; instance (x, y) is translated to (x, -y).
    this.geometry = new PlaneGeometry(1, 1);
    this.geometry.translate(0.5, -0.5, 0);
    this.glyphAttr = new InstancedBufferAttribute(new Float32Array(n), 1);
    this.fgAttr = new InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.bgAttr = new InstancedBufferAttribute(new Float32Array(n * 3), 3);
    this.geometry.setAttribute('glyphIndex', this.glyphAttr);
    this.geometry.setAttribute('fg', this.fgAttr);
    this.geometry.setAttribute('bg', this.bgAttr);

    const atlasCols = float(atlas.cols);
    const atlasRows = float(atlas.rows);
    const glyph = attribute('glyphIndex', 'float');
    const cell = uv();
    const slotX = mod(glyph, atlasCols);
    const slotY = floor(glyph.div(atlasCols));
    // Atlas slot rows count from the top of the canvas; texture v counts from the bottom.
    const atlasUv = vec2(slotX.add(cell.x).div(atlasCols), float(1).sub(slotY.add(float(1).sub(cell.y)).div(atlasRows)));
    this.atlasNode = texture(atlas.texture, atlasUv);
    this.material = new MeshBasicNodeMaterial();
    this.material.colorNode = vec4(mix(attribute('bg', 'vec3'), attribute('fg', 'vec3'), this.atlasNode.a), 1);
    this.material.depthTest = false;
    this.material.depthWrite = false;

    this.mesh = new InstancedMesh(this.geometry, this.material, n);
    this.mesh.frustumCulled = false;
    const m = new Matrix4();
    for (let i = 0; i < n; i++) {
      this.mesh.setMatrixAt(i, m.makeTranslation(i % grid.cols, -Math.floor(i / grid.cols), 0));
    }
    this.scene.add(this.mesh);

    this.watchDeviceLoss();
    this.resize();
  }

  get backend(): Backend {
    return this.currentBackend;
  }

  /** Uploads changed cells and renders. Does not allocate. */
  draw(): void {
    if (!this.ready || this.disposed) return;
    const grid = this.grid;
    let count = grid.consumeDirty(this.dirty);
    if (this.fullRefresh) {
      count = grid.cols * grid.rows;
      for (let i = 0; i < count; i++) this.dirty[i] = i;
      this.fullRefresh = false;
    }
    if (count > 0) {
      const glyphs = this.glyphAttr.array as Float32Array;
      const fg = this.fgAttr.array as Float32Array;
      const bg = this.bgAttr.array as Float32Array;
      const atlas = this.atlas;
      for (let k = 0; k < count; k++) {
        const i = this.dirty[k]!;
        atlas.release(glyphs[i]!);
        glyphs[i] = atlas.acquire(grid.glyph[i]!);
        const f = grid.fg[i]!;
        const b = grid.bg[i]!;
        const j = i * 3;
        fg[j] = ((f >>> 16) & 255) * INV_255;
        fg[j + 1] = ((f >>> 8) & 255) * INV_255;
        fg[j + 2] = (f & 255) * INV_255;
        bg[j] = ((b >>> 16) & 255) * INV_255;
        bg[j + 1] = ((b >>> 8) & 255) * INV_255;
        bg[j + 2] = (b & 255) * INV_255;
      }
      this.glyphAttr.needsUpdate = true;
      this.fgAttr.needsUpdate = true;
      this.bgAttr.needsUpdate = true;
    }
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Fits the canvas backing store to its CSS size and the grid into it (`fitGrid`: the largest scale that fits, an
   * integer one when it keeps the set share, centred); a changed device pixel ratio rebuilds the atlas at it.
   */
  resize(): void {
    if (this.disposed) return;
    const dpr = window.devicePixelRatio || 1;
    if (dpr !== this.atlasDpr) {
      this.atlasDpr = dpr;
      void this.rebuildAtlas(dpr);
    }
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(cssW, cssH, false);
    const w = this.canvas.width;
    const h = this.canvas.height;

    const cellW = this.atlas.cellWidth;
    const cellH = this.atlas.cellHeight;
    const fit = fitGrid(w, h, this.grid.cols * cellW, this.grid.rows * cellH);
    const l = this.current;
    l.fit = fit;
    l.cellW = cellW;
    l.cellH = cellH;
    l.dpr = dpr;
    l.viewW = w;
    l.viewH = h;

    this.mesh.scale.set(cellW * fit.scale, cellH * fit.scale, 1);
    this.camera.left = -fit.offX;
    this.camera.right = w - fit.offX;
    this.camera.top = fit.offY;
    this.camera.bottom = fit.offY - h;
    this.camera.updateProjectionMatrix();
  }

  /** Where the grid is drawn, as of the last `resize` (device pixels); a copy. */
  layout(): GridLayout {
    const l = this.current;
    return { fit: { ...l.fit }, cellW: l.cellW, cellH: l.cellH, dpr: l.dpr, viewW: l.viewW, viewH: l.viewH };
  }

  /** The grid cell under a point of the page (client CSS pixels, as pointer events give them); null off the grid. */
  cellAt(clientX: number, clientY: number): { col: number; row: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const l = this.current;
    const px = ((clientX - rect.left) * l.viewW) / rect.width;
    const py = ((clientY - rect.top) * l.viewH) / rect.height;
    return cellAt(l.fit, l.cellW, l.cellH, this.grid.cols, this.grid.rows, px, py);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.atlas.texture.dispose();
    this.mesh.dispose();
  }

  private async rebuildAtlas(dpr: number): Promise<void> {
    const atlas = await buildAtlas(FONT_FAMILY, cellPxFor(dpr));
    if (this.disposed || dpr !== this.atlasDpr) {
      atlas.texture.dispose();
      return;
    }
    const old = this.atlas;
    this.atlas = atlas;
    // The cells' slots were the old atlas's: the full refresh below acquires every glyph in the new one.
    (this.glyphAttr.array as Float32Array).fill(0);
    this.atlasNode.value = atlas.texture;
    old.texture.dispose();
    this.fullRefresh = true;
    this.resize();
  }

  private watchDeviceLoss(): void {
    this.renderer.onDeviceLost = (info) => {
      if (this.disposed) return;
      console.warn(`GridRenderer: ${info.api} device lost (${info.message}); restarting on WebGL2.`);
      void this.recover();
    };
  }

  /** A canvas keeps its first context type, so recovery swaps in a fresh canvas and a WebGL2 renderer. */
  private async recover(): Promise<void> {
    this.ready = false;
    const lost = this.renderer;
    const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement;
    this.canvas.replaceWith(fresh);
    this.canvas = fresh;
    try {
      lost.dispose();
    } catch {
      // The lost device may refuse cleanup; it is being discarded either way.
    }
    try {
      const { renderer, actual } = await startRenderer(fresh, 'webgl2');
      if (this.disposed) {
        renderer.dispose();
        return;
      }
      this.renderer = renderer;
      this.currentBackend = actual;
      this.notice = 'The graphics device was lost; restarted on WebGL2.';
      this.atlas.texture.needsUpdate = true;
      this.fullRefresh = true;
      this.watchDeviceLoss();
      this.resize();
      this.ready = true;
    } catch (err) {
      this.failure = err instanceof Error ? err.message : String(err);
      this.notice = `The graphics device was lost and could not be restarted: ${this.failure}`;
      console.error(this.notice);
    }
  }
}

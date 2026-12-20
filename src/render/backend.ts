/** Pure backend selection; capability probing lives in the renderer. */

export type BackendPref = 'auto' | 'webgpu' | 'webgl2';
export type Backend = 'webgpu' | 'webgl2';

export interface BackendCaps {
  webgpu: boolean;
  webgl2: boolean;
}

export interface BackendChoice {
  backend: Backend | null;
  notice?: string;
}

const LABEL: Record<Backend, string> = { webgpu: 'WebGPU', webgl2: 'WebGL2' };

export function pickBackend(pref: BackendPref, caps: BackendCaps): BackendChoice {
  if (!caps.webgpu && !caps.webgl2) {
    return { backend: null, notice: 'Neither WebGPU nor WebGL2 is available in this browser.' };
  }
  if (pref === 'auto') return { backend: caps.webgpu ? 'webgpu' : 'webgl2' };
  if (caps[pref]) return { backend: pref };
  const other: Backend = pref === 'webgpu' ? 'webgl2' : 'webgpu';
  return { backend: other, notice: `${LABEL[pref]} is not available; using ${LABEL[other]} instead.` };
}

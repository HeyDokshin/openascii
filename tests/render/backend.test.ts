import { describe, expect, it } from 'vitest';
import { pickBackend } from '../../src/render/backend';

describe('pickBackend', () => {
  it('auto prefers WebGPU when available', () => {
    expect(pickBackend('auto', { webgpu: true, webgl2: true })).toEqual({ backend: 'webgpu' });
  });

  it('auto falls back to WebGL2 silently', () => {
    const r = pickBackend('auto', { webgpu: false, webgl2: true });
    expect(r.backend).toBe('webgl2');
    expect(r.notice).toBeUndefined();
  });

  it('forced WebGPU that is unavailable falls back to WebGL2 with a notice', () => {
    const r = pickBackend('webgpu', { webgpu: false, webgl2: true });
    expect(r.backend).toBe('webgl2');
    expect(r.notice).toMatch(/WebGPU/);
  });

  it('forced WebGL2 that is unavailable falls back to WebGPU with a notice', () => {
    const r = pickBackend('webgl2', { webgpu: true, webgl2: false });
    expect(r.backend).toBe('webgpu');
    expect(r.notice).toMatch(/WebGL2/);
  });

  it('honours an available forced backend without a notice', () => {
    expect(pickBackend('webgl2', { webgpu: true, webgl2: true })).toEqual({ backend: 'webgl2' });
    expect(pickBackend('webgpu', { webgpu: true, webgl2: true })).toEqual({ backend: 'webgpu' });
  });

  it('returns null when neither backend is available', () => {
    for (const pref of ['auto', 'webgpu', 'webgl2'] as const) {
      const r = pickBackend(pref, { webgpu: false, webgl2: false });
      expect(r.backend).toBeNull();
      expect(r.notice).toBeTruthy();
    }
  });
});

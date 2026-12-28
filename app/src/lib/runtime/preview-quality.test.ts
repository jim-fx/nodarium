import { describe, expect, it } from 'vitest';
import { previewSettings } from './preview-quality';

describe('previewSettings', () => {
  it('makes the surface of a mushroom coarser and keeps the other settings', () => {
    const settings = { 'resolution.field': 200, 'resolution.curve': 24, seed: 3 };
    expect(previewSettings(settings)).toEqual({ ...settings, 'resolution.field': 64 });
    expect(settings['resolution.field']).toBe(200);
  });

  it('has no preview for a plant or a surface that is coarse already', () => {
    expect(previewSettings({ 'resolution.curve': 24 })).toBeUndefined();
    expect(previewSettings({ 'resolution.field': 48 })).toBeUndefined();
    expect(previewSettings()).toBeUndefined();
  });
});

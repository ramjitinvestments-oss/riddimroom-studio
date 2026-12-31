import { describe, it, expect } from 'vitest';
import { analyzePixels, kindAfterReadout } from './analyze';

describe('R50 — the pixel kind is a prior, the readout decides', () => {
  it('a portrait-shaped image gets the portrait PRIOR from pixels alone', () => {
    const w = 100;
    const h = 200;
    const data = new Uint8ClampedArray(w * h * 4).fill(200);
    const a = analyzePixels(data, w, h);
    expect(a.suggestedKind).toBe('portrait');
  });

  it('certified lines or a single fact line override the portrait prior to flyer', () => {
    expect(kindAfterReadout('portrait', { certifiedCleanLines: 3, hasFactLine: false })).toBe('flyer');
    expect(kindAfterReadout('portrait', { certifiedCleanLines: 1, hasFactLine: true })).toBe('flyer');
    expect(kindAfterReadout('portrait', { certifiedCleanLines: 0, hasFactLine: false })).toBe('portrait');
    expect(kindAfterReadout('portrait', { certifiedCleanLines: 2, hasFactLine: false })).toBe('portrait');
  });

  it('evidence never demotes a logo or flyer prior', () => {
    expect(kindAfterReadout('logo', { certifiedCleanLines: 0, hasFactLine: false })).toBe('logo');
    expect(kindAfterReadout('flyer', { certifiedCleanLines: 0, hasFactLine: false })).toBe('flyer');
  });
});

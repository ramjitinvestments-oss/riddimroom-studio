import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  CAPTION_EXIT_FADE_SECONDS, CAPTION_PULSE_WINDOW_SECONDS, CAPTION_SLAM_ENTER_SECONDS,
  computeCaptionPhase, computeCaptionWordPhase, drawFrame, type FrameAssets,
} from './compositor';
import { createDefaultProject } from '../projects/persistence';
import { addItem, generateTimelineId, getTracksByType } from '../timeline/utils';
import type { CaptionTimelineItem, Project } from '../../types/timeline';

/**
 * R42 Phase C — caption motion, pinned at the compositor.
 *
 * Two layers of proof: the pure phase function (entrances per kind,
 * the universal fade-out, the third-of-cue caps), and the frame-hash
 * parity the plan demands — preview and export both render through
 * THIS drawFrame, so rendering a cue through it twice must produce
 * the identical op stream (determinism), the entrance/exit midpoints
 * must actually differ from the settled frame (the motion is real),
 * and 'off' must reproduce the pre-R42 hard-cut frame exactly.
 */

// ---------------------------------------------------------------------------
// Recording ctx (the staticLayerCache.test.ts pattern): every draw call
// and style assignment becomes a string op; the joined stream IS the
// frame for comparison purposes.
// ---------------------------------------------------------------------------

function fmt(v: unknown): string {
  if (typeof v === 'number') return String(Math.round(v * 10000) / 10000);
  return String(v);
}

const RECORDED_PROPS = [
  'globalAlpha', 'filter', 'fillStyle', 'strokeStyle', 'font', 'textAlign', 'textBaseline',
  'lineWidth', 'globalCompositeOperation', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY',
] as const;

class RecordingCtx {
  ops: string[] = [];
  private state: Record<string, unknown> = {
    globalAlpha: 1, filter: '', fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '',
    lineWidth: 1, globalCompositeOperation: 'source-over', shadowColor: '', shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
  };
  constructor() {
    for (const prop of RECORDED_PROPS) {
      Object.defineProperty(this, prop, {
        get: () => this.state[prop],
        set: (v: unknown) => {
          this.state[prop] = v;
          this.ops.push(`set ${prop}=${fmt(v)}`);
        },
      });
    }
  }
  private rec(name: string, args: unknown[]) {
    this.ops.push(`${name}(${args.map(fmt).join(',')})`);
  }
  save() { this.rec('save', []); }
  restore() { this.rec('restore', []); }
  clearRect(...a: number[]) { this.rec('clearRect', a); }
  fillRect(...a: number[]) { this.rec('fillRect', a); }
  fill() { this.rec('fill', []); }
  stroke() { this.rec('stroke', []); }
  beginPath() { this.rec('beginPath', []); }
  clip() { this.rec('clip', []); }
  arc(...a: number[]) { this.rec('arc', a); }
  rect(...a: number[]) { this.rec('rect', a); }
  roundRect(...a: number[]) { this.rec('roundRect', a); }
  fillText(t: string, ...a: number[]) { this.ops.push(`fillText(${t},${a.map(fmt).join(',')})`); }
  strokeText(t: string, ...a: number[]) { this.ops.push(`strokeText(${t},${a.map(fmt).join(',')})`); }
  translate(...a: number[]) { this.rec('translate', a); }
  rotate(...a: number[]) { this.rec('rotate', a); }
  transform(...a: number[]) { this.rec('transform', a); }
  scale(...a: number[]) { this.rec('scale', a); }
  setTransform(...a: number[]) { this.rec('setTransform', a); }
  measureText(t: string) {
    this.ops.push(`measureText(${t})`);
    return { width: t.length * 6 };
  }
  createRadialGradient(...a: number[]) {
    this.rec('createRadialGradient', a);
    return { addColorStop: (o: number, c: string) => this.ops.push(`gradStop(${fmt(o)},${c})`) };
  }
  createLinearGradient(...a: number[]) {
    this.rec('createLinearGradient', a);
    return { addColorStop: (o: number, c: string) => this.ops.push(`gradStop(${fmt(o)},${c})`) };
  }
  drawImage(_src: unknown, ...rest: number[]) { this.rec('drawImage', rest); }
}

function frameOps(project: Project, t: number): string[] {
  const ctx = new RecordingCtx();
  drawFrame(ctx as unknown as CanvasRenderingContext2D, project, t, {} as FrameAssets);
  return ctx.ops;
}

function captionProject(overrides: Partial<CaptionTimelineItem> = {}): Project {
  let p = createDefaultProject('CaptionMotion');
  const track = getTracksByType(p, 'caption')[0];
  const item: CaptionTimelineItem = {
    id: generateTimelineId('item'),
    type: 'caption',
    trackId: track.id,
    startTime: 0,
    endTime: 3,
    zIndex: 5,
    visible: true,
    words: [{ text: 'Hello', start: 0, end: 3 }],
    captionStyleId: 'classic',
    source: 'manual',
    editable: true,
    ...overrides,
  };
  p = addItem(p, item);
  return p;
}

describe('computeCaptionPhase — the pure cue phase function', () => {
  it('mid-cue is the identity for every kind (a settled cue renders as it always did)', () => {
    for (const kind of ['fade', 'pop', 'rise'] as const) {
      expect(computeCaptionPhase(kind, 1.5, 1.5, 3, 30)).toEqual({ opacityMul: 1, scaleMul: 1, offsetYPx: 0 });
    }
  });

  it('fade ramps opacity in over the catalog fade duration and out over the universal exit', () => {
    expect(computeCaptionPhase('fade', 0, 3, 3, 30).opacityMul).toBe(0);
    expect(computeCaptionPhase('fade', 0.225, 2.775, 3, 30).opacityMul).toBeCloseTo(0.875, 3); // easeOutCubic(0.5)
    expect(computeCaptionPhase('fade', 2.9, CAPTION_EXIT_FADE_SECONDS, 3, 30).opacityMul).toBe(1);
    expect(computeCaptionPhase('fade', 2.9, 0, 3, 30).opacityMul).toBe(0);
    expect(computeCaptionPhase('fade', 2.875, 0.125, 3, 30).opacityMul).toBeCloseTo(0.875, 3);
  });

  it('pop scales from the 0.85 floor through the easeOutBack overshoot, settling at 1', () => {
    expect(computeCaptionPhase('pop', 0, 3, 3, 30).scaleMul).toBeCloseTo(0.85, 3);
    const mid = computeCaptionPhase('pop', 0.175, 2.825, 3, 30).scaleMul; // half of the 0.35s pop entrance
    expect(mid).toBeGreaterThan(1); // the overshoot
    expect(computeCaptionPhase('pop', 1.5, 1.5, 3, 30).scaleMul).toBe(1);
  });

  it('rise starts a full rise-distance below and lands at 0', () => {
    expect(computeCaptionPhase('rise', 0, 3, 3, 30).offsetYPx).toBe(30);
    expect(computeCaptionPhase('rise', 0.2, 2.8, 3, 30).offsetYPx).toBeCloseTo(30 * (1 - 0.875), 2);
    expect(computeCaptionPhase('rise', 1.5, 1.5, 3, 30).offsetYPx).toBe(0);
  });

  it('phases cap at a third of the cue on short cues (never all entrance or all exit)', () => {
    // A 0.3s cue: entrance must be 0.1s, not the 0.45s catalog fade.
    expect(computeCaptionPhase('fade', 0.05, 0.25, 0.3, 30).opacityMul).toBeCloseTo(0.875, 3);
    // And the exit likewise: at 0.05s left on a 0.3s cue the fade is at its midpoint.
    expect(computeCaptionPhase('fade', 0.25, 0.05, 0.3, 30).opacityMul).toBeCloseTo(0.875, 3);
  });
});

describe('R53 Kinetic Type v2 — slam / stack / pulse phases', () => {
  const peakScale = (kind: 'pop' | 'slam', dur: number) => {
    let peak = 0;
    for (let t = 0; t <= dur; t += 0.005) peak = Math.max(peak, computeCaptionPhase(kind, t, 3 - t, 3, 30).scaleMul);
    return peak;
  };

  it("slam's block overshoot peaks higher than pop's and settles within ~0.22s", () => {
    expect(peakScale('slam', CAPTION_SLAM_ENTER_SECONDS)).toBeGreaterThan(peakScale('pop', 0.35));
    expect(computeCaptionPhase('slam', CAPTION_SLAM_ENTER_SECONDS, 3 - CAPTION_SLAM_ENTER_SECONDS, 3, 30).scaleMul).toBe(1);
    expect(computeCaptionPhase('slam', 1.5, 1.5, 3, 30)).toEqual({ opacityMul: 1, scaleMul: 1, offsetYPx: 0 });
  });

  it("stack's block entrance is a plain fade — no scale, no offset", () => {
    const mid = computeCaptionPhase('stack', 0.225, 2.775, 3, 30);
    expect(mid.scaleMul).toBe(1);
    expect(mid.offsetYPx).toBe(0);
    expect(mid.opacityMul).toBeCloseTo(0.875, 3); // same easeOutCubic midpoint as fade
    expect(computeCaptionPhase('stack', 1.5, 1.5, 3, 30)).toEqual({ opacityMul: 1, scaleMul: 1, offsetYPx: 0 });
  });

  it('pulse enters as pop, heartbeats once when the last word lands, then rests', () => {
    // Entrance = pop's curve.
    expect(computeCaptionPhase('pulse', 0.175, 2.825, 3, 30).scaleMul).toBeCloseTo(
      computeCaptionPhase('pop', 0.175, 2.825, 3, 30).scaleMul, 6);
    const start = 1.2; // last word lands at 1.2s into a 3s cue
    expect(computeCaptionPhase('pulse', start - 0.01, 3 - (start - 0.01), 3, 30, start).scaleMul).toBe(1);
    expect(computeCaptionPhase('pulse', start, 3 - start, 3, 30, start).scaleMul).toBe(1);
    // Peak of the lub-dub: +6% at ⅛ through the window.
    const peakT = start + CAPTION_PULSE_WINDOW_SECONDS * 0.125;
    expect(computeCaptionPhase('pulse', peakT, 3 - peakT, 3, 30, start).scaleMul).toBeCloseTo(1.06, 3);
    // The second bump is smaller (one heartbeat, decaying) and after
    // the window the block rests at exactly 1 for good.
    let maxAfterPeak = 0;
    for (let t = peakT + 0.01; t < start + CAPTION_PULSE_WINDOW_SECONDS; t += 0.005) {
      maxAfterPeak = Math.max(maxAfterPeak, computeCaptionPhase('pulse', t, 3 - t, 3, 30, start).scaleMul);
    }
    expect(maxAfterPeak).toBeLessThan(1.06);
    expect(computeCaptionPhase('pulse', start + CAPTION_PULSE_WINDOW_SECONDS, 3 - (start + CAPTION_PULSE_WINDOW_SECONDS), 3, 30, start).scaleMul).toBe(1);
    expect(computeCaptionPhase('pulse', 2.9, 0.1, 3, 30, start).scaleMul).toBe(1);
    // No word timings → the pulse falls back to 55% of the cue.
    const fb = 3 * 0.55 + CAPTION_PULSE_WINDOW_SECONDS * 0.125;
    expect(computeCaptionPhase('pulse', fb, 3 - fb, 3, 30).scaleMul).toBeCloseTo(1.06, 3);
    // Deterministic at a fixed t.
    expect(computeCaptionPhase('pulse', peakT, 3 - peakT, 3, 30, start))
      .toEqual(computeCaptionPhase('pulse', peakT, 3 - peakT, 3, 30, start));
  });

  it('slam words are invisible before their start, then land with overshoot + alternating rotation', () => {
    expect(computeCaptionWordPhase('slam', 1.5, 1.49, 0).visible).toBe(false);
    expect(computeCaptionWordPhase('slam', 1.5, 0, 0).visible).toBe(false);
    const land0 = computeCaptionWordPhase('slam', 1.5, 1.5 + 0.125, 0); // halfway through the 0.25s window
    expect(land0.visible).toBe(true);
    expect(land0.scale).toBeGreaterThan(1); // overshoot
    expect(land0.rotationDeg).toBeCloseTo(1, 3); // +2° decaying
    expect(computeCaptionWordPhase('slam', 1.5, 1.5 + 0.125, 1).rotationDeg).toBeCloseTo(-1, 3);
    expect(computeCaptionWordPhase('slam', 1.5, 1.5 + 0.125, 2).rotationDeg).toBe(0);
    expect(computeCaptionWordPhase('slam', 1.5, 1.5 + 0.25, 0)).toEqual(
      { visible: true, scale: 1, rotationDeg: 0, offsetYEm: 0, opacity: 1 });
  });

  it('stack words are invisible before their start, then rise 0.35em while fading in', () => {
    expect(computeCaptionWordPhase('stack', 1, 0.99, 0).visible).toBe(false);
    const mid = computeCaptionWordPhase('stack', 1, 1.125, 0); // halfway: easeOutCubic(0.5)=0.875
    expect(mid.visible).toBe(true);
    expect(mid.opacity).toBeCloseTo(0.875, 3);
    expect(mid.offsetYEm).toBeCloseTo(0.35 * (1 - 0.875), 3);
    expect(mid.scale).toBe(1);
    expect(computeCaptionWordPhase('stack', 1, 1.25, 0)).toEqual(
      { visible: true, scale: 1, rotationDeg: 0, offsetYEm: 0, opacity: 1 });
  });

  it('the word phase is the identity for every pre-R53 kind (their rendering is untouched)', () => {
    for (const kind of ['fade', 'pop', 'rise', 'pulse'] as const) {
      expect(computeCaptionWordPhase(kind, 1, 0.5, 0)).toEqual(
        { visible: true, scale: 1, rotationDeg: 0, offsetYEm: 0, opacity: 1 });
      expect(computeCaptionWordPhase(kind, 1, 1.1, 2)).toEqual(
        { visible: true, scale: 1, rotationDeg: 0, offsetYEm: 0, opacity: 1 });
    }
  });

  it('frame level: a slam cue draws words one by one — the second word is absent before its start', () => {
    const words = [
      { text: 'ONE', start: 0, end: 1.5 },
      { text: 'NIGHT', start: 1.5, end: 3 },
    ];
    const slam = captionProject({ animation: 'slam', words });
    const early = frameOps(slam, 0.6).filter((op) => op.startsWith('fillText('));
    expect(early.some((op) => op.includes('ONE'))).toBe(true);
    expect(early.some((op) => op.includes('NIGHT'))).toBe(false);
    const later = frameOps(slam, 1.7).filter((op) => op.startsWith('fillText('));
    expect(later.some((op) => op.includes('NIGHT'))).toBe(true);
    // Deterministic — the same frame renders identically twice.
    expect(frameOps(slam, 1.6).join('\n')).toBe(frameOps(slam, 1.6).join('\n'));
    // A stack cue hides its un-landed words the same way.
    const stack = captionProject({ animation: 'stack', words });
    const stackEarly = frameOps(stack, 0.6).filter((op) => op.startsWith('fillText('));
    expect(stackEarly.some((op) => op.includes('NIGHT'))).toBe(false);
  });
});

describe('R55 — the enterSeconds cap (readability law rule 4)', () => {
  it('without a cap, a pulse cue is still fading in at 0.15s (the R54 defect)', () => {
    // Pop's catalog entrance is 0.35s: at 0.15s the block is at ~81%.
    expect(computeCaptionPhase('pulse', 0.15, 2.85, 3, 30).opacityMul).toBeLessThan(1);
    expect(computeCaptionPhase('fade', 0.15, 2.85, 3, 30).opacityMul).toBeLessThan(1);
  });

  it('with the 0.15s cap the block is at full opacity by 0.15s, for every kind', () => {
    for (const kind of ['fade', 'pop', 'rise', 'slam', 'stack', 'pulse'] as const) {
      expect(computeCaptionPhase(kind, 0.15, 2.85, 3, 30, undefined, 0.15).opacityMul).toBe(1);
      expect(computeCaptionPhase(kind, 0.3, 2.7, 3, 30, undefined, 0.15).opacityMul).toBe(1);
    }
  });

  it('the cap does not touch the exit fade or the pulse heartbeat', () => {
    // Exit still fades over the universal window.
    expect(computeCaptionPhase('pulse', 2.9, 0, 3, 30, undefined, 0.15).opacityMul).toBe(0);
    // The heartbeat still peaks at +6% once the last word has landed
    // (it is scale-only emphasis AFTER full visibility).
    const start = 1.2;
    const peakT = start + CAPTION_PULSE_WINDOW_SECONDS * 0.125;
    expect(computeCaptionPhase('pulse', peakT, 3 - peakT, 3, 30, start, 0.15).scaleMul).toBeCloseTo(1.06, 3);
    expect(computeCaptionPhase('pulse', peakT, 3 - peakT, 3, 30, start, 0.15).opacityMul).toBe(1);
  });

  it('an item carrying enterSeconds renders it through drawFrame (no alpha op at 0.15s)', () => {
    const capped = captionProject({ animation: 'pulse', enterSeconds: 0.15 });
    const atCap = frameOps(capped, 0.15).filter((op) => op.startsWith('set globalAlpha'));
    expect(atCap).toEqual([]);
    const uncapped = captionProject({ animation: 'pulse' });
    const atSame = frameOps(uncapped, 0.15).filter((op) => op.startsWith('set globalAlpha'));
    expect(atSame.length).toBeGreaterThan(0);
  });
});

describe('frame parity — preview drawFrame IS export drawFrame', () => {
  it('both export renderers call the shared drawFrame (the parity premise)', () => {
    const root = resolve(__dirname, '../../..');
    for (const file of ['src/lib/export/mediabunnyExporter.ts', 'src/lib/export/canvas2dRenderer.ts']) {
      expect(readFileSync(resolve(root, file), 'utf8')).toContain('drawFrame(');
    }
  });

  it('the same frame renders the identical op stream twice (deterministic — preview = export)', () => {
    const p = captionProject(); // classic → fade
    expect(frameOps(p, 0.225).join('\n')).toBe(frameOps(p, 0.225).join('\n'));
    expect(frameOps(p, 2.875).join('\n')).toBe(frameOps(p, 2.875).join('\n'));
  });

  it('entrance and exit midpoints carry the fade; the settled frame carries no globalAlpha at all', () => {
    const p = captionProject();
    const entrance = frameOps(p, 0.225);
    const exit = frameOps(p, 2.875);
    const settled = frameOps(p, 1.5);
    expect(entrance.some((op) => op.startsWith('set globalAlpha=0.875'))).toBe(true);
    expect(exit.some((op) => op.startsWith('set globalAlpha=0.875'))).toBe(true);
    expect(settled.some((op) => op.startsWith('set globalAlpha'))).toBe(false);
    // And the motion is REAL: moving frames differ from the settled frame.
    expect(entrance.join('\n')).not.toBe(settled.join('\n'));
    expect(exit.join('\n')).not.toBe(settled.join('\n'));
  });

  it('pop and rise move the block: a scale op for pop, a downward translate for rise', () => {
    const pop = frameOps(captionProject({ captionStyleId: 'viral' }), 0.175);
    expect(pop.some((op) => op.startsWith('scale('))).toBe(true);
    const rise = frameOps(captionProject({ captionStyleId: 'minimal-box' }), 0.2);
    const translateWithY = rise.filter((op) => op.startsWith('translate(')).map((op) => op);
    expect(translateWithY.some((op) => /,([1-9][0-9.]*|0\.[0-9]*[1-9][0-9.]*)\)$/.test(op))).toBe(true);
  });

  it("'off' reproduces the pre-R42 hard cut exactly: no motion ops, entrance frame = settled frame", () => {
    const off = captionProject({ animation: 'off' });
    const atEntrance = frameOps(off, 0.225);
    const settled = frameOps(off, 1.5);
    expect(atEntrance.some((op) => op.startsWith('set globalAlpha'))).toBe(false);
    expect(atEntrance.join('\n')).toBe(settled.join('\n'));
    // …and the new engine's settled frame equals the off frame (identity mid-cue).
    expect(frameOps(captionProject(), 1.5).join('\n')).toBe(settled.join('\n'));
  });

  it('an item-level override beats the style inside the real render', () => {
    // classic is a fade style; forcing pop must produce the scale op.
    const forced = frameOps(captionProject({ animation: 'pop' }), 0.175);
    expect(forced.some((op) => op.startsWith('scale('))).toBe(true);
  });
});

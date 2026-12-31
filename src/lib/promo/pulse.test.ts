import { describe, it, expect } from 'vitest';
import {
  SYNTHETIC_PULSE_BPM, beatTime, densityBeatsAt, eventStream, firstEventAtOrAfter,
  phaseAt, pickEvents, pulseFromBeatGrid, snapDown, snapNearest, snapUp,
  syntheticPulse, syntheticPulseForSkin,
} from './pulse';

describe('pulseFromBeatGrid', () => {
  it('returns null for a dead grid', () => {
    expect(pulseFromBeatGrid({ bpm: 0, beats: [0.5] }, 0, 12)).toBeNull();
    expect(pulseFromBeatGrid({ bpm: -3, beats: [0.5] }, 0, 12)).toBeNull();
    expect(pulseFromBeatGrid({ bpm: 120, beats: [] }, 0, 12)).toBeNull();
  });

  it('shifts beats by the hook offset and reduces the phase into (-period, 0]', () => {
    // 120 BPM → period 0.5. First beat 2.3, offset 0.1 → shifted 2.2 → phase -0.3.
    const p = pulseFromBeatGrid({ bpm: 120, beats: [2.3, 2.8, 3.3] }, 0.1, 4)!;
    expect(p).toBeTruthy();
    expect(p.synthetic).toBe(false);
    expect(p.period).toBeCloseTo(0.5, 9);
    expect(p.phase).toBeCloseTo(-0.3, 9);
    expect(p.phase).toBeGreaterThan(-p.period);
    expect(p.phase).toBeLessThanOrEqual(0);
    // Grid beats inside [0, 4]: 0.2, 0.7, ..., 3.7
    expect(p.beats[0]).toBeCloseTo(0.2, 3);
    expect(p.beats[p.beats.length - 1]).toBeCloseTo(3.7, 3);
    expect(p.beats.length).toBe(8);
    for (let i = 1; i < p.beats.length; i++) expect(p.beats[i]).toBeGreaterThan(p.beats[i - 1]);
  });

  it('a first beat exactly on a beat boundary gives phase 0', () => {
    const p = pulseFromBeatGrid({ bpm: 100, beats: [1.2, 1.8] }, 0, 3)!;
    expect(p.phase).toBe(0);
    expect(p.beats[0]).toBe(0);
  });

  it('a negative shifted first beat still lands in (-period, 0]', () => {
    const p = pulseFromBeatGrid({ bpm: 120, beats: [0.4] }, 1, 2)!;
    // shifted -0.6 → modulo 0.5 → phase -0.1 (grid: 0.4, 0.9, ...)
    expect(p.phase).toBeCloseTo(-0.1, 9);
    expect(p.beats[0]).toBeCloseTo(0.4, 3);
  });
});

describe('synthetic pulses', () => {
  it('syntheticPulse has phase 0, synthetic flag, and a full grid', () => {
    const p = syntheticPulse(120, 2);
    expect(p.phase).toBe(0);
    expect(p.synthetic).toBe(true);
    expect(p.beats).toEqual([0, 0.5, 1, 1.5, 2]);
  });

  it('skin BPMs match the plan targets', () => {
    expect(SYNTHETIC_PULSE_BPM).toEqual({
      'dancehall-raw': 104, 'soca-shine': 116, 'gospel-light': 92, 'corporate-clean': 100,
    });
    expect(syntheticPulseForSkin('soca-shine', 10).bpm).toBe(116);
    expect(syntheticPulseForSkin('gospel-light', 10).bpm).toBe(92);
    expect(syntheticPulseForSkin('unknown-skin', 10).bpm).toBe(100);
  });

  it('beatTime walks the grid from the phase', () => {
    const p = syntheticPulse(120, 10);
    expect(beatTime(p, 0)).toBe(0);
    expect(beatTime(p, 3)).toBeCloseTo(1.5, 9);
    const q = pulseFromBeatGrid({ bpm: 120, beats: [2.3] }, 0.1, 10)!;
    expect(beatTime(q, 1)).toBeCloseTo(0.2, 9);
  });
});

describe('snapping', () => {
  const p = syntheticPulse(120, 10); // beats every 0.5 from 0
  it('snapUp / snapDown / snapNearest find grid times', () => {
    expect(snapUp(p, 0.6)).toBe(1);
    expect(snapDown(p, 0.6)).toBe(0.5);
    expect(snapNearest(p, 0.6)).toBe(0.5);
    expect(snapNearest(p, 0.9)).toBe(1);
    expect(snapUp(p, 0.5)).toBe(0.5);
    expect(snapDown(p, 0.5)).toBe(0.5);
  });

  it('snaps honour the 0.001 epsilon', () => {
    expect(snapUp(p, 0.5005)).toBe(0.5);
    expect(snapDown(p, 0.4995)).toBe(0.5);
  });

  it('snaps clamp into [0, duration]', () => {
    expect(snapUp(p, 99)).toBe(10);
    expect(snapDown(p, -5)).toBe(0);
    expect(snapNearest(p, 99)).toBe(10);
    expect(snapUp(p, -5)).toBe(0);
  });
});

describe('energy curve', () => {
  const p = syntheticPulse(120, 10);
  it('phase boundaries: tease <0.20, build <0.55, peak <0.80, else land', () => {
    expect(phaseAt(p, 0)).toBe('tease');
    expect(phaseAt(p, 1.99)).toBe('tease');
    expect(phaseAt(p, 2)).toBe('build');
    expect(phaseAt(p, 5.49)).toBe('build');
    expect(phaseAt(p, 5.5)).toBe('peak');
    expect(phaseAt(p, 7.99)).toBe('peak');
    expect(phaseAt(p, 8)).toBe('land');
    expect(phaseAt(p, 10)).toBe('land');
  });

  it('density: tease and land every 2 beats, build and peak every beat', () => {
    expect(densityBeatsAt(p, 1)).toBe(2);
    expect(densityBeatsAt(p, 3)).toBe(1);
    expect(densityBeatsAt(p, 6)).toBe(1);
    expect(densityBeatsAt(p, 9)).toBe(2);
  });

  it('eventStream thins in the tease and tightens in the build', () => {
    const events = eventStream(p, 0, 6);
    // tease (t<2): 0, 1, 2 (2 beats apart); build: every 0.5 from 2.5
    expect(events.slice(0, 3)).toEqual([0, 1, 2]);
    expect(events).toContain(2.5);
    expect(events).toContain(3);
    expect(events[events.length - 1]).toBeLessThanOrEqual(6.001);
    for (let i = 1; i < events.length; i++) expect(events[i]).toBeGreaterThan(events[i - 1]);
  });

  it('firstEventAtOrAfter returns the next stream event', () => {
    expect(firstEventAtOrAfter(p, 0.2)).toBe(0.5);
    expect(firstEventAtOrAfter(p, 0)).toBe(0);
    expect(firstEventAtOrAfter(p, 2.1)).toBe(2.5);
  });
});

describe('pickEvents', () => {
  const p = syntheticPulse(120, 20);
  it('spreads picks across the window and keeps both endpoints', () => {
    const picked = pickEvents(p, 0, 10, 4);
    expect(picked.length).toBe(4);
    expect(picked[0]).toBe(0);
    const candidates = eventStream(p, 0, 10);
    expect(picked[picked.length - 1]).toBe(candidates[candidates.length - 1]);
    for (let i = 1; i < picked.length; i++) expect(picked[i]).toBeGreaterThan(picked[i - 1]);
  });

  it('spreads picks over TIME on a dense grid — no inherited tease hole (R53)', () => {
    // 120 BPM, 15 s map, window [0, 9]: the thinned stream opens with
    // 1 s-spaced tease events; index-quantile picks used to land the
    // second slice at 3 s. Time-weighted picks keep every gap ≤ 2 s.
    const p15 = syntheticPulse(120, 15);
    const picked = pickEvents(p15, 0, 9, 7);
    expect(picked).toEqual([0, 2, 3, 4.5, 6, 7.5, 9]);
    for (let i = 1; i < picked.length; i++) {
      expect(picked[i] - picked[i - 1]).toBeLessThanOrEqual(2);
    }
  });

  it('count 1 picks the grid time nearest the window end', () => {
    expect(pickEvents(p, 0, 10.2, 1)).toEqual([snapNearest(p, 10.2)]);
  });

  it('falls back to grid beats, then even spacing, when the stream is too thin', () => {
    // Tiny window: stream/grid may hold <3 candidates near the very end.
    const few = pickEvents(p, 19.9, 20, 3);
    expect(few.length).toBe(3);
    expect(few[0]).toBeCloseTo(19.9, 3);
    expect(few[2]).toBeCloseTo(20, 3);
  });

  it('returns all candidates when there are fewer than count', () => {
    const picked = pickEvents(p, 0, 0.4, 5);
    // Stream has just [0]; grid beats in window [0]; even spacing fills to 5.
    expect(picked.length).toBe(5);
    expect(picked[0]).toBe(0);
    expect(picked[picked.length - 1]).toBeCloseTo(0.4, 3);
  });
});

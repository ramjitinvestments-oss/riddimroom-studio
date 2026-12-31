/**
 * Pulse Director — one beat grid runs the whole promo.
 *
 * Every promo event (slice landings, hook words, countdown steps,
 * photo cuts, CTA hits) used to be placed by its own fixed fraction
 * of the duration, so the pieces never agreed on a tempo and a
 * silent promo drifted like a slideshow. A PulseMap is the single
 * grid they all land on instead: either the real beat grid of the
 * user's track (shifted by the hook offset) or, when there is no
 * track, a synthetic grid at the skin's target BPM — the film cuts
 * rhythmically even muted.
 *
 * Placement follows an energy curve over the project's duration
 * (tease → build → peak → land) instead of fixed clock fractions:
 * events are sparse in the tease (every 2 beats), land on every
 * beat through the build and peak, and space out again for the
 * landing hold. All functions are pure and deterministic.
 */

export type PulsePhase = 'tease' | 'build' | 'peak' | 'land';

export interface PulseMap {
  bpm: number;
  /** Seconds per beat = 60 / bpm. */
  period: number;
  /** Project-time of beat index 0; in (-period, 0]. */
  phase: number;
  duration: number;
  synthetic: boolean;
  /** Every grid time inside [0, duration], ascending, 3-decimal rounded. */
  beats: number[];
}

const EPS = 0.001;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function gridBeats(phase: number, period: number, duration: number): number[] {
  const beats: number[] = [];
  if (period <= 0) return beats;
  for (let k = 0; ; k++) {
    const t = phase + k * period;
    if (t > duration + EPS) break;
    const r = round3(t);
    if (r >= 0) beats.push(r);
  }
  return beats;
}

export function pulseFromBeatGrid(
  grid: { bpm: number; beats: number[] },
  offsetSeconds: number,
  duration: number,
): PulseMap | null {
  if (!grid || grid.bpm <= 0 || !grid.beats || grid.beats.length === 0) return null;
  const period = 60 / grid.bpm;
  const shifted = grid.beats.map((b) => b - offsetSeconds);
  // Reduce the first shifted beat modulo the period into (-period, 0].
  let r = ((shifted[0] % period) + period) % period;
  const phase = r === 0 ? 0 : r - period;
  return {
    bpm: grid.bpm,
    period,
    phase,
    duration,
    synthetic: false,
    beats: gridBeats(phase, period, duration),
  };
}

export const SYNTHETIC_PULSE_BPM: Record<string, number> = {
  'dancehall-raw': 104,
  'soca-shine': 116,
  'gospel-light': 92,
  'corporate-clean': 100,
};

export function syntheticPulse(bpm: number, duration: number): PulseMap {
  const period = 60 / bpm;
  return {
    bpm,
    period,
    phase: 0,
    duration,
    synthetic: true,
    beats: gridBeats(0, period, duration),
  };
}

export function syntheticPulseForSkin(skinId: string, duration: number): PulseMap {
  return syntheticPulse(SYNTHETIC_PULSE_BPM[skinId] ?? 100, duration);
}

export function beatTime(p: PulseMap, k: number): number {
  return p.phase + k * p.period;
}

function clampToDuration(p: PulseMap, t: number): number {
  return Math.min(p.duration, Math.max(0, t));
}

export function snapUp(p: PulseMap, t: number): number {
  const k = Math.ceil((t - EPS - p.phase) / p.period - 1e-9);
  return clampToDuration(p, round3(beatTime(p, k)));
}

export function snapDown(p: PulseMap, t: number): number {
  const k = Math.floor((t + EPS - p.phase) / p.period + 1e-9);
  return clampToDuration(p, round3(beatTime(p, k)));
}

export function snapNearest(p: PulseMap, t: number): number {
  const up = snapUp(p, t);
  const down = snapDown(p, t);
  // Tie goes up (the next beat), matching round-half-up elsewhere.
  return t - down < up - t ? down : up;
}

export function phaseAt(p: PulseMap, t: number): PulsePhase {
  const f = p.duration > 0 ? t / p.duration : 0;
  if (f < 0.2) return 'tease';
  if (f < 0.55) return 'build';
  if (f < 0.8) return 'peak';
  return 'land';
}

export function densityBeatsAt(p: PulseMap, t: number): number {
  const phase = phaseAt(p, t);
  return phase === 'tease' || phase === 'land' ? 2 : 1;
}

export function eventStream(p: PulseMap, from: number, to: number): number[] {
  const out: number[] = [];
  let t = snapUp(p, from);
  if (t > to + EPS) return out;
  while (t <= to + EPS) {
    out.push(round3(t));
    const next = round3(t + densityBeatsAt(p, t) * p.period);
    if (next <= t) break;
    t = next;
  }
  return out;
}

export function firstEventAtOrAfter(p: PulseMap, t: number): number {
  return eventStream(p, t, p.duration)[0] ?? snapUp(p, t);
}

export function pickEvents(p: PulseMap, from: number, to: number, count: number): number[] {
  if (count < 1) return [];
  let candidates = eventStream(p, from, to);
  if (candidates.length < count) {
    candidates = p.beats.filter((b) => b >= from - EPS && b <= to + EPS);
  }
  if (candidates.length < count) {
    if (count === 1) {
      candidates = [round3(from)];
    } else {
      candidates = Array.from({ length: count }, (_, i) => round3(from + (i * (to - from)) / (count - 1)));
    }
  }
  if (candidates.length <= count) return candidates;
  if (count === 1) return [snapNearest(p, to)];
  // Time-weighted quantile picks: each candidate "covers" the time
  // since the previous one, and picks are spread evenly over that
  // covered time — so landings follow the energy curve's density
  // without inheriting its thinning as holes. (Index-quantile picks
  // over the thinned stream left a 3 s gap before the second landing
  // on a dense 120 BPM grid — R53 verification finding.)
  const cum: number[] = [];
  let acc = 0;
  for (let i = 0; i < candidates.length; i++) {
    acc += i === 0 ? p.period : candidates[i] - candidates[i - 1];
    cum.push(acc);
  }
  const total = acc;
  const picked: number[] = [];
  let start = 0;
  for (let j = 0; j < count; j++) {
    const target = (total * j) / (count - 1);
    const maxIdx = candidates.length - 1 - (count - 1 - j);
    let idx = start;
    while (idx < maxIdx && cum[idx] < target - 1e-9) idx++;
    picked.push(candidates[idx]);
    start = idx + 1;
  }
  return picked;
}

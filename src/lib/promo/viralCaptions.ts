import { addItem, generateTimelineId, getTracksByType } from '../timeline/utils';
import { CAPTION_GAP_SECONDS, serializeCaptionWindows } from '../captions/timing';
import { getCaptionStyle, resolveCaptionFontPx } from '../captions/styles';
import type { CaptionTimelineItem, CaptionWordTiming, ImageTimelineItem, Project, TextTimelineItem } from '../../types/timeline';

/**
 * Viral Words (R17) — the promo's kinetic lines become word-by-word
 * animated captions: every field line (hook, sub, CTA) that a recipe
 * staged as a text item is converted into a caption item whose words
 * are timed to the track's beat grid, rendered by the compositor's
 * karaoke path (gold active word + the word-pop punch). Lines the
 * recipes animate as pure design (countdown numbers, versus cards)
 * are not field text and stay exactly as designed.
 *
 * Timing rule: word starts snap to beats inside the line's window;
 * when beats are scarce the words spread evenly across the beats
 * that exist; with no beats at all they split the window evenly.
 * A word's end is the next word's start; the last word holds to the
 * window's end.
 */

export const VIRAL_CAPTION_STYLE_ID = 'viral-gold-pop';

function normalize(text: string): string {
  return text.trim().toUpperCase().replace(/\s+/g, ' ');
}

export function wordTimingsForLine(text: string, duration: number, beatsInWindow: number[]): CaptionWordTiming[] {
  // Pure-punctuation tokens ("-" in "SAT - DEC 20") are not words —
  // a dash must never pop as its own caption beat.
  const raw = text.trim().split(/\s+/).filter(Boolean);
  const words = raw.filter((w) => /[A-Za-z0-9]/.test(w));
  const tokens = words.length > 0 ? words : raw;
  if (tokens.length === 0 || duration <= 0) return [];
  const beats = beatsInWindow.filter((b) => b >= 0 && b < duration).sort((a, b) => a - b);
  const starts: number[] = [];
  if (beats.length >= tokens.length) {
    // Enough beats: words fire on the first beats in quick
    // succession and the last word HOLDS to the window's end —
    // stretched-out word gaps are what make captions feel asleep.
    for (let i = 0; i < tokens.length; i++) starts.push(beats[i]);
  } else if (beats.length >= 2) {
    // Map each word across the beat span by index fraction — words
    // land exactly on beats when the counts match and stretch
    // musically when they don't.
    for (let i = 0; i < tokens.length; i++) {
      const frac = tokens.length === 1 ? 0 : i / (tokens.length - 1);
      const pos = frac * (beats.length - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(beats.length - 1, lo + 1);
      starts.push(beats[lo] + (beats[hi] - beats[lo]) * (pos - lo));
    }
  } else if (beats.length === 1) {
    for (let i = 0; i < tokens.length; i++) starts.push(beats[0] + ((duration - beats[0]) * i) / tokens.length);
  } else {
    for (let i = 0; i < tokens.length; i++) starts.push((duration * i) / tokens.length);
  }
  // Clamp after rounding: a raw-float duration like
  // 0.5999999999999996 rounds UP to 0.6, so an unclamped last word
  // would end past the cue it was timed inside. A generator must
  // never emit a timing outside the window it was given — the last
  // word's end is min(rounded duration, duration) and every start
  // stays strictly inside the cue.
  const cueEnd = Math.min(+duration.toFixed(3), duration);
  const clampedStarts = starts.map((s) => {
    const rounded = +s.toFixed(3);
    return rounded < duration ? rounded : Math.max(0, +(duration - 0.001).toFixed(3));
  });
  return tokens.map((w, i) => ({
    text: w,
    start: clampedStarts[i],
    end: i + 1 < tokens.length ? clampedStarts[i + 1] : cueEnd,
  }));
}

interface ArtBandPx {
  top: number;
  bottom: number;
}

const clampNum = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * R51 — the artwork band (px) in force during a cue's window: the
 * largest full-strength image item active then (the assembled art
 * in the build phase, the card in the finale). Blurred backdrop
 * fills never count — they are not the picture. Falls back to the
 * largest image item of any strength (a dimmed stage, e.g.
 * Countdown's) when nothing full-strength is active.
 */
function artBandForWindow(project: Project, start: number, end: number): ArtBandPx | null {
  const W = project.canvasWidth;
  const H = project.canvasHeight;
  let best: { area: number; top: number; bottom: number } | null = null;
  let bestAny: { area: number; top: number; bottom: number } | null = null;
  for (const it of project.items) {
    if (it.type !== 'image' || it.backdropBlur) continue;
    if (it.startTime >= end || it.endTime <= start) continue;
    const asset = project.mediaAssets[it.mediaAssetId];
    if (!asset || !asset.width || !asset.height) continue;
    const w = (it.scale || 1) * W * 0.25;
    const h = (w * asset.height) / asset.width;
    const cy = ((it.position?.y ?? 50) / 100) * H;
    const cand = { area: w * h, top: cy - h / 2, bottom: cy + h / 2 };
    if (!bestAny || cand.area > bestAny.area) bestAny = cand;
    if ((it.opacity ?? 1) >= 0.9 && (!best || cand.area > best.area)) best = cand;
  }
  return best ?? bestAny;
}

/** Rough wrapped-line count at a given font size (average glyph
    advance ≈ 0.52em for the caption faces) — used only to keep a
    cue's block inside its letterbox band, never for layout. */
function estimateCaptionLines(text: string, fontPx: number, canvasWidth: number): number {
  const tokens = text
    .trim()
    .toUpperCase()
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w));
  if (tokens.length === 0) return 1;
  const maxW = canvasWidth * 0.86;
  const charW = fontPx * 0.52;
  const spaceW = fontPx * 0.3;
  let lines = 1;
  let cur = 0;
  for (const w of tokens) {
    const ww = Math.min(maxW, w.length * charW);
    if (cur > 0 && cur + spaceW + ww > maxW) {
      lines += 1;
      cur = ww;
    } else {
      cur = cur === 0 ? ww : cur + spaceW + ww;
    }
  }
  return Math.min(3, lines);
}

/**
 * R51 — where a converted cue may sit. Before R51 the conversion
 * dropped the recipe's staged position and every cue defaulted to
 * the bottom safe-area anchor (0.82 of frame height), its block
 * growing upward over the artwork — for a fit flyer that is
 * exactly where the flyer prints its date, venue and ticket lines,
 * so the captions doubled the printed words on top of them.
 *
 * Now the cue keeps its staged zone (top-staged lines stay top,
 * bottom-staged stay bottom) and its anchor is pinned inside the
 * clear letterbox band beside the artwork band in force during
 * its window; when the estimated block would outgrow the band,
 * the cue's size is trimmed toward the band (never below 55%).
 */
function promoCaptionPlacement(
  project: Project,
  item: TextTimelineItem,
  win: { startTime: number; endTime: number },
  styleId: string,
  sizeScale: number,
): { anchorY: 'top' | 'bottom'; anchorFraction?: number; sizeScale: number } {
  const zone: 'top' | 'bottom' = (item.position?.y ?? 100) < 50 ? 'top' : 'bottom';
  const band = artBandForWindow(project, win.startTime, win.endTime);
  if (!band) return { anchorY: zone, sizeScale };
  const H = project.canvasHeight;
  const fontPx = resolveCaptionFontPx(getCaptionStyle(styleId), project.canvasWidth, sizeScale);
  const estBlockPx = estimateCaptionLines(item.text, fontPx, project.canvasWidth) * fontPx * 1.28;
  // The block's reach past its pinned line (all but ~0.58em of the
  // block extends away from the anchor pin toward the art).
  const reachPx = Math.max(1, estBlockPx - fontPx * 0.58);
  let cueScale = sizeScale;
  if (zone === 'top') {
    const bandPx = band.top;
    if (bandPx <= fontPx) return { anchorY: zone, sizeScale };
    const pinPx = clampNum(bandPx * 0.45, fontPx * 0.8, Math.max(fontPx * 0.8, bandPx - fontPx * 0.45));
    const roomPx = bandPx - pinPx;
    if (reachPx > roomPx) cueScale = Math.max(sizeScale * 0.55, sizeScale * (roomPx / reachPx));
    return { anchorY: 'top', anchorFraction: pinPx / H, sizeScale: cueScale };
  }
  const bandPx = H - band.bottom;
  if (bandPx <= fontPx) return { anchorY: zone, sizeScale };
  const pinPx = clampNum(
    band.bottom + bandPx * 0.6,
    band.bottom + fontPx * 0.45,
    Math.max(band.bottom + fontPx * 0.45, H - fontPx * 0.8),
  );
  const roomPx = pinPx - band.bottom;
  if (reachPx > roomPx) cueScale = Math.max(sizeScale * 0.55, sizeScale * (roomPx / reachPx));
  return { anchorY: 'bottom', anchorFraction: pinPx / H, sizeScale: cueScale };
}

/** R53 Kinetic Type v2 — the promo field a converted cue came from. */
export type PromoFieldRole = 'hook' | 'sub' | 'cta';

// ---------------------------------------------------------------------------
// R55 — the caption readability law.
//
// Measured on the owner's phone export of the R54 build: the CTA
// "TICKETS: SMORESANDSOCA.EVENTBRITE.COM" (37 chars — the longest
// text in the film, and the one action the viewer must take) held a
// 0.6s window, started 0.23s after the card snap hit, and its URL
// word landed 0.577s into that window — visible at full strength
// for a few frames. Nobody can read an address in the time it was
// given. Root cause: caption windows were inherited from the beat
// grid and the recipes' phase fractions; nothing in the system
// priced READING TIME. Four rules now govern every converted cue,
// applied as one pass over the serialized windows:
//
//  1. Reading-time floor — a cue holds at least
//     max(1.4s, chars × 0.045s); any cue of 30+ chars holds at
//     least 2.5s. Floors are met by extending into neighbouring
//     quiet time, never by speeding anything up; when the remaining
//     runtime cannot honour a floor, the cue starts earlier — the
//     floor wins over the grid.
//  2. CTA last, held to the end — the recipes stage the finale pair
//     CTA-first; when a 'cta' cue immediately precedes a 'sub' cue
//     they swap windows, so the sub/date line builds first and the
//     CTA closes the film, ending at its final frame.
//  3. Transition guard — no cue starts or ends within ±0.3s of a
//     transition hit (the stage flash at openEnd, the lock flash,
//     the card snap). The hit gets its own moment; the boundary
//     shifts to the nearest legal edge.
//  4. Finale entrances at full strength, fast — 'sub'/'cta' cues
//     carry enterSeconds (0.15s), so the block reaches full opacity
//     almost immediately instead of spending its opening fading in.
// ---------------------------------------------------------------------------

export const CAPTION_READ_MIN_SECONDS = 1.4;
export const CAPTION_READ_PER_CHAR_SECONDS = 0.045;
export const CAPTION_LONG_TEXT_CHARS = 30;
export const CAPTION_LONG_TEXT_MIN_SECONDS = 2.5;
export const CAPTION_TRANSITION_GUARD_SECONDS = 0.3;
export const FINALE_CAPTION_ENTER_SECONDS = 0.15;

/** Rule 1 — the least time a viewer needs with this text.
    Character count is the staged text's own, spaces included. */
export function captionReadingFloorSeconds(text: string): number {
  const chars = text.trim().length;
  let floor = Math.max(CAPTION_READ_MIN_SECONDS, chars * CAPTION_READ_PER_CHAR_SECONDS);
  if (chars >= CAPTION_LONG_TEXT_CHARS) floor = Math.max(floor, CAPTION_LONG_TEXT_MIN_SECONDS);
  return +floor.toFixed(3);
}

/**
 * Rule 3's hits, derived from the built project: the start times
 * of image items entering with a flash or a snap-zoom. In the promo
 * path those are exactly Kinetic's stage flash (openEnd), its
 * lock-plate flash and card snap, and Slam's phase-2 flash — the
 * treatment deck never deals either entrance, so slices and photo
 * cuts cannot false-fire.
 */
export function transitionHitTimes(project: Project): number[] {
  const hits = new Set<number>();
  for (const item of project.items) {
    if (item.type !== 'image') continue;
    const entrance = (item as ImageTimelineItem).animation?.entrance;
    if (entrance === 'flash' || entrance === 'snap-zoom') hits.add(+item.startTime.toFixed(3));
  }
  return [...hits].sort((a, b) => a - b);
}

export interface CaptionCueMeta {
  text: string;
  role?: PromoFieldRole;
}

const GUARD = CAPTION_TRANSITION_GUARD_SECONDS;

function inGuardZone(t: number, hits: number[]): boolean {
  return hits.some((h) => t > h - GUARD && t < h + GUARD);
}

/** Smallest guard-legal time ≥ t (jumping from zone to zone). */
function guardSnapLater(t: number, hits: number[]): number {
  let v = t;
  for (let i = 0; i <= hits.length; i++) {
    const hit = hits.find((h) => v > h - GUARD && v < h + GUARD);
    if (hit === undefined) break;
    v = +(hit + GUARD).toFixed(3);
  }
  return v;
}

/** Largest guard-legal time ≤ t. */
function guardSnapEarlier(t: number, hits: number[]): number {
  let v = t;
  for (let i = 0; i <= hits.length; i++) {
    const hit = hits.find((h) => v > h - GUARD && v < h + GUARD);
    if (hit === undefined) break;
    v = +(hit - GUARD).toFixed(3);
  }
  return v;
}

interface ReadabilityCue {
  idx: number;
  text: string;
  role?: PromoFieldRole;
  start: number;
  end: number;
  /** The staged start of the window this cue currently owns
      (post-flip) — the anchor placement reads. Kept separate from
      the placed start because placement only ever pushes starts
      later; the pull (rule 1's borrow) moves this anchor earlier
      and placement then re-flows from it. */
  stagedStart: number;
  /** The duration of the window this cue currently owns (post-flip). */
  stagedDur: number;
  floor: number;
}

/**
 * The readability pass (rules 1–3) over serialized caption windows.
 * Pure and index-aligned with its input: windows go in staged,
 * windows come out lawful — flipped finale pair, floors honoured,
 * boundaries clear of the transition hits. See the R55 banner above
 * for the rules; the allocator below meets floors by extending into
 * quiet time (pushing successors), then by shrinking the tight
 * suffix toward its floors, then by pulling starts earlier — never
 * by shortening a cue below its floor to make room for another.
 */
export function applyCaptionReadability(
  windows: Array<{ startTime: number; endTime: number }>,
  metas: CaptionCueMeta[],
  hits: number[],
  totalDuration: number,
): Array<{ startTime: number; endTime: number }> {
  const n = windows.length;
  if (n === 0) return [];
  const gap = CAPTION_GAP_SECONDS;
  const cues: ReadabilityCue[] = windows.map((w, idx) => ({
    idx,
    text: metas[idx]?.text ?? '',
    role: metas[idx]?.role,
    start: w.startTime,
    end: Math.max(w.startTime + 0.1, w.endTime),
    stagedStart: w.startTime,
    stagedDur: Math.max(0.1, w.endTime - w.startTime),
    floor: captionReadingFloorSeconds(metas[idx]?.text ?? ''),
  }));
  cues.sort((a, b) => a.start - b.start || a.idx - b.idx);
  const lastRunsToEnd = cues[n - 1].end >= totalDuration - 1e-6;

  // Rule 2 — the finale flip: a 'cta' cue immediately before a
  // 'sub' cue hands it the earlier window; the CTA takes the
  // closing window (which runs to the film's end).
  for (let k = 0; k + 1 < n; k++) {
    if (cues[k].role === 'cta' && cues[k + 1].role === 'sub') {
      const a = cues[k];
      const b = cues[k + 1];
      [a.start, b.start] = [b.start, a.start];
      [a.end, b.end] = [b.end, a.end];
      [a.stagedStart, b.stagedStart] = [b.stagedStart, a.stagedStart];
      [a.stagedDur, b.stagedDur] = [b.stagedDur, a.stagedDur];
      cues.sort((x, y) => x.start - y.start || x.idx - y.idx);
      break;
    }
  }

  // Forward placement: each cue starts at its staged anchor or at
  // the chain cursor, whichever is later; durations rise to the
  // floors. Re-running it after a shrink or a pull re-flows the
  // chain from the anchors.
  const place = () => {
    let cursor = -Infinity;
    for (const c of cues) {
      c.start = Math.max(c.stagedStart, cursor);
      c.end = +(c.start + Math.max(c.stagedDur, c.floor)).toFixed(3);
      cursor = c.end + gap;
    }
  };
  place();

  // Rule 1 overflow: the chain runs past the film's end. Shrink
  // the tight suffix (the cues chained to the last cue) toward
  // their floors first; then pull starts earlier, cue by cue,
  // bounded by the previous cue's placed end — borrowing the quiet
  // time before the finale rather than starving any cue.
  let overflow = +(cues[n - 1].end - totalDuration).toFixed(3);
  if (overflow > 0) {
    let suffixStart = n - 1;
    while (suffixStart > 0 && cues[suffixStart].start <= cues[suffixStart - 1].end + gap + 1e-6) {
      suffixStart--;
    }
    for (let k = n - 1; k >= suffixStart && overflow > 0; k--) {
      const give = Math.min(overflow, Math.max(0, cues[k].stagedDur - cues[k].floor));
      if (give > 0) {
        cues[k].stagedDur = +(cues[k].stagedDur - give).toFixed(3);
        overflow = +(overflow - give).toFixed(3);
      }
    }
    if (overflow > 0) {
      place();
      // Pull the suffix's first cue's anchor earlier into the quiet
      // time before it (guard-snapped, so a pulled start never
      // lands inside a hit's zone). When the previous cue's placed
      // end bounds the pull, that cue's anchor is pulled earlier
      // first to make room. Progress is measured on the chain's
      // final end, not on the anchor's own travel.
      const pullCue = (k: number, amount: number): boolean => {
        const bound = () => Math.max(0, k > 0 ? cues[k - 1].end + gap : 0);
        const want = +(cues[k].stagedStart - amount).toFixed(3);
        let target = Math.max(bound(), guardSnapEarlier(want, hits));
        if (target >= cues[k].stagedStart && k > 0) {
          if (pullCue(k - 1, amount)) {
            place();
            target = Math.max(bound(), guardSnapEarlier(want, hits));
          }
        }
        if (target < cues[k].stagedStart) {
          cues[k].stagedStart = target;
          place();
          return true;
        }
        return false;
      };
      for (let attempt = 0; attempt <= n && overflow > 0; attempt++) {
        const before = cues[n - 1].end;
        if (!pullCue(suffixStart, overflow)) break;
        overflow = +(cues[n - 1].end - totalDuration).toFixed(3);
        if (cues[n - 1].end >= before) break; // no progress — best effort stands
      }
    }
    place();
    if (cues[n - 1].end > totalDuration) cues[n - 1].end = totalDuration;
    // A pulled chain can leave the closing cue short of the end it
    // was staged to hold — restore the hold (extending only).
    if (lastRunsToEnd && cues[n - 1].end < totalDuration) cues[n - 1].end = totalDuration;
  }

  // Rule 3 — the transition guard. Boundaries inside a hit's ±0.3s
  // zone shift to the nearest legal edge (an edge inside another
  // hit's zone is not legal); a shift that would starve the cue's
  // own floor extends its other boundary, pushing the chain.
  const pushFrom = (k: number, delta: number) => {
    for (let j = k; j < n; j++) {
      cues[j].start = +(cues[j].start + delta).toFixed(3);
      cues[j].end = +(cues[j].end + delta).toFixed(3);
    }
    if (cues[n - 1].end > totalDuration) cues[n - 1].end = totalDuration;
  };
  for (let k = 0; k < n; k++) {
    const c = cues[k];
    if (inGuardZone(c.start, hits)) {
      const earlier = guardSnapEarlier(c.start, hits);
      const later = guardSnapLater(c.start, hits);
      const prevBound = k > 0 ? cues[k - 1].end + gap : 0;
      if (earlier >= prevBound - 1e-9 && c.start - earlier <= later - c.start) {
        c.start = earlier;
      } else {
        c.start = later;
        if (c.end - c.start < c.floor) {
          const newEnd = guardSnapLater(+(c.start + c.floor).toFixed(3), hits);
          const delta = k + 1 < n ? +(newEnd + gap - cues[k + 1].start).toFixed(3) : 0;
          c.end = newEnd;
          if (delta > 0) pushFrom(k + 1, delta);
          if (k === n - 1 && c.end > totalDuration) c.end = totalDuration;
        }
      }
    }
    // The closing cue's end at the film's final frame is a hold,
    // not a landing — it is exempt from the guard.
    const heldEnd = k === n - 1 && c.end >= totalDuration - 1e-6;
    if (!heldEnd && inGuardZone(c.end, hits)) {
      const earlier = guardSnapEarlier(c.end, hits);
      const later = guardSnapLater(c.end, hits);
      const canEarlier = c.end - earlier <= c.end - c.start - c.floor + 1e-9;
      const nextBound = k + 1 < n ? cues[k + 1].start - gap : totalDuration;
      const canLater = later <= nextBound + 1e-9;
      if (canEarlier && (!canLater || c.end - earlier <= later - c.end)) {
        c.end = earlier;
      } else if (canLater) {
        c.end = later;
      } else {
        c.end = later;
        const delta = k + 1 < n ? +(later + gap - cues[k + 1].start).toFixed(3) : 0;
        if (delta > 0) pushFrom(k + 1, delta);
      }
    }
  }

  // Backstop — sequence legality whatever the passes produced:
  // ordered, gapped, inside the film, never inverted.
  for (let k = 0; k < n; k++) {
    const c = cues[k];
    if (c.start < 0) c.start = 0;
    if (k > 0 && c.start < cues[k - 1].end + gap) {
      const trimTo = Math.max(cues[k - 1].start + 0.1, c.start - gap);
      if (trimTo < cues[k - 1].end) cues[k - 1].end = +trimTo.toFixed(3);
      if (c.start < cues[k - 1].end + gap) c.start = +(cues[k - 1].end + gap).toFixed(3);
    }
    if (c.end > totalDuration) c.end = totalDuration;
    if (c.end < c.start + 0.1) c.end = Math.min(totalDuration, +(c.start + 0.1).toFixed(3));
    if (c.end < c.start + 0.1) c.start = Math.max(0, +(c.end - 0.1).toFixed(3));
  }

  const out: Array<{ startTime: number; endTime: number }> = new Array(n);
  for (const c of cues) {
    out[c.idx] = { startTime: +c.start.toFixed(3), endTime: +c.end.toFixed(3) };
  }
  return out;
}

/**
 * Convert every recipe text item whose words are one of the promo
 * fields into a beat-timed caption item. Returns the project
 * unchanged when nothing matches (photo recipes with no field text
 * staged as items keep their design).
 */

export function convertPromoTextToCaptions(
  project: Project,
  fieldTexts: string[],
  beats: number[],
  styleId: string = VIRAL_CAPTION_STYLE_ID,
  sizeScale = 1,
  fieldRoles?: Array<PromoFieldRole | undefined>,
): Project {
  const wanted = new Set(fieldTexts.map(normalize).filter(Boolean));
  if (wanted.size === 0) return project;
  const captionTrack = getTracksByType(project, 'caption')[0];
  if (!captionTrack) return project;

  const matched = project.items.filter(
    (i): i is TextTimelineItem => i.type === 'text' && wanted.has(normalize(i.text)),
  );
  if (matched.length === 0) return project;

  const matchedIds = new Set(matched.map((i) => i.id));
  let next: Project = { ...project, items: project.items.filter((i) => !matchedIds.has(i.id)) };
  // R20: the recipes STAGE lines on top of each other (hook 2 lands
  // while hook 1 still holds; sub and CTA share the finale). As
  // captions that would stack on screen — serialize the windows
  // first so no two converted cues are ever visible at once.
  const totalDuration = project.items.reduce((m, i) => Math.max(m, i.endTime), 0);
  const serialized = serializeCaptionWindows(
    matched.map((i) => ({ startTime: i.startTime, endTime: i.endTime })),
    { totalDuration },
  );
  // R53 Kinetic Type v2 — role treatment: the cue's field role
  // (aligned by index with fieldTexts, first normalized match)
  // picks a kinetic animation kind. These kinds exist ONLY here —
  // no style hint or editor control produces them. No role (or no
  // fieldRoles at all) leaves `animation` unset, exactly as before.
  const roles = matched.map((item) =>
    fieldRoles
      ? fieldRoles[fieldTexts.findIndex((f) => normalize(f) === normalize(item.text))]
      : undefined,
  );
  // R55 — the readability law (see the banner above): flip the
  // finale pair, honour the reading-time floors, clear the
  // transition hits. Word timings and placement below are computed
  // from these lawful windows, so the whole cue follows.
  const windows = applyCaptionReadability(
    serialized,
    matched.map((item, i) => ({ text: item.text, role: roles[i] })),
    transitionHitTimes(project),
    totalDuration,
  );
  matched.forEach((item, idx) => {
    const win = windows[idx];
    const duration = Math.max(0.1, win.endTime - win.startTime);
    const beatsInWindow = beats
      .filter((b) => b >= win.startTime && b < win.endTime)
      .map((b) => b - win.startTime);
    const placement = promoCaptionPlacement(project, item, win, styleId, sizeScale);
    const role = roles[idx];
    const caption: CaptionTimelineItem = {
      id: generateTimelineId('item'),
      type: 'caption',
      trackId: captionTrack.id,
      startTime: win.startTime,
      endTime: win.endTime,
      zIndex: item.zIndex,
      visible: true,
      words: wordTimingsForLine(item.text, duration, beatsInWindow),
      captionStyleId: styleId,
      sizeScale: placement.sizeScale,
      anchorY: placement.anchorY,
      ...(placement.anchorFraction !== undefined ? { anchorFraction: placement.anchorFraction } : {}),
      // R55 rule 4 — finale cues (sub/CTA) enter at full strength
      // within 0.15s; hooks keep their choreographed entrances.
      ...(role === 'sub' || role === 'cta'
        ? { enterSeconds: FINALE_CAPTION_ENTER_SECONDS }
        : {}),
      source: 'manual',
      editable: true,
    };
    // caption.words IS wordTimingsForLine's tokenisation of the item
    // text, so its length is the role rule's word count.
    if (role === 'hook') caption.animation = caption.words.length <= 2 ? 'slam' : 'stack';
    else if (role === 'cta') caption.animation = 'pulse';
    else if (role === 'sub') caption.animation = 'stack';
    if (caption.words.length > 0) next = addItem(next, caption);
  });
  return next;
}

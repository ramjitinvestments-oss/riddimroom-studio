import { addItem, generateTimelineId, getTracksByType } from '../timeline/utils';
import { serializeCaptionWindows } from '../captions/timing';
import { getCaptionStyle, resolveCaptionFontPx } from '../captions/styles';
import type { CaptionTimelineItem, CaptionWordTiming, Project, TextTimelineItem } from '../../types/timeline';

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

/**
 * Convert every recipe text item whose words are one of the promo
 * fields into a beat-timed caption item. Returns the project
 * unchanged when nothing matches (photo recipes with no field text
 * staged as items keep their design).
 */
/** R53 Kinetic Type v2 — the promo field a converted cue came from. */
export type PromoFieldRole = 'hook' | 'sub' | 'cta';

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
  const windows = serializeCaptionWindows(
    matched.map((i) => ({ startTime: i.startTime, endTime: i.endTime })),
    { totalDuration },
  );
  matched.forEach((item, idx) => {
    const win = windows[idx];
    const duration = Math.max(0.1, win.endTime - win.startTime);
    const beatsInWindow = beats
      .filter((b) => b >= win.startTime && b < win.endTime)
      .map((b) => b - win.startTime);
    const placement = promoCaptionPlacement(project, item, win, styleId, sizeScale);
    // R53 Kinetic Type v2 — role treatment: the cue's field role
    // (aligned by index with fieldTexts, first normalized match)
    // picks a kinetic animation kind. These kinds exist ONLY here —
    // no style hint or editor control produces them. No role (or no
    // fieldRoles at all) leaves `animation` unset, exactly as before.
    const role = fieldRoles
      ? fieldRoles[fieldTexts.findIndex((f) => normalize(f) === normalize(item.text))]
      : undefined;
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

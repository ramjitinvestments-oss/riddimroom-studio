/**
 * Viral Promo — recipe builders.
 *
 * Each builder is a pure `(project) => project` transform in the same style
 * as the template apply functions: it places the user's ORIGINAL artwork
 * pixels on the timeline (full art and/or canvas-sliced band assets) with
 * the choreography proven in the offline proof set — slam hook, kinetic
 * band build, light-sweep shine, CTA card, logo power-on build, character
 * slam, countdown, newsflash, lineup reveal, versus and flyer stack.
 * Artwork is never redrawn or regenerated; only transforms, fades,
 * entrance animations and the compositor's motion effects move it.
 *
 * Canvas math mirrors `drawImageItem` in lib/render/compositor.ts: an
 * image item's rendered width = canvasWidth * 0.25 * scale, height follows
 * the source aspect. Positions are % of canvas (center-based). All
 * geometry derives from the project's canvas size, so every recipe works
 * at 9:16, 16:9, 1:1 and 4:5.
 */

import type { ColorGradeSettings, ImageTimelineItem, MediaAsset, Project } from '../../types/timeline';
import { addItem, addMediaAsset, generateTimelineId, getTracksByType } from '../timeline/utils';
import { dealTreatments } from './deck';
import { addTextItem } from '../timeline/insert';
import { getGradePreset } from '../grades';
import type { Band } from './analyze';
import type { PulseMap } from './pulse';
import { firstEventAtOrAfter, pickEvents, snapDown, snapNearest } from './pulse';

export type PromoRecipeId =
  | 'kinetic-build' | 'logo-build' | 'slam' | 'spin-slam'
  | 'countdown' | 'newsflash' | 'lineup' | 'versus' | 'flyer-stack';

export type PromoSkinId = 'dancehall-raw' | 'soca-shine' | 'gospel-light' | 'corporate-clean';

export interface PromoSkin {
  label: string;
  /** Accent colour for added type (hook line 2, sub lines). */
  accent: string;
  /** Studio grade preset applied to the artwork items. */
  gradeId: string;
  /** Timing/intensity multiplier: >1 = faster, harder hits. */
  energy: number;
}

export const PROMO_SKINS: Record<PromoSkinId, PromoSkin> = {
  'dancehall-raw': { label: 'Dancehall Raw', accent: '#FFD100', gradeId: 'vivid-party', energy: 1.15 },
  'soca-shine': { label: 'Soca Shine', accent: '#FFB03A', gradeId: 'cinematic-warm', energy: 1.05 },
  'gospel-light': { label: 'Gospel Light', accent: '#FFE9A8', gradeId: 'clean-commercial', energy: 0.9 },
  'corporate-clean': { label: 'Corporate Clean', accent: '#7FD4FF', gradeId: 'clean-commercial', energy: 0.85 },
};

export interface PromoBuildOpts {
  /** Total length in seconds (clamped 8..20). */
  duration?: number;
  /** 'fit' = whole artwork visible (default, text-safe). 'fill' = cover the screen, edges may crop. */
  fit?: 'fit' | 'fill';
  skin?: PromoSkinId;
  /** Extra photos for the photo-cut montage in single-art recipes. */
  extras?: MediaAsset[];
  /** R53 Pulse Director grid (src/lib/promo/pulse.ts). When absent,
      builders keep their legacy fixed-fraction timing, except the
      Lever-3 slice repair in Kinetic, which always applies. */
  pulse?: PulseMap;
}

export interface PromoTexts {
  hook1?: string;
  hook2?: string;
  cta?: string;
  sub?: string;
  /** Premium font family for the added type (lib/fonts). */
  font?: string;
}

export interface SliceInput {
  asset: MediaAsset;
  band: Band;
}

interface SkinResolved {
  accent: string;
  grade?: ColorGradeSettings;
  energy: number;
}

function resolveSkin(opts?: PromoBuildOpts): SkinResolved {
  const skin = PROMO_SKINS[opts?.skin ?? 'dancehall-raw'];
  const preset = getGradePreset(skin.gradeId);
  return { accent: skin.accent, grade: preset ? { ...preset.grade } : undefined, energy: skin.energy };
}

function durationOf(opts?: PromoBuildOpts): number {
  return Math.min(20, Math.max(8, opts?.duration ?? 12));
}

function imageTrackId(project: Project): string {
  const tracks = getTracksByType(project, 'image');
  if (tracks.length === 0) throw new Error('Project has no image track.');
  return tracks[0].id;
}

interface Rect {
  cx: number;
  cy: number;
  scale: number;
  widthPx: number;
  heightPx: number;
}

function rectFor(project: Project, asset: MediaAsset, widthPx: number, cxPx: number, cyPx: number): Rect {
  const aw = asset.width && asset.width > 0 ? asset.width : 1000;
  const ah = asset.height && asset.height > 0 ? asset.height : 1000;
  const heightPx = (widthPx * ah) / aw;
  return {
    cx: (cxPx / project.canvasWidth) * 100,
    cy: (cyPx / project.canvasHeight) * 100,
    scale: widthPx / (project.canvasWidth * 0.25),
    widthPx,
    heightPx,
  };
}

function assetAspect(asset: MediaAsset): number {
  const aw = asset.width && asset.width > 0 ? asset.width : 1000;
  const ah = asset.height && asset.height > 0 ? asset.height : 1000;
  return ah / aw;
}

/** The artwork's stage rect: fit-inside (whole art visible) or fill (cover). */
function artRect(project: Project, asset: MediaAsset, fit: 'fit' | 'fill' = 'fit'): Rect {
  const W = project.canvasWidth;
  const H = project.canvasHeight;
  const a = assetAspect(asset);
  if (fit === 'fill') {
    const widthPx = Math.max(W, H / a);
    return rectFor(project, asset, widthPx, W / 2, H / 2);
  }
  let widthPx = W;
  let heightPx = widthPx * a;
  // R51: 'fit' is the text-safe mode — compose the art inside the
  // middle band of the frame (at most ~76% of its height) so real
  // letterbox bands remain above and below it on every format.
  // The promo's added words live in those bands, never on top of
  // the artwork's own printed text.
  const maxHeightPx = H * 0.76;
  if (heightPx > maxHeightPx) {
    heightPx = maxHeightPx;
    widthPx = heightPx / a;
  }
  return rectFor(project, asset, widthPx, W / 2, H / 2);
}

/** Shrink a rect (same center) until its height fits a canvas budget.
    Fixed-fraction rects (newsflash stage, versus cards, stack,
    finale cards) are sized from canvas WIDTH — on a square or wide
    stage a portrait artwork would otherwise spill off the top and
    bottom. Fit is always whole-art: shrink, never crop. */
function clampRectHeight(project: Project, asset: MediaAsset, rect: Rect, maxHeightPx: number): Rect {
  if (rect.heightPx <= maxHeightPx) return rect;
  const widthPx = maxHeightPx / assetAspect(asset);
  return rectFor(project, asset, widthPx, (rect.cx / 100) * project.canvasWidth, (rect.cy / 100) * project.canvasHeight);
}

type ImageItemOpts = Partial<ImageTimelineItem> & Pick<ImageTimelineItem, 'startTime' | 'endTime' | 'zIndex'>;

function imageItem(project: Project, trackId: string, asset: MediaAsset, rect: Rect, opts: ImageItemOpts): ImageTimelineItem {
  return {
    id: generateTimelineId('item'),
    type: 'image',
    trackId,
    visible: true,
    mediaAssetId: asset.id,
    role: 'graphic',
    position: { x: rect.cx, y: rect.cy },
    scale: rect.scale,
    rotation: 0,
    opacity: 1,
    ...opts,
  };
}

function withAssets(project: Project, assets: MediaAsset[]): Project {
  let next = project;
  for (const a of assets) next = addMediaAsset(next, a);
  return next;
}

/**
 * R51 — the letterbox band a rect leaves clear, as fractions of
 * canvas height: the art occupies [top, bottom]; added words live
 * in [0, top] and [bottom, 1], never over the art itself.
 */
export interface ArtBand {
  top: number;
  bottom: number;
}

export function bandOf(project: Project, rect: Rect): ArtBand {
  const H = project.canvasHeight;
  const topPx = (rect.cy / 100) * H - rect.heightPx / 2;
  return { top: topPx / H, bottom: (topPx + rect.heightPx) / H };
}

/** A band only counts when it can actually hold a line of type. */
function usableTopBand(band?: ArtBand): ArtBand | undefined {
  return band && band.top >= 0.06 ? band : undefined;
}
function usableBottomBand(band?: ArtBand): ArtBand | undefined {
  return band && 1 - band.bottom >= 0.06 ? band : undefined;
}

function addHookTexts(project: Project, texts: PromoTexts, accent: string, until: number, band?: ArtBand, pulse?: PulseMap): Project {
  let next = project;
  const top = usableTopBand(band);
  const H = project.canvasHeight;
  const both = !!(texts.hook1 && texts.hook2);
  const hook1At = pulse ? firstEventAtOrAfter(pulse, 0.2) : 0.25;
  const hook2At = pulse ? firstEventAtOrAfter(pulse, hook1At + 0.35) : 0.85;
  // R51: with a known art band, the hooks sit inside the clear top
  // letterbox band, sized to fit it — the old fixed y=16.5% line
  // landed inside the art on any flyer taller than the frame's top
  // sixth. Without a band (full-bleed staging) the legacy spots stay.
  const font = top ? Math.max(38, Math.min(92, (top.top * H) / (both ? 2.6 : 1.5))) : 92;
  if (texts.hook1) {
    next = addTextItem(next, {
      text: texts.hook1, atTime: hook1At, durationSeconds: Math.min(1.9, Math.max(0.8, until)),
      role: 'title', fontSize: font, color: '#ffffff',
      position: { x: 50, y: top ? top.top * (both ? 40 : 50) : 9 }, font: texts.font,
    });
  }
  if (texts.hook2) {
    next = addTextItem(next, {
      text: texts.hook2, atTime: hook2At, durationSeconds: Math.min(1.9, Math.max(0.8, until)),
      role: 'title', fontSize: font, color: accent,
      position: { x: 50, y: top ? top.top * 76 : 16.5 }, font: texts.font,
    });
  }
  return next;
}

function addCtaTexts(project: Project, texts: PromoTexts, accent: string, fromIn: number, duration: number, band?: ArtBand, pulse?: PulseMap): Project {
  let next = project;
  const from = pulse ? firstEventAtOrAfter(pulse, fromIn) : fromIn;
  const subAt = pulse ? firstEventAtOrAfter(pulse, from + 0.5) : from + 0.55;
  const bottom = usableBottomBand(band);
  const H = project.canvasHeight;
  const bandPx = bottom ? (1 - bottom.bottom) * H : 0;
  // R51: CTA + sub live in the clear bottom letterbox band when one
  // exists — the old fixed y=83% CTA sat inside the art band of any
  // fit flyer, directly over its printed ticket line.
  const ctaFont = bottom ? Math.max(36, Math.min(72, bandPx / 1.6)) : 72;
  const subFont = bottom ? Math.max(32, Math.min(44, bandPx / 2.2)) : 44;
  if (texts.cta) {
    next = addTextItem(next, {
      text: texts.cta, atTime: from, durationSeconds: Math.max(0.5, duration - from),
      role: 'title', fontSize: ctaFont, color: '#ffffff',
      position: { x: 50, y: bottom ? (bottom.bottom + (1 - bottom.bottom) * 0.34) * 100 : 83 }, font: texts.font,
    });
  }
  if (texts.sub) {
    next = addTextItem(next, {
      text: texts.sub, atTime: subAt, durationSeconds: Math.max(0.5, duration - subAt),
      role: 'overlay', fontSize: subFont, color: accent,
      position: { x: 50, y: bottom ? (bottom.bottom + (1 - bottom.bottom) * 0.72) * 100 : 89.5 }, font: texts.font,
    });
  }
  return next;
}

/**
 * PHOTO CUTS — the montage for single-art recipes: extra photos cut
 * in full-bleed across [from, to], each dealt its own entrance +
 * drift from the animation deck (never the same treatment twice in
 * a row). Cuts shorter than 0.7s are skipped — extras beyond the
 * window's capacity simply don't make the cut.
 */
function addPhotoCuts(
  project: Project,
  trackId: string,
  extras: MediaAsset[],
  from: number,
  to: number,
  skin: SkinResolved,
  zBase: number,
  pulse?: PulseMap,
): Project {
  let next = project;
  const windowSeconds = to - from;
  if (windowSeconds <= 0 || extras.length === 0) return next;
  const usable = extras.slice(0, Math.max(1, Math.floor(windowSeconds / 0.7)));
  const seg = windowSeconds / usable.length;
  const dealt = dealTreatments(usable.length);
  // R53: with a pulse, internal cut boundaries snap to the grid —
  // but a snap that would crowd the previous boundary (<0.5s) or
  // cross the next one is refused and the unsnapped boundary stays.
  const boundaries: number[] = [from];
  for (let i = 1; i < usable.length; i++) {
    const raw = from + i * seg;
    let boundary = raw;
    if (pulse) {
      const snapped = snapNearest(pulse, raw);
      const prev = boundaries[i - 1];
      const nextRaw = i + 1 < usable.length ? from + (i + 1) * seg : to;
      if (snapped - prev >= 0.5 && snapped < nextRaw && snapped > prev) boundary = snapped;
    }
    boundaries.push(boundary);
  }
  boundaries.push(to);
  usable.forEach((asset, i) => {
    const cover = artRect(next, asset, 'fill');
    next = addItem(next, imageItem(next, trackId, asset, cover, {
      startTime: boundaries[i], endTime: boundaries[i + 1], zIndex: zBase + i,
      animation: { entrance: dealt[i].entrance, intensity: skin.energy },
      motion: { ...dealt[i].drift, intensity: skin.energy },
      fade: { fadeInDuration: 0.1, fadeOutDuration: 0 }, colorGrade: skin.grade,
    }));
  });
  return next;
}

/**
 * KINETIC BUILD (flyers/posters): clean sharp plate opens (R54) → flash
 * hit on the beat → bands land staggered on the beat over a blurred
 * stage → light-sweep shine across the assembled art → CTA card + texts.
 */
export function buildKineticProject(
  project: Project,
  art: MediaAsset,
  slices: SliceInput[],
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, [art, ...slices.map((s) => s.asset)]);
  const rect = artRect(next, art, opts?.fit ?? 'fit');
  const W = next.canvasWidth;
  const H = next.canvasHeight;
  const topPx = rect.cy * (H / 100) - rect.heightPx / 2;

  const buildEnd = D * 0.6;
  const pulse = opts?.pulse;
  const stagger = 0.32 / skin.energy;
  // R54 — the clean open. The film OPENS on the complete sharp
  // artwork (the R51 composition: art in its band, the hook words
  // performing in theirs) and holds it through the opening hook
  // beats; only then does the slice build begin. R53's blurred
  // stage made frame 0 a colour smear and the owner ruled it
  // unacceptable — frame 0 must be a CLEAN frame: sharp, complete,
  // full brightness. The hold ends ON the grid when a pulse is
  // supplied (one beat after the last hook lands, mirroring
  // addHookTexts' own hook times), else after a fixed 1.6s
  // opening; it is clamped to always leave ≥1.5s of build, snapped
  // down to the grid when the clamp engages so the hit stays on a
  // beat.
  const hook1At = pulse ? firstEventAtOrAfter(pulse, 0.2) : 0.25;
  const hook2At = pulse ? firstEventAtOrAfter(pulse, hook1At + 0.35) : 0.85;
  const hookBase = texts.hook2 ? hook2At : texts.hook1 ? hook1At : 0;
  let openEnd = pulse ? firstEventAtOrAfter(pulse, hookBase + pulse.period) : 1.6;
  const latestOpen = buildEnd - 1.5;
  if (openEnd > latestOpen) {
    openEnd = pulse ? Math.max(0, snapDown(pulse, latestOpen)) : latestOpen;
  }
  // R53 Lever 1: slice landings land on the pulse grid when one is
  // supplied (pickEvents follows the energy curve); otherwise the
  // legacy stagger stands. R54: the build starts at openEnd — the
  // sharp opening plate is gone before the first slice travels, so
  // the R52 double-print can never occur.
  // The last landing must leave the slice a nonzero span before
  // buildEnd; with a pulse the cap snaps DOWN to the grid so the
  // landing stays on a beat.
  const landingCap = pulse ? snapDown(pulse, buildEnd - 0.1) : buildEnd - 0.1;
  const landings = (
    pulse
      ? pickEvents(pulse, openEnd, buildEnd, slices.length)
      : slices.map((_, i) => openEnd + i * stagger)
  ).map((t) => Math.min(Math.max(t, openEnd), landingCap));
  const lockTime = landings.length ? landings[landings.length - 1] : openEnd;

  if (slices.length > 0) {
    // R54: the opening plate — the sharp full art exactly as R51
    // composed it, full brightness, no fade, with a gentle eased
    // push toward the transition beat (the punch vocabulary). It
    // ends AT openEnd; nothing sharp ever overlaps a travelling
    // slice.
    next = addItem(next, imageItem(next, trackId, art, rect, {
      startTime: 0, endTime: openEnd, zIndex: 2, colorGrade: skin.grade,
      endTransform: { position: { x: rect.cx, y: rect.cy }, scale: rect.scale * 1.05, opacity: 1, eased: true },
    }));
    // R53 Lever 3 (always): the item under travelling slices is
    // NEVER the sharp plate — a slice mid-entrance printed its
    // lines displaced over the identical sharp lines beneath it
    // (the R52 ghosting). The stage is the blurred cover fill (no
    // legible text to collide with). R54: the stage starts at
    // openEnd with a flash entrance — the transition hit on the
    // grid beat — and the sharp full art exists exactly once more,
    // at build-lock, with its own flash.
    const stageRect = artRect(next, art, 'fill');
    next = addItem(next, imageItem(next, trackId, art, stageRect, {
      startTime: openEnd, endTime: buildEnd, zIndex: 1, opacity: 1, backdropBlur: true, colorGrade: skin.grade,
      animation: { entrance: 'flash', intensity: Math.min(1.5, skin.energy) },
    }));
    next = addItem(next, imageItem(next, trackId, art, rect, {
      startTime: lockTime, endTime: buildEnd, zIndex: 40,
      animation: { entrance: 'flash', intensity: Math.min(1.5, skin.energy) },
      colorGrade: skin.grade,
    }));
  } else {
    // No slices: today's single sharp plate 0→buildEnd (no stage, no flash).
    next = addItem(next, imageItem(next, trackId, art, rect, {
      startTime: 0, endTime: buildEnd, zIndex: 1, colorGrade: skin.grade,
    }));
  }

  const sliceDeck = dealTreatments(slices.length);
  slices.forEach((slice, i) => {
    const bandCenterYPx = topPx + ((slice.band.y0 + slice.band.y1) / 2) * rect.heightPx;
    const bandRect = rectFor(next, slice.asset, rect.widthPx, W / 2, bandCenterYPx);
    next = addItem(next, imageItem(next, trackId, slice.asset, bandRect, {
      startTime: landings[i] ?? Math.min(openEnd + i * stagger, landingCap), endTime: buildEnd, zIndex: 10 + i,
      animation: { entrance: sliceDeck[i].entrance, intensity: skin.energy },
      colorGrade: skin.grade,
    }));
  });

  if (slices.length > 0 || pulse) {
    // R53 Lever 5: the light-sweep is demoted from middle-carrier to
    // a short accent on the build-lock, crossing the locked plate.
    // (No-slices builds keep the R53 placement: the accent opens
    // the film at 0 — there is no lock to land on.)
    const sweepStart = slices.length > 0 ? lockTime : 0;
    next = addItem(next, imageItem(next, trackId, art, rect, {
      startTime: sweepStart, endTime: Math.min(buildEnd, sweepStart + 1.1), zIndex: 41,
      motion: { type: 'light-sweep', intensity: Math.min(2, 1.2 * skin.energy) }, colorGrade: skin.grade,
    }));
  } else {
    next = addItem(next, imageItem(next, trackId, art, rect, {
      startTime: D * 0.4, endTime: buildEnd, zIndex: 40,
      motion: { type: 'light-sweep', intensity: Math.min(2, 1.2 * skin.energy) }, colorGrade: skin.grade,
    }));
  }

  const extras = opts?.extras ?? [];
  const cutsWindow = extras.length > 0 ? D * 0.2 : 0;
  const cardStart = buildEnd + cutsWindow;
  if (extras.length > 0) {
    next = withAssets(next, extras);
    next = addPhotoCuts(next, trackId, extras, buildEnd, cardStart, skin, 45, pulse);
  }
  // R51: the card phase sits on a BLURRED cover fill of the art
  // (backdropBlur) — the old sharp plate stayed on behind the card
  // and its footer lines echoed the card's own, printing the
  // flyer's ticket line twice in one frame.
  const backdropRect = artRect(next, art, 'fill');
  next = addItem(next, imageItem(next, trackId, art, backdropRect, {
    startTime: cardStart, endTime: D, zIndex: 1, opacity: 0.35, backdropBlur: true,
    motion: { type: 'slow-zoom-in', intensity: 0.7 }, colorGrade: skin.grade,
  }));

  const cardRect = clampRectHeight(next, art, rectFor(next, art, W * 0.8, W / 2, H * 0.42), H * 0.8);
  next = addItem(next, imageItem(next, trackId, art, cardRect, {
    startTime: cardStart, endTime: D, zIndex: 50,
    // R53 Lever 5: the card hit is a snap-zoom hit, not a plain appear.
    animation: { entrance: 'snap-zoom', intensity: skin.energy },
    colorGrade: skin.grade,
    endTransform: { position: { x: cardRect.cx, y: cardRect.cy }, scale: cardRect.scale * 1.03, opacity: 1, eased: true },
  }));

  next = addHookTexts(next, texts, skin.accent, D * 0.2, bandOf(next, rect), pulse);
  next = addCtaTexts(next, texts, skin.accent, cardStart + 0.15, D, bandOf(next, cardRect), pulse);
  return next;
}

/**
 * LOGO BUILD (logos on dark grounds): the logo's own element strips are
 * re-staged as a vertical lockup (a centered lockup in landscape formats)
 * and power on one by one, then a light-sweep sheen crosses the widest
 * element and the CTA lands.
 */
export function buildLogoProject(
  project: Project,
  strips: SliceInput[],
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, strips.map((s) => s.asset));
  const W = next.canvasWidth;
  const H = next.canvasHeight;
  const landscape = W > H;
  const widthCap = landscape ? 0.55 : 0.94;

  const sized = strips.map((strip, i) => {
    const a = assetAspect(strip.asset);
    let widthPx = W * Math.min(widthCap, i === 0 ? 0.66 : i === 1 ? 0.94 : 0.86);
    let heightPx = widthPx * a;
    const maxH = H * (i === 0 ? 0.3 : 0.17);
    if (heightPx > maxH) {
      heightPx = maxH;
      widthPx = heightPx / a;
    }
    return { strip, widthPx, heightPx };
  });
  const gapPx = H * 0.018;
  let totalH = sized.reduce((s, x) => s + x.heightPx, 0) + gapPx * Math.max(0, sized.length - 1);
  if (totalH > H * 0.78) {
    const f = (H * 0.78) / totalH;
    sized.forEach((x) => { x.widthPx *= f; x.heightPx *= f; });
    totalH = H * 0.78;
  }

  let cursorY = (H - totalH) / 2;
  let widest = 0;
  const rects: Rect[] = [];
  const stagger = 0.55 / skin.energy;
  sized.forEach((x, i) => {
    if (x.widthPx > sized[widest].widthPx) widest = i;
    const centerY = cursorY + x.heightPx / 2;
    cursorY += x.heightPx + gapPx;
    const rect = rectFor(next, x.strip.asset, x.widthPx, W / 2, centerY);
    rects.push(rect);
    // R51 OPEN BRIGHT: the lockup starts building at frame 0 — the
    // first strip used to wait 0.5s on a black stage and fade in.
    // The pop entrance (a scale settle) is the opening motion now.
    next = addItem(next, imageItem(next, trackId, x.strip.asset, rect, {
      startTime: i * stagger, endTime: D, zIndex: 10 + i,
      animation: { entrance: 'pop', intensity: skin.energy },
      colorGrade: skin.grade,
    }));
  });

  const sheenRect = rects[widest];
  if (sheenRect) {
    const sheenStart = sized.length * stagger + 0.3;
    next = addItem(next, imageItem(next, trackId, sized[widest].strip.asset, sheenRect, {
      startTime: sheenStart, endTime: Math.min(D, sheenStart + 1.6), zIndex: 40,
      motion: { type: 'light-sweep', intensity: 1 }, colorGrade: skin.grade,
    }));
  }

  next = addHookTexts(next, { hook1: texts.hook1 }, skin.accent, D * 0.2);
  if (texts.cta) {
    const ctaAt = sized.length * stagger + 0.9;
    next = addTextItem(next, {
      text: texts.cta, atTime: ctaAt, durationSeconds: Math.max(1, D - ctaAt),
      role: 'overlay', fontSize: 46, color: skin.accent,
      position: { x: 50, y: ((cursorY + gapPx) / H) * 100 + 3 },
    });
  }
  return next;
}

/**
 * SLAM (character art / photos / portrait flyers): full-bleed cover with a
 * punch-zoom impact and slow push, hook type up top, then a calmer CTA
 * phase. The 'spin-slam' variant enters with a spin + flash instead.
 */
export function buildSlamProject(
  project: Project,
  art: MediaAsset,
  texts: PromoTexts,
  opts?: PromoBuildOpts & { variant?: 'slam' | 'spin' },
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, [art]);
  const cover = artRect(next, art, opts?.fit ?? 'fit');
  const pulse = opts?.pulse;
  const split = pulse ? Math.min(D - 1, Math.max(1, snapNearest(pulse, D * 0.62))) : D * 0.62;
  const spin = opts?.variant === 'spin';

  const extras = opts?.extras ?? [];
  const heroEnd = extras.length > 0 ? D * 0.34 : split;
  if (extras.length > 0) next = withAssets(next, extras);
  next = addItem(next, imageItem(next, trackId, art, cover, {
    startTime: 0, endTime: heroEnd, zIndex: 10,
    motion: spin ? { type: 'flash', intensity: 1 } : { type: 'punch-zoom', intensity: 1.1 * skin.energy },
    animation: spin ? { entrance: 'spin', intensity: skin.energy } : undefined,
    colorGrade: skin.grade,
    endTransform: { position: { x: cover.cx, y: cover.cy }, scale: cover.scale * 1.1, opacity: 1, eased: true },
  }));
  if (extras.length > 0) {
    next = addPhotoCuts(next, trackId, extras, heroEnd, split, skin, 12, pulse);
  }
  next = addItem(next, imageItem(next, trackId, art, { ...cover, scale: cover.scale * 0.97 }, {
    startTime: split, endTime: D, zIndex: 11,
    motion: { type: 'vignette', intensity: 1 },
    // R53 Lever 5: the phase change is a flash hit, not a fade-in.
    animation: { entrance: 'flash', intensity: skin.energy },
    fade: { fadeInDuration: 0, fadeOutDuration: 0 }, colorGrade: skin.grade,
  }));

  next = addHookTexts(next, texts, skin.accent, D * 0.2, bandOf(next, cover), pulse);
  next = addCtaTexts(next, texts, skin.accent, split + 0.2, D, bandOf(next, cover), pulse);
  return next;
}

/**
 * COUNTDOWN (events): the art on stage under a giant 3-2-1, then the
 * event name and CTA land. Numbers are added type; the art is untouched.
 */
export function buildCountdownProject(
  project: Project,
  art: MediaAsset,
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, [art]);
  const rect = artRect(next, art, opts?.fit ?? 'fit');

  next = addItem(next, imageItem(next, trackId, art, rect, {
    // R54: the stage art stands at FULL opacity from frame 0 — at
    // 0.55 the film opened on the artwork dimmed to ~55% brightness,
    // a dim stage under the owner's clean-frame law. The numbers
    // land on top at their grid times regardless.
    startTime: 0, endTime: D, zIndex: 10,
    motion: { type: 'punch-zoom', intensity: skin.energy }, colorGrade: skin.grade,
  }));

  const pulse = opts?.pulse;
  const t0 = pulse ? firstEventAtOrAfter(pulse, 0.3) : 0.3;
  const beatsPerNumber = pulse ? (Math.floor((D * 0.55) / pulse.period) >= 6 ? 2 : 1) : 0;
  const step = pulse ? beatsPerNumber * pulse.period : (D * 0.55) / 3;
  const countEnd = t0 + 3 * step;
  const cdExtras = opts?.extras ?? [];
  if (cdExtras.length > 0) {
    next = withAssets(next, cdExtras);
    next = addPhotoCuts(next, trackId, cdExtras, 0.3, countEnd + (D - countEnd) * 0.3, skin, 12, pulse);
  }
  ['3', '2', '1'].forEach((n, i) => {
    next = addTextItem(next, {
      text: n, atTime: t0 + i * step, durationSeconds: step,
      role: 'title', fontSize: 320, color: i === 2 ? skin.accent : '#ffffff',
      position: { x: 50, y: 44 },
    });
  });
  if (texts.hook1) {
    const hookAt = pulse ? firstEventAtOrAfter(pulse, countEnd) : countEnd + 0.1;
    next = addTextItem(next, {
      text: texts.hook1, atTime: hookAt, durationSeconds: Math.max(0.5, D - hookAt),
      role: 'title', fontSize: 96, color: '#ffffff', position: { x: 50, y: 30 }, font: texts.font,
    });
  }
  next = addCtaTexts(next, texts, skin.accent, countEnd + 0.3, D, bandOf(next, rect), pulse);
  return next;
}

/**
 * NEWSFLASH (announcements/drops): glitch-in stage art, headline up top,
 * lower-third stack landing in sequence.
 */
export function buildNewsflashProject(
  project: Project,
  art: MediaAsset,
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, [art]);
  const W = next.canvasWidth;
  const H = next.canvasHeight;
  const rect = clampRectHeight(next, art, rectFor(next, art, W * 0.86, W / 2, H * 0.42), H * 0.8);

  next = addItem(next, imageItem(next, trackId, art, rect, {
    // R51 OPEN BRIGHT: the stage art is on stage from frame 0
    // (was 0.2s of black first).
    // R54: NO entrance on the stage art. The 'glitch' entrance
    // ramps the item's opacity from 0 over its window (the
    // compositor's applyEnterExitOpacity), so frame 0 showed only
    // the dim blurred backdrop — a dim/partial open, which the
    // owner's clean-frame law bans. The art now stands at full
    // opacity from frame 0; the recipe's glitch character still
    // lands on the photo cuts.
    startTime: 0, endTime: D, zIndex: 10,
    motion: { type: 'light-sweep', intensity: 0.8 }, colorGrade: skin.grade,
  }));
  const pulse = opts?.pulse;
  const hook1At = pulse ? firstEventAtOrAfter(pulse, 0.2) : 0.2;
  const hook2At = pulse ? firstEventAtOrAfter(pulse, 0.7) : 0.7;
  if (texts.hook1) {
    next = addTextItem(next, {
      text: texts.hook1, atTime: hook1At, durationSeconds: D - hook1At,
      role: 'title', fontSize: 84, color: '#ffffff', position: { x: 50, y: 10 },
    });
  }
  if (texts.hook2) {
    next = addTextItem(next, {
      text: texts.hook2, atTime: hook2At, durationSeconds: D - hook2At,
      role: 'title', fontSize: 58, color: skin.accent, position: { x: 50, y: 74 },
    });
  }
  next = addCtaTexts(next, texts, skin.accent, 1.2, D, bandOf(next, rect), pulse);
  return next;
}

/**
 * LINEUP REVEAL (cast/lineup posters): the poster slams in, then each
 * artwork gets a solo hero moment with its name punched in, then the
 * poster returns for the CTA finale. `arts[0]` is the poster.
 */
export function buildLineupProject(
  project: Project,
  arts: Array<{ asset: MediaAsset; name: string }>,
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, arts.map((a) => a.asset));
  const poster = arts[0].asset;
  const solos = arts.slice(1);
  const seg = D / (solos.length + 2); // intro + one segment per solo + finale

  const posterCover = artRect(next, poster, 'fill');
  next = addItem(next, imageItem(next, trackId, poster, posterCover, {
    startTime: 0, endTime: seg, zIndex: 10,
    motion: { type: 'punch-zoom', intensity: skin.energy }, colorGrade: skin.grade,
  }));
  next = addHookTexts(next, texts, skin.accent, seg * 0.5);

  const soloDeck = dealTreatments(solos.length);
  solos.forEach((entry, i) => {
    const start = seg * (i + 1);
    const cover = artRect(next, entry.asset, 'fill');
    next = addItem(next, imageItem(next, trackId, entry.asset, cover, {
      startTime: start, endTime: start + seg, zIndex: 20 + i,
      animation: { entrance: soloDeck[i].entrance, intensity: skin.energy },
      motion: { ...soloDeck[i].drift, intensity: skin.energy },
      fade: { fadeInDuration: 0.15, fadeOutDuration: 0 }, colorGrade: skin.grade,
    }));
    next = addTextItem(next, {
      text: entry.name.toUpperCase(), atTime: start + 0.1, durationSeconds: seg - 0.1,
      role: 'title', fontSize: 96, color: '#ffffff', position: { x: 50, y: 11 }, font: texts.font,
    });
    if (texts.hook2) {
      next = addTextItem(next, {
        text: texts.hook2, atTime: start + 0.35, durationSeconds: seg - 0.35,
        role: 'overlay', fontSize: 46, color: skin.accent, position: { x: 50, y: 17.5 }, font: texts.font,
      });
    }
  });

  const finaleAt = seg * (solos.length + 1);
  const card = clampRectHeight(next, poster, rectFor(next, poster, next.canvasWidth * 0.84, next.canvasWidth / 2, next.canvasHeight * 0.42), next.canvasHeight * 0.72);
  next = addItem(next, imageItem(next, trackId, poster, card, {
    startTime: finaleAt, endTime: D, zIndex: 60,
    fade: { fadeInDuration: 0.25, fadeOutDuration: 0 }, colorGrade: skin.grade,
  }));
  next = addCtaTexts(next, texts, skin.accent, finaleAt + 0.15, D, bandOf(next, card));
  return next;
}

/**
 * VERSUS (clash cards / sound clashes / match-ups): two artworks slide in
 * from opposite sides, the VS mark lands between them, CTA closes.
 */
export function buildVersusProject(
  project: Project,
  a: MediaAsset,
  b: MediaAsset,
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, [a, b]);
  const W = next.canvasWidth;
  const H = next.canvasHeight;
  const rectA = clampRectHeight(next, a, rectFor(next, a, W * 0.44, W * 0.26, H * 0.42), H * 0.72);
  const rectB = clampRectHeight(next, b, rectFor(next, b, W * 0.44, W * 0.74, H * 0.42), H * 0.72);

  // R51 OPEN BRIGHT: both cards start sliding at frame 0 (was a
  // 0.3s black stage first); the slide IS the opening motion.
  next = addItem(next, imageItem(next, trackId, a, rectA, {
    startTime: 0, endTime: D, zIndex: 10,
    animation: { entrance: 'slide-left', intensity: skin.energy }, colorGrade: skin.grade,
  }));
  next = addItem(next, imageItem(next, trackId, b, rectB, {
    startTime: 0, endTime: D, zIndex: 11,
    animation: { entrance: 'slide-right', intensity: skin.energy }, colorGrade: skin.grade,
  }));
  next = addTextItem(next, {
    text: 'VS', atTime: 0.8, durationSeconds: D - 0.8,
    role: 'title', fontSize: 150, color: skin.accent, position: { x: 50, y: 42 },
  });
  if (texts.hook1) {
    next = addTextItem(next, {
      text: texts.hook1, atTime: 0.2, durationSeconds: D - 0.2,
      role: 'title', fontSize: 80, color: '#ffffff', position: { x: 50, y: 10 },
    });
  }
  next = addCtaTexts(next, texts, skin.accent, D * 0.55, D, bandOf(next, rectA));
  return next;
}

/**
 * FLYER STACK (multiple flyers/products): the artworks fan in as a
 * rotated stack, the top one gets the shine pass, CTA closes.
 */
export function buildStackProject(
  project: Project,
  arts: MediaAsset[],
  texts: PromoTexts,
  opts?: PromoBuildOpts,
): Project {
  const D = durationOf(opts);
  const skin = resolveSkin(opts);
  const trackId = imageTrackId(project);
  let next = withAssets(project, arts);
  const W = next.canvasWidth;
  const H = next.canvasHeight;
  const rotations = [-7, 5, -3, 0, 6, -5];

  const stackDeck = dealTreatments(arts.length);
  arts.forEach((art, i) => {
    const rect = clampRectHeight(next, art, rectFor(next, art, W * 0.62, W / 2, H * 0.44), H * 0.78);
    // R51 OPEN BRIGHT: the fan starts at frame 0 with no fade from
    // black (was 0.4s of empty stage + a 0.15s fade-in per card).
    next = addItem(next, imageItem(next, trackId, art, rect, {
      startTime: i * (0.5 / skin.energy), endTime: D, zIndex: 10 + i,
      rotation: rotations[i % rotations.length],
      animation: { entrance: stackDeck[i].entrance, intensity: skin.energy },
      colorGrade: skin.grade,
    }));
  });

  const top = arts[arts.length - 1];
  const topRect = clampRectHeight(next, top, rectFor(next, top, W * 0.62, W / 2, H * 0.44), H * 0.78);
  const shineAt = arts.length * (0.5 / skin.energy) + 0.3;
  next = addItem(next, imageItem(next, trackId, top, topRect, {
    startTime: shineAt, endTime: Math.min(D, shineAt + 1.6), zIndex: 40,
    rotation: rotations[(arts.length - 1) % rotations.length],
    motion: { type: 'light-sweep', intensity: 1 }, colorGrade: skin.grade,
  }));

  next = addHookTexts(next, texts, skin.accent, D * 0.2);
  next = addCtaTexts(next, texts, skin.accent, shineAt + 0.4, D, bandOf(next, topRect));
  return next;
}

/** Music pack: the built-in loop each skin's promo ships with (fitted to length). */

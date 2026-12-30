import { addItem, generateTimelineId, getTracksByType } from '../timeline/utils';
import { serializeCaptionWindows } from '../captions/timing';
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
      sizeScale,
      source: 'manual',
      editable: true,
    };
    if (caption.words.length > 0) next = addItem(next, caption);
  });
  return next;
}

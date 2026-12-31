/**
 * RiddimRoom Studio — multi-track timeline data model.
 *
 * Source of this architecture: approved in `riddimroom-studio-phase1-plan.md`
 * follow-up discussion (multi-track timeline requirement). This is the
 * foundation only — types, Firestore-shaped structure, serialization, and
 * validation. No editor UI and no rendering engine are implemented here.
 *
 * Design principle (per approval): every overlay — video, image, text,
 * caption, or audio — is an independent `TimelineItem` sitting on a `Track`,
 * with its own timing and stacking order. None of them are ever represented
 * as a property bag hung off a "main clip" the way BoltVideoApp's
 * `BrandingSettings` (global watermark) currently works. See
 * `riddimroom-studio-timeline-architecture-proposal.md` for the full
 * research this is based on (BoltVideoApp, EventCam, Caption).
 *
 * Source-of-feature notes (per project rule — every ported concept must
 * document its origin):
 * - `Track` + item `trackId`/`zIndex`: extends the `track: number` field
 *   already proven on BoltVideoApp's `TextOverlay`/`CaptionTrack`, promoted
 *   here to a first-class concept covering every media type, not just text.
 * - `CaptionTimelineItem.words` shape: BoltVideoApp's `WordTiming` (itself
 *   sourced from riddimroom-caption's `WordCaption`), reused as-is.
 * - `CaptionStyleId`/animation vocabulary: riddimroom-caption's
 *   `CaptionStyle`/`AnimationStyle` (17 styles), referenced by id rather
 *   than embedded, so a style can be shared across many caption items.
 * - `ImageTimelineItem` position/opacity/size shape: EventCam's
 *   `WatermarkSettings`/`TextOverlaySettings` percentage-based positioning,
 *   generalized so a watermark is just an ordinary `ImageTimelineItem` on a
 *   track named "Watermark" — never a special-cased global setting.
 * - `VideoTimelineItem` trim/speed/crop/colorGrade fields: BoltVideoApp's
 *   `VideoClipSettings`, moved from "attached to a clip" to "fields on an
 *   independent timeline item".
 */

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

/** The five track types required by the approved architecture. */
export type TrackType = 'video' | 'image' | 'text' | 'caption' | 'audio';

export interface Track {
  id: string;
  type: TrackType;
  /** Display name, e.g. "Main Video", "Watermark", "Voiceover". User-editable. */
  name: string;
  /**
   * Vertical position among tracks of visualizable types, lowest drawn
   * first. This is a *default* stacking hint per track; the authoritative
   * per-item stacking order is each item's own `zIndex`, so items can be
   * reordered without renumbering tracks. Not meaningful for `audio` tracks
   * (audio has no visual stacking), but still used for UI row ordering.
   */
  order: number;
  /** Hidden tracks are skipped entirely at render/export time. */
  visible: boolean;
  /** Locked tracks reject edits in the future editor UI (not enforced by this module). */
  locked: boolean;
  /** Audio-only: track-level mute, independent of any individual item's mute/volume. */
  muted?: boolean;
}

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

export interface Position2D {
  /** Percentage of canvas width, 0-100. Not pixels, so it survives resolution changes. */
  x: number;
  /** Percentage of canvas height, 0-100. */
  y: number;
}

/** Shared visual placement fields for anything drawn on screen (video/image/text/caption). */
export interface Transform {
  position: Position2D;
  /** 1 = natural size. */
  scale: number;
  /** Degrees, clockwise. */
  rotation: number;
  /** 0 = fully transparent, 1 = fully opaque. */
  opacity: number;
}

export interface FadeSettings {
  /** Seconds. 0 = no fade. */
  fadeInDuration: number;
  /** Seconds. 0 = no fade. */
  fadeOutDuration: number;
}

/**
 * Phase 2.3 — keyframe-lite: the item's END transform. When present, the
 * compositor interpolates position/scale/opacity linearly across the
 * item's on-screen duration, from its base `Transform` to this end state
 * (`interpolateTransform` in `lib/render/compositor.ts`, shared by preview
 * and export). Rotation is deliberately not part of it — the base
 * rotation holds for the whole item. Absent = static transform, exactly
 * the pre-2.3 behavior.
 */
export interface EndTransformSettings {
  position: Position2D;
  /** 1 = natural size (same meaning as `Transform.scale`). */
  scale: number;
  /** 0-1. */
  opacity: number;
  /** True = smoothstep easing; false/absent = linear. */
  eased?: boolean;
}

/**
 * Named animation presets. Union of BoltVideoApp's `TextOverlay.animation`
 * values and riddimroom-caption's `AnimationStyle` values, so nothing from
 * either proven source is lost. The future render engine maps these to
 * actual per-frame transforms (e.g. BoltVideoApp's transition/animation
 * library) — this module only records *which* animation is selected.
 */
export type AnimationPreset =
  | 'none' | 'fade' | 'slide-up' | 'slide-down' | 'slide-left' | 'slide-right'
  | 'typewriter' | 'pop' | 'bounce' | 'word-by-word' | 'karaoke' | 'zoom'
  | 'shake' | 'fadeup' | 'smoke' | 'glitch' | 'skew' | 'elastic' | 'flip'
  | 'fire' | 'spin' | 'slideSplit' | 'rainbow' | 'heartbeat'
  // "Final production fix" spec item 7 — added to reach the required
  // 25-30 premium transitions across 4 named categories (see
  // `lib/transitions.ts` for the category catalog); every one of these
  // (plus every preset above) has bespoke, distinct math in
  // `computeEntranceExit`, not a shared fallback.
  | 'dip-to-black' | 'dip-to-white' | 'light-leak' | 'film-dissolve'
  | 'lens-blur' | 'whip-pan' | 'snap-zoom' | 'flash'
  // Templates v3 — premium transition build-out. Every one has bespoke
  // math in `computeEntranceExit` (compositor.ts), rendered identically
  // by preview and export since both call the same `drawFrame`.
  | 'cross-zoom' | 'mask-reveal' | 'luma-fade' | 'film-burn'
  | 'dip-to-gold' | 'smooth-spin';

export interface AnimationSettings {
  entrance?: AnimationPreset;
  exit?: AnimationPreset;
  /**
   * "Final production fix" spec item 7 — transitions need "adjustable
   * intensity", not just an on/off preset choice. A multiplier applied to
   * every preset's displacement/scale/blur amounts in
   * `computeEntranceExit` (1 = the preset's normal look; e.g. 0.5 = a
   * subtler version of the same motion, 2 = a much more aggressive one).
   * Undefined behaves exactly like 1 (existing projects need no migration).
   */
  intensity?: number;
}

/**
 * "Final production fix" spec item 8 — motion/zoom effects (Ken Burns
 * family), a section explicitly distinct from `AnimationSettings`
 * (entrance/exit transitions, which only play briefly at an item's start/
 * end). A `MotionSettings` effect instead runs CONTINUOUSLY across an
 * item's entire on-screen duration — e.g. a slow pan+zoom the whole time a
 * photo is on screen — and can be active at the same time as an
 * entrance/exit transition (both apply to the same frame; see
 * `computeMotionAdjustment`/`combineAdjustments` in
 * `lib/render/compositor.ts`).
 */
export type MotionEffectType =
  | 'none'
  | 'ken-burns'
  | 'slow-zoom-in'
  | 'slow-zoom-out'
  | 'dynamic-zoom'
  | 'punch-zoom'
  | 'product-focus'
  | 'parallax'
  | 'subtle-shake'
  | 'spotlight'
  | 'vignette'
  | 'flash'
  | 'light-sweep'
  | 'word-tour'
  | 'dolly-push'
  | 'orbit-drift'
  | 'focus-pull';

/** Used only by the directional effects (ken-burns, parallax); ignored by the rest. */
export type MotionDirection = 'left' | 'right' | 'up' | 'down' | 'zoom-in' | 'zoom-out';

/** One stop of a word-tour camera move (see `MotionSettings.tourStops`). */
export interface MotionTourStop {
  /** Position along the item's own duration, 0..1. */
  t: number;
  /** Camera offset as a fraction of canvas width (x) / height (y). */
  x: number;
  y: number;
  /** Zoom multiplier at this stop. */
  scale: number;
}

export interface MotionSettings {
  type: MotionEffectType;
  direction?: MotionDirection;
  /**
   * Word-tour stops (R12): a camera path baked from the artwork's own
   * OCR word boxes — the view travels to the words that matter. Only
   * meaningful when `type` is 'word-tour'; offsets are canvas
   * fractions so the same project tours identically at any render
   * size. Built by `lib/promo/camera.ts`; not a user-pickable effect.
   */
  tourStops?: MotionTourStop[];
  /**
   * R22 Homecoming: when true, a continuous move (ken-burns, slow
   * zooms, product-focus, dolly-push) blends back to the home
   * framing — identity adjustment, the full artwork uncropped —
   * across its final 20%, instead of ending mid-move. Promo
   * builders set this on hero motions (see applyHomecoming).
   */
  homecoming?: boolean;
  /**
   * 0.5-2, multiplies the effect's displacement/scale/overlay amount (same
   * range and meaning as `AnimationSettings.intensity`). Undefined behaves
   * exactly like 1.
   */
  intensity?: number;
}

export interface TrimSettings {
  /** Seconds into the source media where playback of this item begins. */
  trimStart: number;
  /** Seconds into the source media where playback of this item ends. */
  trimEnd: number;
}

export interface CropSettings {
  /** All four fields are percentages (0-100) of the source media's own dimensions. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ColorGradeSettings {
  /** -100 to 100, 0 = unchanged. Matches BoltVideoApp's VideoClipSettings scale. */
  brightness: number;
  contrast: number;
  saturation: number;
}

// ---------------------------------------------------------------------------
// Media assets — the shared pool every timeline item references by id
// ---------------------------------------------------------------------------

export type MediaAssetKind = 'video' | 'image' | 'audio';

export interface MediaAsset {
  id: string;
  kind: MediaAssetKind;
  /** Storage location (e.g. Firebase Storage path or URL) — populated once Step 5 (Upload) exists. */
  storageUrl: string;
  fileName: string;
  sizeBytes: number;
  mimeType: string;
  /** Seconds. Present for video/audio; absent for image. */
  durationSeconds?: number;
  /** Pixels. Present for video/image; absent for audio. */
  width?: number;
  height?: number;
  createdAt: number;
  /**
   * Background-removal pairing (image assets only) — "final production
   * fix" spec item 4's Original/Background-Removed toggle. Set on the
   * ORIGINAL asset once a processed counterpart exists, so re-toggling
   * doesn't reprocess the image every time. The processed asset points
   * back via `originalAssetId` so the toggle also works starting from
   * the removed-background version. Both are plain MediaAssets in the
   * same `mediaAssets` pool — this is just a same-pool cross-reference,
   * not a parallel asset system.
   */
  backgroundRemovedAssetId?: string;
  /** Set on a background-removed asset, pointing back to the original it was derived from. */
  originalAssetId?: string;
}

// ---------------------------------------------------------------------------
// Timeline items — one discriminated union, five concrete kinds
// ---------------------------------------------------------------------------

interface TimelineItemBase {
  id: string;
  /** Must reference an existing `Track.id` of the matching type — enforced by `validateProject`. */
  trackId: string;
  /** Seconds, absolute position on the master timeline. */
  startTime: number;
  /** Seconds, absolute position on the master timeline. Must be > startTime. */
  endTime: number;
  /**
   * Explicit stacking order among items that overlap in time, independent
   * of which track they're on — higher draws on top. Deliberately a
   * per-item field (not derived from track order) so authors can restack
   * without moving items between tracks. See `getItemDuration` for why
   * duration itself is a derived helper rather than a stored field.
   */
  zIndex: number;
  visible: boolean;
  locked?: boolean;
}

/**
 * PiP shapes (R25 premium set). The first three are the original shapes —
 * their rendered clip regions are unchanged. The rest are drawn from the
 * same path registry (`PIP_SHAPES` in `lib/pip.ts`): one trace function
 * drives the clip, the border stroke, the glow and the picker thumbnails,
 * so a shape can never look different in preview vs export.
 */
export type PipShape =
  | 'circle' | 'rounded' | 'square'
  | 'squircle' | 'diamond' | 'hexagon' | 'star' | 'heart' | 'arch';

export interface PipSettings {
  /** PiP shape. 'circle' = talking-head bubble, 'rounded' = rounded rect, 'square' = plain rect; R25 adds squircle/diamond/hexagon/star/heart/arch. */
  shape: PipShape;
  /** Border width in px (canvas space). 0 = no border. */
  borderWidth: number;
  borderColor: string;
  /**
   * R25 — when true, the border is stroked with the two-stop brand-gold
   * gradient ring instead of the flat `borderColor` (the gradient IS the
   * colour; `borderColor` is kept for when the flag is turned back off).
   * Optional/absent = flat colour, exactly as before.
   */
  ringGradient?: boolean;
  /** Soft drop shadow. */
  shadow: boolean;
  /**
   * R25 — soft coloured glow around the shape (for dark scenes), drawn
   * under the media from the same shape path. Optional/absent = off.
   */
  glow?: boolean;
  /** Glow colour (hex). Absent = brand gold (#FFD100). */
  glowColor?: string;
  /**
   * R29 — "Line up the sound" sync nudge: how many frames the user has
   * shifted this overlay's start by (the shift itself is applied to
   * startTime/endTime, which is what preview and export read — this
   * field is only the bookkeeping that clamps the total to
   * ±PIP_SYNC_NUDGE_MAX_FRAMES project frames). Absent = 0.
   */
  syncNudgeFrames?: number;
  /**
   * R32 Phase 3 — true when this PiP was placed as a camera recording
   * (`addPipOverlay`'s camera path: the dual / two-step pair overlay,
   * or a single camera recording sent to PiP). Persisted at placement
   * so the pair-safe motion cap (`lib/templates/pairMotion`) can still
   * recognise a camera pair when a template is applied long afterwards.
   * Absent on PiPs placed before R32 Phase 3 and on uploaded overlays —
   * for the older camera PiPs, `fit: 'source'` is the legacy signal
   * (only camera placements ever set it).
   */
  fromCamera?: boolean;
  /** True when this video item is a PiP overlay (drawn on top of the main video). */
  isPip: boolean;
  /**
   * R24 framing fit. Absent/'cover' = the legacy framing: the PiP box
   * follows the CANVAS aspect (width = canvasWidth × scale, height =
   * canvasHeight × scale) and the source is cover-cropped into it.
   * 'source' = the box follows the SOURCE aspect (height derived from
   * the width and the source's own aspect), so at crop-zoom 1 the whole
   * source frame is visible — nothing is cropped away. Camera
   * recordings sent to PiP default to 'source' with a rounded shape
   * (see `addPipOverlay` in `lib/pip.ts`); the circle preset stays
   * available and still crops to its square, by the user's choice.
   * Ignored for the 'circle' shape, whose box is a square by design.
   */
  fit?: 'cover' | 'source';
}

/**
 * R24 editor framing fields, shared by video and image items — all
 * OPTIONAL, and absent values reproduce the pre-R24 rendering exactly
 * (no flip, cover-fit centred, zoom 1), so existing projects need no
 * migration. Written by the PiP panel (PiP video items + image
 * overlays) and the item inspector's Flip toggle; consumed ONCE by the
 * shared compositor (`lib/render/compositor.ts`), so preview and export
 * always agree.
 */
export interface FramingSettings {
  /** True = the drawn media is mirrored horizontally (editor Flip toggle). Border/clip/overlays are NOT flipped. */
  flipX?: boolean;
  /**
   * Crop-zoom into the source, 1–3 (clamped by the compositor). 1 =
   * today's cover fit; higher shrinks the source crop window around the
   * current pan position. Independent of the item's `crop` window: the
   * zoom/pan window always stays INSIDE `crop` when one is set (a
   * preset/poster crop is never violated), and inside the source.
   */
  cropZoom?: number;
  /**
   * Pan of the crop window, -1..1 per axis (0/absent = centred, the
   * pre-R24 cover fit). +1 pins the window to the right/bottom edge of
   * its feasible range, -1 to the left/top. An axis with no slack at
   * the current zoom (the window already fills it) ignores its offset.
   */
  cropOffsetX?: number;
  cropOffsetY?: number;
}

/**
 * R32 Phase 4 — pair bookkeeping, carried by BOTH items of a pair
 * (camera pair or imported pair — the tooling is source-agnostic).
 * One shape for every pair: `pairId` groups the two items, `role`
 * says which tile/overlay each item is, `layout` is the pair's
 * current arrangement, and the divider/match/nudge fields are the
 * pair-level state the Pair panel edits. Absent on every item placed
 * before Phase 4 (and on all non-pair items) — legacy camera pairs
 * are recognised by the Phase 3 pair-motion detection instead, and
 * adopting a pair (switching its layout from the panel) writes this
 * bookkeeping then. Bookkeeping only: it never changes how an item
 * renders except through the ordinary item fields the pair helpers
 * also write (`frameRect`, `position`, `scale`, `pip`, `colorGrade`,
 * `volume`, `startTime`/`endTime`).
 */
export type PairLayout = 'pip' | 'split';
export type PairOrientation = 'stacked' | 'side';
export type PairDividerStyle = 'none' | 'white' | 'gold';

export interface PairSettings {
  pairId: string;
  role: 'main' | 'second';
  layout: PairLayout;
  /** Split orientation. Absent = the format default (see pairLayout). */
  orientation?: PairOrientation;
  dividerStyle: PairDividerStyle;
  /** Divider width in canvas px, 0-12. */
  dividerWidthPx: number;
  /**
   * Sync-nudge bookkeeping for the SECOND item, mirroring
   * `PipSettings.syncNudgeFrames`: the shift itself lives in
   * startTime/endTime; this only clamps the cumulative total. On a
   * PiP-layout pair the second item ALSO carries the same value in
   * `pip.syncNudgeFrames` (the two are kept equal by the helpers).
   */
  syncNudgeFrames?: number;
  /** Match clips (pair colour match) currently applied to the pair. */
  matchOn?: boolean;
  /**
   * On the SECOND item only: its colour grade from BEFORE Match
   * clips was applied (`null` = it had no grade), so turning Match
   * off restores it exactly. Absent while match is off.
   */
  preMatchGrade?: ColorGradeSettings | null;
}

/**
 * R32 Phase 4 — an explicit on-canvas box for an item, in percentages
 * of the canvas (x/y = left/top edge, w/h = size). This is the ONE
 * minimal compositor extension Phase 4 needed, and it is needed
 * provably: a video item's box is `canvas × scale` on BOTH axes (or,
 * for a source-fit PiP, the source's aspect at a chosen width), and
 * an image item's box is a width plus the source/crop aspect — no
 * combination of position/scale/fit expresses a half-canvas tile
 * whose aspect is neither the canvas's nor the source's (a stacked
 * tile on 1080×1920 is 1080×960, aspect 1.125, while the canvas is
 * 0.5625 and a 16:9 source is 1.778). When `frameRect` is present
 * the shared compositor draws the item into exactly that box (cover-
 * cropped, with the item's cropZoom/cropOffset focal controls acting
 * inside it, exactly as in any other box) in preview AND export;
 * absent = every pre-Phase-4 rendering rule, unchanged.
 */
export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface VideoTimelineItem extends TimelineItemBase, Transform, TrimSettings, FramingSettings {
  type: 'video';
  mediaAssetId: string;
  /** R32 Phase 4 — pair bookkeeping (see PairSettings). */
  pair?: PairSettings;
  /** R32 Phase 4 — explicit tile box for split pairs (see FrameRect). */
  frameRect?: FrameRect;
  /** Playback speed multiplier. 1 = normal. */
  speed: number;
  reverse: boolean;
  /** This clip's own embedded audio volume (0-1), independent of any Audio track. */
  volume: number;
  muted: boolean;
  crop?: CropSettings;
  colorGrade?: ColorGradeSettings;
  fade?: FadeSettings;
  /**
   * R40 P-22 — "Line up the sound" for a MAIN clip: how many frames the
   * user has shifted this clip by (the shift itself is applied to
   * startTime/endTime — the same translation the PiP/pair nudges use —
   * which is what preview and export read, so the two always agree;
   * this field is only the bookkeeping that clamps the cumulative
   * total to ±15 project frames). A main clip's sound is part of the
   * clip itself, so the nudge moves the whole clip against the other
   * clips — that relative shift is what lines its sound up. Absent = 0.
   */
  mainSyncNudgeFrames?: number;
  /** PiP overlay settings. Absent = normal full-frame video. */
  pip?: PipSettings;
  animation?: AnimationSettings;
  /** "Final production fix" spec item 8 — see `MotionSettings`'s doc comment. Video's own motion (e.g. a subtle Ken Burns treatment layered on top of the clip's normal playback). */
  motion?: MotionSettings;
  /** Phase 2.3 — keyframe-lite end transform; see `EndTransformSettings`. */
  endTransform?: EndTransformSettings;
}

export interface ImageTimelineItem extends TimelineItemBase, Transform, FramingSettings {
  type: 'image';
  mediaAssetId: string;
  /** R32 Phase 4 — pair bookkeeping (see PairSettings). */
  pair?: PairSettings;
  /** R32 Phase 4 — explicit tile box for split pairs (see FrameRect). */
  frameRect?: FrameRect;
  /**
   * Covers PNG/JPG overlays, logos, watermarks, graphics, stickers, and
   * promotional artwork alike — a watermark is just an ImageTimelineItem on
   * a track named "Watermark", never a special-cased global setting.
   */
  role: 'overlay' | 'watermark' | 'logo' | 'sticker' | 'photo' | 'graphic';
  /**
   * Templates v3 — same `ColorGradeSettings` shape video items have
   * always carried (see `VideoTimelineItem.colorGrade`); templates apply
   * named grades to slotted photos as well as clips. Consumed by the
   * shared compositor (`colorGradeToFilter` in `lib/grades.ts`) in both
   * preview and export. Absent = ungraded, exactly the pre-v3 behavior.
   */
  colorGrade?: ColorGradeSettings;
  /**
   * R51 — backdrop fill: this item is a dimmed copy of the artwork
   * filling the stage BEHIND the hero (stage backdrop, parallax
   * backdrop, promo card-phase backdrop). The compositor draws it
   * blurred + overscanned so none of the artwork's own text stays
   * legible in the fill — a sharp dimmed copy echoes the flyer's
   * printed lines (its ticket line appeared twice in one frame).
   * Absent = sharp, exactly the pre-R51 behaviour.
   */
  backdropBlur?: boolean;
  /**
   * Source crop window (percentages of the source's own dimensions —
   * same `CropSettings` shape video items carry). Consumed by the shared
   * compositor in preview + export: only the window is drawn, and the
   * item's box follows the window's aspect. Written by preset applies
   * (frame crops) and the reframe picker. Absent = the whole image.
   */
  crop?: CropSettings;
  motion?: MotionSettings;
  fade?: FadeSettings;
  animation?: AnimationSettings;
  /** Phase 2.3 — keyframe-lite end transform; see `EndTransformSettings`. */
  endTransform?: EndTransformSettings;
}

export interface TextTimelineItem extends TimelineItemBase, Transform {
  type: 'text';
  text: string;
  /**
   * R42 Phase D — set on placeholder texts a template apply created
   * (the template's id). Template-owned texts are replaced wholesale
   * by the next full-template apply; user-authored texts never carry
   * this field and are never touched by an apply. Additive only.
   */
  templateId?: string;
  role: 'title' | 'lower-third' | 'overlay' | 'subtitle';
  font: string;
  fontSize: number;
  color: string;
  fade?: FadeSettings;
  animation?: AnimationSettings;
}

/** Word-level timing, relative to the item's own `startTime` (0 = synced to item start). */
export interface CaptionWordTiming {
  text: string;
  /** Seconds, relative to this CaptionTimelineItem's startTime. */
  start: number;
  /** Seconds, relative to this CaptionTimelineItem's startTime. */
  end: number;
}

export interface CaptionTimelineItem extends TimelineItemBase {
  type: 'caption';
  words: CaptionWordTiming[];
  /** References a named style (riddimroom-caption's CaptionStyle shape) rather than embedding one. */
  captionStyleId: string;
  /** R19 size system: multiplier over the style's authored size
      (S 0.8 / M 1 / L 1.25 / XL 1.55). Absent = M. The rendered px
      also scale with canvas width, so a cue looks the same at any
      render size. */
  sizeScale?: number;
  /** R19 placement zone. Absent = 'bottom' (the safe-area anchor). */
  anchorY?: 'bottom' | 'middle' | 'top';
  /**
   * R51 — per-cue anchor pin as a fraction of canvas height,
   * overriding the zone's global safe-area fraction. For 'top' it
   * pins the FIRST line's centre; for 'bottom' the LAST line's
   * centre. The promo converter sets it from the artwork's letterbox
   * band so a cue sits inside the clear band above/below the art
   * instead of climbing over the flyer's own printed lines.
   * Absent = the zone's safe-area default (pre-R51 behaviour).
   */
  anchorFraction?: number;
  /**
   * R42 Phase C — caption-motion override (see lib/captions/motion.ts):
   * a kind forces that entrance, 'off' renders the old hard cut, and
   * absent follows the caption style's own animation hint. The exit
   * is not overridable — every cue fades out.
   */
  animation?: 'off' | 'fade' | 'pop' | 'rise' | 'slam' | 'stack' | 'pulse';
  /**
   * R55 — entrance duration override in seconds: when set, the
   * cue's block entrance (see computeCaptionPhase) completes within
   * this window instead of the motion kind's catalog duration. The
   * promo converter sets it on finale cues (sub/CTA) under the
   * caption readability law — a cue the viewer must READ may not
   * spend its first stretch fading in. Absent = the kind's own
   * entrance duration (pre-R55 behaviour everywhere else).
   */
  enterSeconds?: number;
  source: 'ai' | 'manual';
  /**
   * Always true in this data model — captions remain editable structured
   * data (this type) all the way to final render/export, per the approved
   * architecture. Burned-in pixels are an export-time concern, not part of
   * the project document.
   */
  editable: true;
}

export interface AudioTimelineItem extends TimelineItemBase, TrimSettings {
  type: 'audio';
  mediaAssetId: string;
  role: 'original' | 'music' | 'voiceover' | 'sfx';
  /** 0-1. */
  volume: number;
  muted: boolean;
  fade: FadeSettings;
  /**
   * Tweaks round — "Loop to fill project" (see `loopAudioToProjectEnd` in
   * `lib/timeline/utils.ts`). When true, the item's timeline span may be
   * LONGER than its trim window: both render paths (PreviewPane,
   * canvas2dRenderer) wrap the source position inside
   * `[trimStart, trimEnd)` via `computeLoopedSourceTime` instead of
   * playing the source once and falling silent. Absent/false = the
   * pre-existing play-once behavior, so old projects need no migration.
   */
  loop?: boolean;
}

export type TimelineItem =
  | VideoTimelineItem
  | ImageTimelineItem
  | TextTimelineItem
  | CaptionTimelineItem
  | AudioTimelineItem;

/** Maps each TimelineItem's `type` to the one `TrackType` it's allowed to sit on. */
export const ITEM_TYPE_TO_TRACK_TYPE: Record<TimelineItem['type'], TrackType> = {
  video: 'video',
  image: 'image',
  text: 'text',
  caption: 'caption',
  audio: 'audio',
};

// ---------------------------------------------------------------------------
// Project — the Firestore-shaped document root
// ---------------------------------------------------------------------------

/**
 * Bumped whenever this shape changes in a way old documents can't be read
 * as-is, so `deserializeProject` can branch on it later. Starts at 1 since
 * this is the first version of the schema.
 */
export const TIMELINE_SCHEMA_VERSION = 1;

/**
 * R42 Phase D — the template contract: a full template the project is
 * living under. Set by a full-template apply (and by the Dashboard's
 * Start-from-a-template door), cleared by an explicit Release. While
 * it is set, media added to the main track is fitted to the template's
 * slots (see lib/templates/contract.ts) and the Step 2 badge shows
 * the contract's state. Hooks never set it — they are insertions,
 * not contracts. Additive only: older projects have no field and
 * simply have no contract.
 */
export interface AppliedTemplate {
  templateId: string;
  /** Slotted item id → the slot index it was fitted to (a merged run's first slot, when slots were merged). */
  slotByItemId: Record<string, number>;
  /** Epoch milliseconds of the apply that set (or last refreshed) the contract. */
  appliedAt: number;
}

export interface Project {
  id: string;
  /** Firebase Auth uid of the owning user — matches Step 2's UserProfile.uid, not duplicated data. */
  ownerUid: string;
  name: string;
  schemaVersion: number;
  tracks: Track[];
  items: TimelineItem[];
  /** Shared pool of uploaded media, referenced by id from items — never embedded per-item. */
  mediaAssets: Record<string, MediaAsset>;
  /** Pixels. Matches BoltVideoApp's ExportSettings resolution concept, fixed per-project here. */
  canvasWidth: number;
  canvasHeight: number;
  frameRate: number;
  /** Epoch milliseconds. */
  createdAt: number;
  updatedAt: number;
  /**
   * v1 licensing: when true, the compositor draws a small "RiddimRoom Studio"
   * watermark (free tier). Paid lifetime projects set this false.
   * Defaults to true for backwards compat with pre-v1 projects (which have no field).
   */
  watermarkEnabled?: boolean;
  /**
   * Dashboard poster (polish batch 2): a small JPEG data URL generated at
   * save time from the project's first video/image asset (see
   * `lib/media/thumbnails.ts`), rendered as the project card's cover on
   * the dashboard. Purely cosmetic — absent on projects saved before this
   * existed, projects with no visual media, or whenever the media couldn't
   * be decoded CORS-clean.
   */
  posterDataUrl?: string;
  /**
   * R42 Phase B — recycle bin: epoch milliseconds when the owner
   * deleted this project from the Dashboard, absent while the project
   * is live. Deleting is a move to "Recently deleted" (restorable for
   * 30 days — see lib/projects/persistence.ts); permanent erasure is
   * the separate `deleteProjects`. Additive only: older projects have
   * no field and read as live.
   */
  deletedAt?: number;
  /** R42 Phase D — the living template contract, when one is active. */
  appliedTemplate?: AppliedTemplate;
}

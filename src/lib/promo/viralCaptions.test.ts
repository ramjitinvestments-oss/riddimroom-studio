import { describe, it, expect } from 'vitest';
import { convertPromoTextToCaptions, wordTimingsForLine } from './viralCaptions';
import {
  buildCountdownProject, buildKineticProject, buildLineupProject, buildLogoProject,
  buildNewsflashProject, buildSlamProject, buildStackProject, buildVersusProject,
  type PromoRecipeId, type PromoTexts,
} from './recipes';
import { tilingBands } from './analyze';
import { applyHomecoming, applyStageBackdrop } from './camera';
import { enforceTextLayout } from './layout';
import { createDefaultProject } from '../projects/persistence';
import { validateProject } from '../timeline/validation';
import type { MediaAsset, Project } from '../../types/timeline';

const asset: MediaAsset = {
  id: 'art1', type: 'image', fileName: 'poster.png', fileSize: 10, mimeType: 'image/png',
  storageUrl: 'https://example.com/poster.png', width: 1080, height: 1920,
} as unknown as MediaAsset;

describe('wordTimingsForLine', () => {
  it('words land on beats when the counts match', () => {
    const words = wordTimingsForLine('ONE NIGHT TWO SOUNDS', 2.4, [0, 0.6, 1.2, 1.8]);
    expect(words.map((w) => w.start)).toEqual([0, 0.6, 1.2, 1.8]);
    expect(words[3].end).toBe(2.4);
  });

  it('more beats than words: words fire on the first beats, the last one holds', () => {
    const words = wordTimingsForLine('TICKETS OUT NOW', 4.4, [0.36, 0.86, 1.36, 1.86, 2.36]);
    expect(words.map((w) => w.start)).toEqual([0.36, 0.86, 1.36]);
    expect(words[2].end).toBe(4.4);
  });

  it('a lone dash is not a word', () => {
    const words = wordTimingsForLine('SAT - DEC 20', 2, []);
    expect(words.map((w) => w.text)).toEqual(['SAT', 'DEC', '20']);
  });

  it('no beats: the window splits evenly', () => {
    const words = wordTimingsForLine('TICKETS OUT NOW', 1.5, []);
    expect(words.map((w) => w.start)).toEqual([0, 0.5, 1]);
    expect(words[2].end).toBe(1.5);
  });

  it('words never run backwards and always cover the window', () => {
    const words = wordTimingsForLine('A B C D E', 3, [0.2, 0.9]);
    for (let i = 1; i < words.length; i++) expect(words[i].start).toBeGreaterThanOrEqual(words[i - 1].start);
    expect(words[words.length - 1].end).toBe(3);
  });

  it('R50: a raw-float duration that rounds up never pushes the last word past the cue', () => {
    // The 15s-layout failure: duration 0.5999999999999996, whose
    // 3-decimal rounding is 0.6 — the old code emitted end 0.6 and
    // the zero-tolerance validator rejected the whole project.
    const duration = 0.5999999999999996;
    const words = wordTimingsForLine('TICKETS: LINK IN BIO', duration, []);
    expect(words).toHaveLength(4);
    expect(words[3].end).toBeLessThanOrEqual(duration);
    for (const w of words) {
      expect(w.start).toBeGreaterThanOrEqual(0);
      expect(w.start).toBeLessThan(duration);
      expect(w.end).toBeLessThanOrEqual(duration);
      expect(w.end).toBeGreaterThan(w.start);
    }
  });
});

describe('convertPromoTextToCaptions', () => {
  it('the slam hook becomes a beat-timed caption; design text stays', () => {
    const base = createDefaultProject('u1', 'Viral', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, {
      hook1: 'ONE NIGHT.', hook2: 'TWO SOUNDS.', sub: 'SAT - DEC 20', cta: 'TICKETS OUT NOW',
    }, { duration: 12 });
    const beats = Array.from({ length: 24 }, (_, i) => i * 0.5);
    const out = convertPromoTextToCaptions(project, ['ONE NIGHT.', 'TWO SOUNDS.', 'SAT - DEC 20', 'TICKETS OUT NOW'], beats);
    const captions = out.items.filter((i) => i.type === 'caption');
    expect(captions.length).toBeGreaterThanOrEqual(2);
    const hook = captions.find((c) => c.type === 'caption' && c.words.map((w) => w.text).join(' ').includes('NIGHT'));
    expect(hook).toBeTruthy();
    if (hook && hook.type === 'caption') {
      expect(hook.captionStyleId).toBe('viral-gold-pop');
      expect(hook.words.length).toBe(2);
      expect(hook.words[0].start).toBeGreaterThanOrEqual(0); // first beat inside the window, relative
      expect(hook.words[0].start).toBeLessThanOrEqual(0.5);
    }
    // The converted text items are gone (no double-render).
    const textsLeft = out.items.filter((i) => i.type === 'text');
    for (const t of textsLeft) {
      if (t.type === 'text') expect(['ONE NIGHT.', 'TWO SOUNDS.']).not.toContain(t.text);
    }
  });

  it('R19: the size tier lands on the converted captions', () => {
    const project = buildSlamProject(createDefaultProject('u1', 'T', 1080, 1920, { watermarkEnabled: false }), asset, { hook1: 'ONE NIGHT.' }, { duration: 12 });
    const out = convertPromoTextToCaptions(project, ['ONE NIGHT.'], [], 'viral-gold-pop', 1.25);
    const caps = out.items.filter((i) => i.type === 'caption');
    expect(caps.length).toBeGreaterThan(0);
    for (const c of caps) if (c.type === 'caption') expect(c.sizeScale).toBe(1.25);
  });

  it('R53 role treatments: short hook slams, long hook stacks, sub stacks, CTA pulses', () => {
    const base = createDefaultProject('u1', 'Roles', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, {
      hook1: 'ONE NIGHT.', hook2: 'TWO SOUNDS.', sub: 'SAT - DEC 20', cta: 'TICKETS OUT NOW',
    }, { duration: 12 });
    const fields = ['ONE NIGHT.', 'TWO SOUNDS.', 'SAT - DEC 20', 'TICKETS OUT NOW'];
    const out = convertPromoTextToCaptions(project, fields, [], 'viral-gold-pop', 1, ['hook', 'hook', 'sub', 'cta']);
    const caps = out.items.filter((i) => i.type === 'caption') as Array<{ words: Array<{ text: string }>; animation?: string }>;
    const byText = (t: string) => caps.find((c) => c.words.map((w) => w.text).join(' ').includes(t));
    expect(byText('NIGHT')?.animation).toBe('slam'); // hook, 2 words
    expect(byText('SOUNDS')?.animation).toBe('slam'); // hook, 2 words
    expect(byText('DEC')?.animation).toBe('stack'); // sub
    expect(byText('TICKETS')?.animation).toBe('pulse'); // cta
  });

  it('R53 role treatments: a hook longer than two words stacks instead of slamming', () => {
    const base = createDefaultProject('u1', 'LongHook', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, { hook1: 'ONE NIGHT ONLY LIVE' }, { duration: 12 });
    const out = convertPromoTextToCaptions(project, ['ONE NIGHT ONLY LIVE'], [], 'viral-gold-pop', 1, ['hook']);
    const caps = out.items.filter((i) => i.type === 'caption') as Array<{ animation?: string }>;
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((c) => c.animation === 'stack')).toBe(true);
  });

  it('R53: without fieldRoles every converted cue keeps animation unset (pre-R53 behaviour)', () => {
    const base = createDefaultProject('u1', 'NoRoles', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, {
      hook1: 'ONE NIGHT.', hook2: 'TWO SOUNDS.', sub: 'SAT - DEC 20', cta: 'TICKETS OUT NOW',
    }, { duration: 12 });
    const out = convertPromoTextToCaptions(project, ['ONE NIGHT.', 'TWO SOUNDS.', 'SAT - DEC 20', 'TICKETS OUT NOW'], []);
    const caps = out.items.filter((i) => i.type === 'caption') as Array<{ animation?: string }>;
    expect(caps.length).toBeGreaterThan(0);
    expect(caps.every((c) => c.animation === undefined)).toBe(true);
  });

  it('no matching field text: the project passes through untouched', () => {
    const base = createDefaultProject('u1', 'Plain', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, { hook1: 'HELLO', hook2: '', sub: '', cta: '' }, { duration: 8 });
    expect(convertPromoTextToCaptions(project, ['SOMETHING ELSE'], [])).toBe(project);
  });
});

/* R50 sweep: every recipe PromoPage offers × every length it offers
   (10/12/15s — the duration chips in PromoPage) × both real flyers'
   field texts, built the way PromoPage builds (recipe builder →
   stage backdrop / homecoming / text layout → caption conversion,
   no track so no beats) and validated whole. Any caption timing
   that escapes its cue fails the project at save — this pins that
   no recipe/length/text combination can produce one. */
function sweepAsset(id: string, width: number, height: number): MediaAsset {
  return {
    id, kind: 'image', storageUrl: `https://example.com/${id}.png`, fileName: `${id}.png`,
    sizeBytes: 1000, mimeType: 'image/png', width, height, createdAt: 0,
  } as unknown as MediaAsset;
}

function buildPromoForSweep(recipe: PromoRecipeId, texts: PromoTexts, duration: number): Project {
  let project = createDefaultProject('u1', 'Sweep', 1080, 1920, { watermarkEnabled: false });
  const opts = { duration };
  const art = sweepAsset('art', 1080, 1920);
  switch (recipe) {
    case 'slam':
      project = buildSlamProject(project, art, texts, { ...opts, variant: 'slam' });
      break;
    case 'spin-slam':
      project = buildSlamProject(project, art, texts, { ...opts, variant: 'spin' });
      break;
    case 'countdown':
      project = buildCountdownProject(project, art, texts, opts);
      break;
    case 'newsflash':
      project = buildNewsflashProject(project, art, texts, opts);
      break;
    case 'versus':
      project = buildVersusProject(project, sweepAsset('va', 900, 900), sweepAsset('vb', 900, 900), texts, opts);
      break;
    case 'lineup':
      project = buildLineupProject(project, [
        { asset: sweepAsset('poster', 1080, 1350), name: 'POSTER' },
        { asset: sweepAsset('solo1', 800, 1000), name: 'SOLO ONE' },
        { asset: sweepAsset('solo2', 800, 1000), name: 'SOLO TWO' },
      ], texts, opts);
      break;
    case 'flyer-stack':
      project = buildStackProject(project, [sweepAsset('s1', 800, 1000), sweepAsset('s2', 800, 1000), sweepAsset('s3', 800, 1000)], texts, opts);
      break;
    case 'logo-build': {
      const strips = tilingBands(3).map((band, i) => ({
        asset: sweepAsset(`strip${i}`, 1080, Math.max(40, Math.round(1920 * (band.y1 - band.y0)))), band,
      }));
      project = buildLogoProject(project, strips, texts, opts);
      break;
    }
    default: {
      const slices = tilingBands(5).map((band, i) => ({
        asset: sweepAsset(`band${i}`, 1080, Math.max(40, Math.round(1920 * (band.y1 - band.y0)))), band,
      }));
      project = buildKineticProject(project, art, slices, texts, opts);
      break;
    }
  }
  project = applyStageBackdrop(project);
  project = applyHomecoming(project);
  project = enforceTextLayout(project);
  return convertPromoTextToCaptions(
    project,
    [texts.hook1 ?? '', texts.hook2 ?? '', texts.sub ?? '', texts.cta ?? ''],
    [],
  );
}

describe('R50 sweep — every recipe × every offered length validates after caption conversion', () => {
  const recipes: PromoRecipeId[] = [
    'kinetic-build', 'logo-build', 'slam', 'spin-slam',
    'countdown', 'newsflash', 'lineup', 'versus', 'flyer-stack',
  ];
  const lengths = [10, 12, 15];
  const fieldSets: Array<{ label: string; texts: PromoTexts }> = [
    {
      label: 'Filmstar',
      texts: { hook1: 'PARTY LIKE', hook2: 'FILMSTAR', cta: 'TICKETS: LINK IN BIO', sub: 'ONE NIGHT ONLY' },
    },
    {
      label: "S'mores",
      texts: {
        hook1: 'SUNDAY JANUARY 3RD', hook2: 'PALMS ROYAL',
        sub: 'WITH TOP DJS SPINNING LIVE', cta: 'GET TICKETS: WWW.EVENTBRITE.COM',
      },
    },
  ];
  for (const { label, texts } of fieldSets) {
    for (const recipe of recipes) {
      for (const duration of lengths) {
        it(`${label} / ${recipe} / ${duration}s: zero validation errors`, () => {
          const project = buildPromoForSweep(recipe, texts, duration);
          // The sweep is not vacuous: the conversion really ran.
          expect(project.items.some((i) => i.type === 'caption')).toBe(true);
          const result = validateProject(project);
          expect(result.errors).toEqual([]);
          expect(result.valid).toBe(true);
        });
      }
    }
  }
});

describe('R51 caption placement — converted cues live in the letterbox bands', () => {
  it("kinetic S'mores: hooks pin to the top band; sub/CTA pin below the finale card", () => {
    const art = sweepAsset('smores', 1136, 1408);
    const slices = tilingBands(5).map((band, i) => ({
      asset: sweepAsset(`sb${i}`, 1136, Math.max(40, Math.round(1408 * (band.y1 - band.y0)))), band,
    }));
    const texts = {
      hook1: "S'MORES", hook2: '& SOCA',
      sub: 'SUNDAY JANUARY 3RD · PALMS ROYAL', cta: 'TICKETS: SMORESANDSOCA.EVENTBRITE.COM',
    };
    let project = buildKineticProject(
      createDefaultProject('u1', 'V', 1080, 1920, { watermarkEnabled: false }),
      art, slices, texts, { duration: 15 },
    );
    project = applyStageBackdrop(project);
    project = applyHomecoming(project);
    project = enforceTextLayout(project);
    const out = convertPromoTextToCaptions(
      project,
      [texts.hook1, texts.hook2, texts.sub, texts.cta],
      [],
    );
    const caps = out.items.filter((i) => i.type === 'caption') as Array<{
      words: Array<{ text: string }>; anchorY?: string; anchorFraction?: number;
    }>;
    expect(caps.length).toBe(4);
    const byText = (t: string) => caps.find((c) => c.words.map((w) => w.text).join(' ').includes(t))!;
    const H = 1920;
    const artTopPx = (H - (1080 * 1408) / 1136) / 2; // ≈ 290px — the fit art starts here
    const cardBottomPx = 0.42 * H + (1080 * 0.8 * (1408 / 1136)) / 2; // ≈ 1342px — the finale card ends here

    const hook = byText("S'MORES");
    expect(hook.anchorY).toBe('top');
    expect(hook.anchorFraction).toBeDefined();
    expect(hook.anchorFraction! * H).toBeLessThan(artTopPx);
    expect(byText('SOCA').anchorY).toBe('top');

    const sub = byText('SUNDAY');
    expect(sub.anchorY).toBe('bottom');
    const subPin = sub.anchorFraction! * H;
    expect(subPin).toBeGreaterThan(cardBottomPx);
    // Two-line reach at the viral style's 88px face: the block's top
    // edge still lands below the card, clear of its printed footer.
    expect(subPin - (2 - 1) * 88 * 1.28 - 88 * 0.7).toBeGreaterThan(cardBottomPx);

    const cta = byText('TICKETS');
    expect(cta.anchorY).toBe('bottom');
    expect(cta.anchorFraction! * H).toBeGreaterThan(cardBottomPx);
  });
});

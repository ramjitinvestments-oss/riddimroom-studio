import { describe, it, expect } from 'vitest';
import {
  applyCaptionReadability, captionReadingFloorSeconds, convertPromoTextToCaptions,
  FINALE_CAPTION_ENTER_SECONDS, transitionHitTimes, wordTimingsForLine,
} from './viralCaptions';
import { syntheticPulseForSkin } from './pulse';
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

/* R55 — the caption readability law. Measured defect (owner's phone
   export of the R54 build): the 37-char CTA held a 0.6s window,
   started 0.23s after the card snap, and its URL word landed 0.577s
   into that window. The four rules below are the fix. */
describe('R55 caption readability law', () => {
  const CTA = 'TICKETS: SMORESANDSOCA.EVENTBRITE.COM';
  const SUB = 'SUNDAY JANUARY 3RD · PALMS ROYAL';

  it('rule 1: the reading floor scales with length; 30+ chars hold at least 2.5s', () => {
    expect(captionReadingFloorSeconds("S'MORES")).toBe(1.4); // 7 chars → the minimum
    expect(captionReadingFloorSeconds('ONE NIGHT ONLY')).toBe(1.4); // 14 chars → still the minimum
    expect(captionReadingFloorSeconds('GET TICKETS: WWW.EVENTBRITE.COM')).toBe(2.5); // 30 chars → long-text floor
    expect(captionReadingFloorSeconds(CTA)).toBe(2.5); // 37 chars
    expect(captionReadingFloorSeconds(SUB)).toBe(2.5); // 32 chars
    expect(captionReadingFloorSeconds('X'.repeat(100))).toBe(4.5); // the per-char slope past the long floor
  });

  it('rule 1 (pass level): a lone long cue is extended to its floor', () => {
    const out = applyCaptionReadability(
      [{ startTime: 0, endTime: 0.6 }],
      [{ text: CTA, role: 'cta' }],
      [],
      3,
    );
    expect(out).toEqual([{ startTime: 0, endTime: 2.5 }]);
  });

  it('rules 1+2+3 (pass level): the finale pair flips, floors hold, the card hit is cleared', () => {
    // The R54 hero's serialized finale: CTA [9.231, 9.831] then sub
    // [9.911, 15.000], with the card snap at 9.000.
    const out = applyCaptionReadability(
      [
        { startTime: 9.231, endTime: 9.831 },
        { startTime: 9.911, endTime: 15 },
      ],
      [
        { text: CTA, role: 'cta' },
        { text: SUB, role: 'sub' },
      ],
      [9.0],
      15,
    );
    // Sub first (it took the earlier window), CTA last at the end.
    expect(out[1]).toEqual({ startTime: 9.3, endTime: 11.8 }); // the sub's lawful window
    expect(out[0]).toEqual({ startTime: 11.88, endTime: 15 }); // the CTA's lawful window
    expect(out[0].endTime - out[0].startTime).toBeGreaterThanOrEqual(2.5);
    expect(out[1].endTime - out[1].startTime).toBeGreaterThanOrEqual(2.5);
  });

  it('rule 3 (pass level): a start inside a hit zone shifts to the nearest legal edge', () => {
    const out = applyCaptionReadability(
      [{ startTime: 8.8, endTime: 10 }],
      [{ text: 'SHORT', role: 'hook' }],
      [9.0],
      12,
    );
    expect(out[0].startTime).toBe(8.7); // 0.1 away, vs 0.5 to the later edge
    expect(out[0].endTime).toBe(10.2); // extended to the 1.4s floor first
  });

  it('rule 3 (pass level): an end inside a hit zone shifts without breaking the floor', () => {
    const out = applyCaptionReadability(
      [{ startTime: 7, endTime: 8.85 }],
      [{ text: 'MEDIUM TEXT HERE', role: 'hook' }],
      [9.0],
      12,
    );
    expect(out).toEqual([{ startTime: 7, endTime: 8.7 }]);
  });

  it("rule 3 (pass level): the closing cue's end at the final frame is a hold, exempt from the guard", () => {
    const out = applyCaptionReadability(
      [{ startTime: 12, endTime: 15 }],
      [{ text: CTA, role: 'cta' }],
      [14.9],
      15,
    );
    expect(out[0].endTime).toBe(15);
    expect(out[0].startTime).toBe(12);
  });

  it('transitionHitTimes finds exactly the flash / snap-zoom entrances', () => {
    const art = sweepAsset('smores', 1136, 1408);
    const slices = tilingBands(5).map((band, i) => ({
      asset: sweepAsset(`th${i}`, 1136, Math.max(40, Math.round(1408 * (band.y1 - band.y0)))), band,
    }));
    const pulse = syntheticPulseForSkin('dancehall-raw', 15);
    const project = buildKineticProject(
      createDefaultProject('u1', 'Hits', 1080, 1920, { watermarkEnabled: false }),
      art, slices, { hook1: "S'MORES", hook2: '& SOCA', sub: SUB, cta: CTA },
      { duration: 15, pulse },
    );
    const hits = transitionHitTimes(project);
    const entrances = project.items
      .filter((i) => i.type === 'image')
      .map((i) => (i as { animation?: { entrance?: string } }).animation?.entrance);
    expect(entrances.filter((e) => e === 'flash')).toHaveLength(2); // stage + lock plate
    expect(entrances.filter((e) => e === 'snap-zoom')).toHaveLength(1); // the card
    expect(hits).toHaveLength(3);
    expect(hits).toContain(1.731); // openEnd, on the 104 BPM grid
    expect(hits).toContain(9); // cardStart
    expect(hits).toEqual([...hits].sort((a, b) => a - b));
  });

  /** Build the hero the way PromoPage does (recipe → backdrop →
      homecoming → layout → conversion on the pulse grid). */
  function buildHero(name: 'smores' | 'filmstar', duration: number) {
    const texts = name === 'smores'
      ? { hook1: "S'MORES", hook2: '& SOCA', sub: SUB, cta: CTA }
      : {
          hook1: 'PARTY LIKE', hook2: 'A FILMSTAR',
          sub: 'WEDNESDAY NOVEMBER 25TH · RUM JUNGLE ORLANDO',
          cta: 'TICKETS: PARTYLIKEAFILMSTAR.EVENTBRITE.COM',
        };
    const art = sweepAsset(name, 1136, 1408);
    const slices = tilingBands(5).map((band, i) => ({
      asset: sweepAsset(`${name}${i}`, 1136, Math.max(40, Math.round(1408 * (band.y1 - band.y0)))), band,
    }));
    const pulse = syntheticPulseForSkin('dancehall-raw', duration);
    let project = buildKineticProject(
      createDefaultProject('u1', 'Hero', 1080, 1920, { watermarkEnabled: false }),
      art, slices, texts, { duration, pulse },
    );
    project = applyStageBackdrop(project);
    project = applyHomecoming(project);
    project = enforceTextLayout(project);
    const hits = transitionHitTimes(project);
    const out = convertPromoTextToCaptions(
      project,
      [texts.hook1, texts.hook2, texts.sub, texts.cta],
      pulse.beats,
      undefined,
      1,
      ['hook', 'hook', 'sub', 'cta'],
    );
    const caps = out.items
      .filter((i) => i.type === 'caption')
      .map((c) => c as unknown as {
        startTime: number; endTime: number; animation?: string; enterSeconds?: number;
        words: Array<{ text: string; start: number; end: number }>;
      })
      .sort((a, b) => a.startTime - b.startTime);
    return { caps, hits, duration };
  }

  const capText = (c: { words: Array<{ text: string }> }) => c.words.map((w) => w.text).join(' ');

  it("the S'mores 15s hero: lawful windows, CTA last and held to 15.0", () => {
    const { caps, hits } = buildHero('smores', 15);
    expect(caps).toHaveLength(4);
    const [hook1, hook2, sub, cta] = caps;
    expect(capText(hook1)).toContain("S'MORES");
    expect(hook1.startTime).toBe(0.577);
    expect(hook1.endTime).toBe(2.031); // floor-extended, then guard-shifted off the 1.731 flash
    expect(capText(hook2)).toContain('SOCA');
    expect(hook2.startTime).toBe(2.111);
    expect(capText(sub)).toContain('SUNDAY');
    expect(sub.startTime).toBe(9.3); // guard: the card snap at 9.0 owns its moment
    expect(sub.endTime).toBe(11.8);
    expect(capText(cta)).toContain('EVENTBRITE');
    expect(cta.startTime).toBe(11.88);
    expect(cta.endTime).toBe(15); // held to the final frame
    expect(cta.endTime - cta.startTime).toBeGreaterThanOrEqual(2.5);
    // Rule 4: finale cues carry the fast entrance; hooks do not.
    expect(sub.enterSeconds).toBe(FINALE_CAPTION_ENTER_SECONDS);
    expect(cta.enterSeconds).toBe(FINALE_CAPTION_ENTER_SECONDS);
    expect(hook1.enterSeconds).toBeUndefined();
    expect(hook2.enterSeconds).toBeUndefined();
    // The R53 role treatments survive the retiming.
    expect(hook1.animation).toBe('slam');
    expect(sub.animation).toBe('stack');
    expect(cta.animation).toBe('pulse');
    // Guard: no boundary of any cue inside any hit's ±0.3s zone
    // (the closing end at 15.0 is the held exemption).
    for (const c of caps) {
      for (const h of hits) {
        expect(Math.abs(c.startTime - h)).toBeGreaterThanOrEqual(0.3 - 1e-9);
        if (c.endTime < 15) expect(Math.abs(c.endTime - h)).toBeGreaterThanOrEqual(0.3 - 1e-9);
      }
    }
    // The CTA's URL word lands on the window's first beats (the
    // R17 word rule) and then holds at full strength for seconds —
    // in the R54 build it was visible for ~0.02s.
    const urlWord = cta.words[cta.words.length - 1];
    expect(cta.endTime - (cta.startTime + urlWord.start)).toBeGreaterThanOrEqual(2.25);
  });

  it("the Filmstar 12s witness: floors fit by borrowing the build's quiet time", () => {
    const { caps, hits, duration } = buildHero('filmstar', 12);
    expect(caps).toHaveLength(4);
    const [, , sub, cta] = caps;
    expect(capText(sub)).toContain('WEDNESDAY');
    expect(capText(cta)).toContain('EVENTBRITE');
    // The 12s finale (4.8s) cannot hold two 2.5s floors — the sub
    // starts earlier, before the card lands; the floor wins.
    expect(sub.startTime).toBeLessThan(7.2);
    expect(sub.endTime - sub.startTime).toBeGreaterThanOrEqual(2.5);
    expect(cta.endTime).toBe(duration);
    expect(cta.endTime - cta.startTime).toBeGreaterThanOrEqual(2.5);
    expect(cta.startTime).toBeGreaterThan(sub.endTime);
    for (const c of caps) {
      for (const h of hits) {
        expect(Math.abs(c.startTime - h)).toBeGreaterThanOrEqual(0.3 - 1e-9);
        if (c.endTime < duration) expect(Math.abs(c.endTime - h)).toBeGreaterThanOrEqual(0.3 - 1e-9);
      }
    }
  });

  it('slam finale: the pair flips there too, and both floors hold', () => {
    const base = createDefaultProject('u1', 'SlamLaw', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, {
      hook1: "S'MORES", hook2: '& SOCA', sub: SUB, cta: CTA,
    }, { duration: 12 });
    const out = convertPromoTextToCaptions(
      project,
      ["S'MORES", '& SOCA', SUB, CTA],
      [],
      'viral-gold-pop',
      1,
      ['hook', 'hook', 'sub', 'cta'],
    );
    const caps = out.items
      .filter((i) => i.type === 'caption')
      .map((c) => c as unknown as { startTime: number; endTime: number; enterSeconds?: number; words: Array<{ text: string }> })
      .sort((a, b) => a.startTime - b.startTime);
    expect(caps).toHaveLength(4);
    const sub = caps[2];
    const cta = caps[3];
    expect(capText(sub)).toContain('SUNDAY');
    expect(capText(cta)).toContain('EVENTBRITE');
    expect(sub.endTime - sub.startTime).toBeGreaterThanOrEqual(2.5);
    expect(cta.endTime).toBe(12);
    expect(cta.endTime - cta.startTime).toBeGreaterThanOrEqual(2.5);
    expect(cta.enterSeconds).toBe(FINALE_CAPTION_ENTER_SECONDS);
  });

  it('without fieldRoles: floors and the guard still apply, but no flip and no fast entrance', () => {
    const base = createDefaultProject('u1', 'NoRolesLaw', 1080, 1920, { watermarkEnabled: false });
    const project = buildSlamProject(base, asset, {
      hook1: "S'MORES", hook2: '& SOCA', sub: SUB, cta: CTA,
    }, { duration: 12 });
    const out = convertPromoTextToCaptions(project, ["S'MORES", '& SOCA', SUB, CTA], []);
    const caps = out.items
      .filter((i) => i.type === 'caption')
      .map((c) => c as unknown as { startTime: number; endTime: number; enterSeconds?: number; words: Array<{ text: string }> })
      .sort((a, b) => a.startTime - b.startTime);
    expect(caps).toHaveLength(4);
    // Staged order stands (CTA before sub — no roles, no flip)…
    expect(capText(caps[2])).toContain('EVENTBRITE');
    expect(capText(caps[3])).toContain('SUNDAY');
    // …but each still gets its full reading floor.
    for (const c of caps) {
      expect(c.endTime - c.startTime).toBeGreaterThanOrEqual(
        captionReadingFloorSeconds(capText(c)) - 1e-9,
      );
      expect(c.enterSeconds).toBeUndefined();
    }
  });
});

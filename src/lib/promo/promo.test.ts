import { describe, it, expect } from 'vitest';
import { analyzePixels, detectBands, recipeBands, tilingBands } from './analyze';
import {
  buildCountdownProject, buildKineticProject, buildLineupProject, buildLogoProject,
  buildNewsflashProject, buildSlamProject, buildStackProject, buildVersusProject,
} from './recipes';
import { createDefaultProject } from '../projects/persistence';
import { validateProject } from '../timeline/validation';
import type { MediaAsset } from '../../types/timeline';

function fakeAsset(id: string, width: number, height: number): MediaAsset {
  return {
    id,
    kind: 'image',
    storageUrl: `https://example.test/${id}.png`,
    fileName: `${id}.png`,
    sizeBytes: 1000,
    mimeType: 'image/png',
    width,
    height,
    createdAt: 0,
  };
}

describe('promo analysis', () => {
  it('detects stacked content bands on a dark ground', () => {
    const width = 100;
    const height = 1000;
    const scores = new Array<number>(height).fill(0);
    // three content blocks: 50-150, 300-420, 700-760
    for (const [a, b] of [[50, 150], [300, 420], [700, 760]] as const) {
      for (let y = a; y <= b; y++) scores[y] = 200 * width;
    }
    const bands = detectBands(scores, width);
    expect(bands.length).toBe(3);
    expect(bands[0].y0).toBeCloseTo(0.05, 2);
    expect(bands[2].y1).toBeCloseTo(0.761, 2);
  });

  it('classifies a mostly-black landscape image as a logo and finds its strips', () => {
    const width = 60;
    const height = 40;
    const data = new Uint8ClampedArray(width * height * 4);
    // white strip rows 5-10 and 25-31 on black
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const on = (y >= 5 && y <= 10) || (y >= 25 && y <= 31);
        data[i] = data[i + 1] = data[i + 2] = on ? 255 : 0;
        data[i + 3] = 255;
      }
    }
    const a = analyzePixels(data, width, height);
    expect(a.darkFraction).toBeGreaterThan(0.5);
    expect(a.suggestedKind).toBe('logo');
    expect(a.bands.length).toBe(2);
  });

  it('falls back to tiles when content bands are unusable', () => {
    const bands = recipeBands({ width: 10, height: 10, darkFraction: 0, meanLuminance: 0, bands: [], suggestedKind: 'flyer', palette: { colors: [], warmth: 0, saturation: 0 } });
    expect(bands.length).toBe(7);
    expect(tilingBands(4)[3].y1).toBe(1);
  });
});

describe('promo recipe builders', () => {
  it('kinetic build produces a valid project with ordered segments', () => {
    const art = fakeAsset('art', 1080, 1920);
    const slices = tilingBands(5).map((band, i) => ({ asset: fakeAsset(`band${i}`, 1080, Math.round(1920 * (band.y1 - band.y0))), band }));
    const project = buildKineticProject(createDefaultProject('user1', 'Promo'), art, slices, {
      hook1: 'ONE NIGHT.',
      cta: 'TICKETS — LINK IN BIO',
    }, { duration: 12 });
    expect(validateProject(project).valid).toBe(true);
    const images = project.items.filter((i) => i.type === 'image');
    // R53 Lever 3: blurred stage + 5 bands + sharp lock plate + sweep
    // + blurred card-phase backdrop + CTA card. R54 adds the clean
    // opening plate in front of the stage (10 → 11).
    expect(images.length).toBe(11);
    const texts = project.items.filter((i) => i.type === 'text');
    expect(texts.length).toBe(2);
    // bands land in order
    const bandItems = images.filter((i) => i.zIndex >= 10 && i.zIndex < 40).sort((a, b) => a.startTime - b.startTime);
    expect(bandItems.length).toBe(5);
    expect(bandItems[0].startTime).toBeLessThan(bandItems[4].startTime);
  });

  it('logo build re-stages strips into a valid project', () => {
    const strips = [
      { asset: fakeAsset('emblem', 800, 500), band: { y0: 0, y1: 0.3 } },
      { asset: fakeAsset('word', 1400, 200), band: { y0: 0.35, y1: 0.5 } },
      { asset: fakeAsset('tag', 1000, 120), band: { y0: 0.55, y1: 0.65 } },
    ];
    const project = buildLogoProject(createDefaultProject('user1', 'Logo'), strips, { cta: 'BOOK NOW' }, { duration: 10 });
    expect(validateProject(project).valid).toBe(true);
    const images = project.items.filter((i) => i.type === 'image');
    expect(images.length).toBe(4); // 3 strips + sheen pass
    const starts = images.map((i) => i.startTime).sort((a, b) => a - b);
    // R51 OPEN BRIGHT: the lockup starts at frame 0 (was 0.5s of black stage).
    expect(starts[0]).toBe(0);
  });

  it('slam build produces a valid two-phase project', () => {
    const art = fakeAsset('lion', 1024, 1536);
    const project = buildSlamProject(createDefaultProject('user1', 'Slam'), art, {
      hook1: 'EVEN KINGS',
      hook2: 'GET TIRED.',
      cta: "BUT KINGS DON'T QUIT.",
    }, { duration: 10 });
    expect(validateProject(project).valid).toBe(true);
    expect(project.items.filter((i) => i.type === 'image').length).toBe(2);
    expect(project.items.filter((i) => i.type === 'text').length).toBe(3);
  });

  it('builders stay valid at 16:9 and 1:1, and skins grade the art', () => {
    const art = fakeAsset('art169', 1200, 800);
    const slices = tilingBands(4).map((band, i) => ({ asset: fakeAsset(`b${i}`, 1200, 200), band }));
    for (const [w, h] of [[1920, 1080], [1080, 1080]] as const) {
      const p = buildKineticProject(createDefaultProject('u', 'F', w, h), art, slices, {}, { duration: 10, skin: 'soca-shine' });
      expect(validateProject(p).valid).toBe(true);
      const graded = p.items.filter((i) => i.type === 'image' && i.colorGrade);
      expect(graded.length).toBeGreaterThan(0);
    }
    const logo = buildLogoProject(createDefaultProject('u', 'L', 1920, 1080), slices.slice(0, 3), {}, { duration: 10 });
    expect(validateProject(logo).valid).toBe(true);
  });
});

describe('promo recipe round 2', () => {
  const art = fakeAsset('main', 1080, 1350);
  const texts = { hook1: 'BIG NEWS', hook2: 'TONIGHT', cta: 'LINK IN BIO', sub: 'SAT • DEC 20' };

  it('countdown builds numbers then lands the CTA', () => {
    const p = buildCountdownProject(createDefaultProject('u', 'CD'), art, texts, { duration: 10 });
    expect(validateProject(p).valid).toBe(true);
    const nums = p.items.filter((i) => i.type === 'text' && ['3', '2', '1'].includes(i.text));
    expect(nums.length).toBe(3);
    // R54: the stage art opens at FULL opacity — frame 0 is the
    // clean artwork, not the old 0.55 dim stage.
    const stage = (p.items.filter((i) => i.type === 'image') as Array<{ startTime: number; opacity?: number }>)[0];
    expect(stage.startTime).toBe(0);
    expect(stage.opacity ?? 1).toBe(1);
  });

  it('newsflash stacks headline and lower third', () => {
    const p = buildNewsflashProject(createDefaultProject('u', 'NF'), art, texts, { duration: 10 });
    expect(validateProject(p).valid).toBe(true);
    expect(p.items.filter((i) => i.type === 'text').length).toBe(4);
  });

  it('lineup gives every solo a named segment and a poster finale', () => {
    const entries = [
      { asset: fakeAsset('poster', 1536, 1024), name: 'Cast Poster' },
      { asset: fakeAsset('c1', 800, 1000), name: 'Banna' },
      { asset: fakeAsset('c2', 800, 1000), name: 'Trini' },
    ];
    const p = buildLineupProject(createDefaultProject('u', 'LU'), entries, texts, { duration: 15 });
    expect(validateProject(p).valid).toBe(true);
    const names = p.items.filter((i) => i.type === 'text' && (i.text === 'BANNA' || i.text === 'TRINI'));
    expect(names.length).toBe(2);
  });

  it('versus places two arts and a VS mark', () => {
    const p = buildVersusProject(createDefaultProject('u', 'VS'), fakeAsset('a', 900, 900), fakeAsset('b', 900, 900), texts, { duration: 10 });
    expect(validateProject(p).valid).toBe(true);
    expect(p.items.some((i) => i.type === 'text' && i.text === 'VS')).toBe(true);
  });

  it('flyer stack fans the arts with rotation', () => {
    const p = buildStackProject(createDefaultProject('u', 'ST'), [fakeAsset('s1', 800, 1000), fakeAsset('s2', 800, 1000), fakeAsset('s3', 800, 1000)], texts, { duration: 10 });
    expect(validateProject(p).valid).toBe(true);
    const rotated = p.items.filter((i) => i.type === 'image' && i.rotation !== 0);
    expect(rotated.length).toBeGreaterThanOrEqual(2);
  });

  it('spin slam enters with a spin animation', () => {
    const p = buildSlamProject(createDefaultProject('u', 'SP'), art, texts, { duration: 10, variant: 'spin' });
    expect(validateProject(p).valid).toBe(true);
    const first = p.items.find((i) => i.type === 'image');
    expect(first && first.type === 'image' && first.animation?.entrance).toBe('spin');
  });
});

describe('brand kit (device-local promo defaults)', () => {
  it('round-trips a valid kit and rejects junk', async () => {
    const { parseBrandKit } = await import('./brandKit');
    const kit = { ctaText: 'BOOK NOW', subText: 'Powerline Sounds HD', skinId: 'corporate-clean' as const };
    // Kits saved before R18 have no brandName — they parse with ''.
    expect(parseBrandKit(JSON.stringify(kit))).toEqual({ ...kit, brandName: '' });
    const named = { ...kit, brandName: 'Powerline Sounds HD' };
    expect(parseBrandKit(JSON.stringify(named))).toEqual(named);
    expect(parseBrandKit(null)).toBeNull();
    expect(parseBrandKit('not json')).toBeNull();
    expect(parseBrandKit(JSON.stringify({ ctaText: 5, subText: 'x', skinId: 'soca-shine' }))).toBeNull();
    expect(parseBrandKit(JSON.stringify({ ctaText: 'x', subText: 'y', skinId: 'reggae' }))).toBeNull();
  });

});

describe('format fit (R15)', () => {
  const drawn = (project: ReturnType<typeof createDefaultProject>, assetId: string) => {
    const item = project.items.find((i) => i.type === 'image' && (i as { mediaAssetId: string }).mediaAssetId === assetId) as
      | { scale: number }
      | undefined;
    if (!item) throw new Error('hero item missing');
    const asset = project.mediaAssets[assetId];
    const w = item.scale * project.canvasWidth * 0.25;
    return { w, h: (w * (asset.height ?? 1)) / (asset.width ?? 1) };
  };

  it('slam fits whole art by default on a square stage — no crop', () => {
    const art = fakeAsset('flyer', 1080, 1920);
    const p = buildSlamProject(createDefaultProject('u', 'S', 1080, 1080), art, { hook1: 'X' }, { duration: 10 });
    const d = drawn(p, 'flyer');
    expect(d.h).toBeLessThanOrEqual(1080 + 0.5);
    expect(d.w).toBeLessThanOrEqual(1080 + 0.5);
  });

  it('slam still covers the stage when the user picks Fill screen', () => {
    const art = fakeAsset('flyer', 1080, 1920);
    const p = buildSlamProject(createDefaultProject('u', 'S', 1080, 1080), art, {}, { duration: 10, fit: 'fill' });
    const d = drawn(p, 'flyer');
    expect(d.w).toBeGreaterThanOrEqual(1080 - 0.5);
    expect(d.h).toBeGreaterThanOrEqual(1080 - 0.5);
  });

  it('newsflash stage keeps a portrait artwork inside a square canvas', () => {
    const art = fakeAsset('flyer', 1080, 1920);
    const p = buildNewsflashProject(createDefaultProject('u', 'N', 1080, 1080), art, { hook1: 'X' }, { duration: 10 });
    const d = drawn(p, 'flyer');
    expect(d.h).toBeLessThanOrEqual(1080 * 0.8 + 0.5);
  });

  it('versus cards stay inside a wide canvas with portrait arts', () => {
    const a = fakeAsset('a', 1080, 1920);
    const b = fakeAsset('b', 1080, 1920);
    const p = buildVersusProject(createDefaultProject('u', 'V', 1920, 1080), a, b, {}, { duration: 10 });
    for (const id of ['a', 'b']) {
      const d = drawn(p, id);
      expect(d.h).toBeLessThanOrEqual(1080 * 0.72 + 0.5);
    }
  });

  it('kinetic finale card stays inside a square canvas', () => {
    const art = fakeAsset('art', 1080, 1920);
    const slices = tilingBands(4).map((band, i) => ({ asset: fakeAsset(`kb${i}`, 1080, 480), band }));
    const p = buildKineticProject(createDefaultProject('u', 'K', 1080, 1080), art, slices, {}, { duration: 10 });
    const images = p.items.filter((i) => i.type === 'image') as Array<{ scale: number; mediaAssetId: string }>;
    const card = images[images.length - 1];
    const w = card.scale * 1080 * 0.25;
    const h = (w * 1920) / 1080;
    expect(h).toBeLessThanOrEqual(1080 * 0.8 + 0.5);
  });
});

describe('R51 design round — open bright, clear bands, blurred fills', () => {
  const smoresTexts = {
    hook1: "S'MORES", hook2: '& SOCA',
    sub: 'SUNDAY JANUARY 3RD · PALMS ROYAL', cta: 'TICKETS: SMORESANDSOCA.EVENTBRITE.COM',
  };
  const smoresSlices = () =>
    tilingBands(5).map((band, i) => ({
      asset: fakeAsset(`sb${i}`, 1136, Math.round(1408 * (band.y1 - band.y0))), band,
    }));

  it('kinetic opens on the CLEAN frame: sharp plate at full opacity from frame 0, slices land after the opening hold', () => {
    const art = fakeAsset('smores', 1136, 1408);
    const p = buildKineticProject(createDefaultProject('u', 'K'), art, smoresSlices(), smoresTexts, { duration: 15 });
    const images = p.items.filter((i) => i.type === 'image') as Array<{
      zIndex: number; startTime: number; endTime: number; opacity?: number; fade?: { fadeInDuration: number }; backdropBlur?: boolean;
    }>;
    // R54 (owner's clean-frame law): frame 0 is the sharp opening
    // plate — full artwork, full opacity, no blur, no fade-in. The
    // R53 blurred stage only starts when the plate ends (the legacy
    // opening hold is 1.6s), and the first slice lands with it.
    const plate = images.find((i) => i.zIndex === 2 && i.startTime === 0)!;
    expect(plate).toBeTruthy();
    expect(plate.backdropBlur).toBeFalsy();
    expect(plate.opacity ?? 1).toBe(1);
    expect(plate.fade?.fadeInDuration ?? 0).toBe(0);
    expect(plate.endTime).toBe(1.6);
    const stage = images.find((i) => i.zIndex === 1)!;
    expect(stage.backdropBlur).toBe(true);
    expect(stage.startTime).toBe(plate.endTime);
    const firstSlice = images.filter((i) => i.zIndex >= 10 && i.zIndex < 40).sort((a, b) => a.startTime - b.startTime)[0];
    expect(firstSlice.startTime).toBe(plate.endTime);
    // The card phase sits on a blurred fill; the card itself stays sharp and unfaded.
    // (Find the card-phase backdrop specifically: it is the blurred
    // item that runs to the full duration — the R54 stage is also
    // backdropBlur, but it ends at buildEnd at full opacity.)
    const backdrop = images.find((i) => i.backdropBlur && i.endTime === 15);
    expect(backdrop).toBeTruthy();
    expect(backdrop!.opacity ?? 1).toBeLessThan(0.9);
    const card = images.find((i) => i.zIndex === 50)!;
    expect(card.backdropBlur).toBeFalsy();
    expect(card.fade?.fadeInDuration ?? 0).toBe(0);
  });

  it('every recipe has the picture on stage at frame 0 with no fade from black', () => {
    const art = fakeAsset('a', 1080, 1400);
    const slices = tilingBands(4).map((band, i) => ({ asset: fakeAsset(`s${i}`, 1080, 350), band }));
    const built = [
      buildKineticProject(createDefaultProject('u', 'k'), art, slices, smoresTexts, { duration: 12 }),
      buildLogoProject(createDefaultProject('u', 'l'), slices, smoresTexts, { duration: 12 }),
      buildSlamProject(createDefaultProject('u', 's'), art, smoresTexts, { duration: 12 }),
      buildCountdownProject(createDefaultProject('u', 'c'), art, smoresTexts, { duration: 12 }),
      buildNewsflashProject(createDefaultProject('u', 'n'), art, smoresTexts, { duration: 12 }),
      buildLineupProject(createDefaultProject('u', 'li'), [{ asset: art, name: 'A' }, { asset: art, name: 'B' }], smoresTexts, { duration: 12 }),
      buildVersusProject(createDefaultProject('u', 'v'), art, art, smoresTexts, { duration: 12 }),
      buildStackProject(createDefaultProject('u', 'st'), [art, art], smoresTexts, { duration: 12 }),
    ];
    for (const p of built) {
      const images = p.items.filter((i) => i.type === 'image') as Array<{
        startTime: number; fade?: { fadeInDuration: number };
      }>;
      expect(Math.min(...images.map((i) => i.startTime))).toBe(0);
      for (const img of images.filter((i) => i.startTime === 0)) {
        expect(img.fade?.fadeInDuration ?? 0).toBe(0);
      }
    }
  });

  it('fit mode composes tall art inside the middle band so the bands stay clear for words', () => {
    const tall = fakeAsset('tall', 1000, 3000);
    const p = buildSlamProject(createDefaultProject('u', 'S'), tall, { hook1: 'X' }, { duration: 10 });
    const hero = (p.items.filter((i) => i.type === 'image') as Array<{ scale: number }>)[0];
    const h = hero.scale * p.canvasWidth * 0.25 * (3000 / 1000);
    expect(h).toBeLessThanOrEqual(p.canvasHeight * 0.76 + 1);
  });

  it('kinetic staged words sit in the letterbox bands, not on the art', () => {
    const art = fakeAsset('smores', 1136, 1408);
    const p = buildKineticProject(createDefaultProject('u', 'K'), art, smoresSlices(), smoresTexts, { duration: 15 });
    const W = p.canvasWidth;
    const H = p.canvasHeight;
    const artTopPct = ((H - (W * 1408) / 1136) / 2 / H) * 100; // fit art band top ≈ 15.1%
    const cardHeightPx = W * 0.8 * (1408 / 1136);
    const cardBottomPct = ((0.42 * H + cardHeightPx / 2) / H) * 100; // finale card bottom ≈ 69.9%
    const texts = p.items.filter((i) => i.type === 'text') as Array<{
      text: string; fontSize: number; position: { y: number };
    }>;
    const halfBoxPct = (fontSize: number) => ((fontSize * 1.18) / 2 / H) * 100;
    for (const t of texts.filter((t) => t.text === "S'MORES" || t.text === '& SOCA')) {
      expect(t.position.y + halfBoxPct(t.fontSize)).toBeLessThanOrEqual(artTopPct + 0.01);
    }
    for (const t of texts.filter((t) => t.text.startsWith('TICKETS') || t.text.startsWith('SUNDAY'))) {
      expect(t.position.y - halfBoxPct(t.fontSize)).toBeGreaterThanOrEqual(cardBottomPct - 0.01);
    }
  });
});

describe('R53 Pulse Director — rollout recipes on the grid', () => {
  const art = fakeAsset('pulse-art', 1080, 1350);
  const texts = { hook1: 'BIG NEWS', hook2: 'TONIGHT', cta: 'LINK IN BIO', sub: 'SAT • DEC 20' };
  const slices = () =>
    tilingBands(5).map((band, i) => ({
      asset: fakeAsset(`pb${i}`, 1080, Math.round(1350 * (band.y1 - band.y0))), band,
    }));

  it('kinetic / slam / countdown / newsflash build valid WITH a synthetic pulse at 12s and 15s', async () => {
    const { syntheticPulseForSkin } = await import('./pulse');
    for (const duration of [12, 15]) {
      const pulse = syntheticPulseForSkin('dancehall-raw', duration);
      const built = [
        buildKineticProject(createDefaultProject('u', 'k'), art, slices(), texts, { duration, pulse }),
        buildSlamProject(createDefaultProject('u', 's'), art, texts, { duration, pulse }),
        buildCountdownProject(createDefaultProject('u', 'c'), art, texts, { duration, pulse }),
        buildNewsflashProject(createDefaultProject('u', 'n'), art, texts, { duration, pulse }),
      ];
      for (const p of built) expect(validateProject(p).valid).toBe(true);
    }
  });

  it('kinetic with slices: frame 0 is the sharp opening plate; the blurred stage starts when it ends; sharp art returns only at lockTime', async () => {
    const { syntheticPulse } = await import('./pulse');
    const pulse = syntheticPulse(104, 12);
    const p = buildKineticProject(createDefaultProject('u', 'K'), art, slices(), texts, { duration: 12, pulse });
    type Img = {
      zIndex: number; startTime: number; endTime: number; opacity?: number;
      backdropBlur?: boolean; mediaAssetId: string; motion?: { type: string };
      animation?: { entrance: string };
    };
    const images = p.items.filter((i) => i.type === 'image') as unknown as Img[];
    const sliceItems = images.filter((i) => i.zIndex >= 10 && i.zIndex < 40).sort((a, b) => a.startTime - b.startTime);
    const lockTime = sliceItems[sliceItems.length - 1].startTime;
    const openEnd = sliceItems[0].startTime;
    // R54: the opening plate — sharp full art from frame 0, full
    // opacity, unblurred, ending exactly when the build begins.
    const opener = images.find((i) => i.zIndex === 2)!;
    expect(opener.startTime).toBe(0);
    expect(opener.endTime).toBe(openEnd);
    expect(opener.backdropBlur).toBeFalsy();
    expect(opener.opacity ?? 1).toBe(1);
    // The stage under the slices: blurred, full opacity, starting
    // at openEnd with the flash transition hit — never at frame 0.
    const stage = images.find((i) => i.zIndex === 1)!;
    expect(stage.backdropBlur).toBe(true);
    expect(stage.opacity ?? 1).toBe(1);
    expect(stage.startTime).toBe(openEnd);
    expect(stage.animation?.entrance).toBe('flash');
    // Between the opening plate and the lock, NO sharp full-art
    // item exists — a travelling slice never crosses the sharp
    // flyer (the R52 double-print stays dead).
    const sharpFullArtMidBuild = images.filter(
      (i) => i.mediaAssetId === art.id && !i.backdropBlur && i.startTime >= openEnd - 0.001 && i.startTime < lockTime - 0.001,
    );
    expect(sharpFullArtMidBuild).toEqual([]);
    // The sharp plate returns exactly at the last slice's landing, with a flash.
    const plate = images.find((i) => i.zIndex === 40)!;
    expect(plate.startTime).toBe(lockTime);
    expect(plate.backdropBlur).toBeFalsy();
    expect(plate.animation?.entrance).toBe('flash');
  });

  it('kinetic slice startTimes with a synthetic pulse are all on the pulse grid', async () => {
    const { syntheticPulse } = await import('./pulse');
    const pulse = syntheticPulse(104, 12);
    const p = buildKineticProject(createDefaultProject('u', 'K'), art, slices(), texts, { duration: 12, pulse });
    const sliceItems = (p.items.filter((i) => i.type === 'image') as Array<{ zIndex: number; startTime: number }>)
      .filter((i) => i.zIndex >= 10 && i.zIndex < 40);
    expect(sliceItems.length).toBe(5);
    for (const s of sliceItems) {
      const k = (s.startTime - pulse.phase) / pulse.period;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(0.01); // within ~1ms of a grid beat (3-dec rounding)
    }
  });

  it('kinetic light-sweep is a ≤1.1s accent starting at lockTime', async () => {
    const { syntheticPulse } = await import('./pulse');
    const pulse = syntheticPulse(104, 12);
    const p = buildKineticProject(createDefaultProject('u', 'K'), art, slices(), texts, { duration: 12, pulse });
    type Img = { zIndex: number; startTime: number; endTime: number; motion?: { type: string } };
    const images = p.items.filter((i) => i.type === 'image') as unknown as Img[];
    const sliceItems = images.filter((i) => i.zIndex >= 10 && i.zIndex < 40).sort((a, b) => a.startTime - b.startTime);
    const lockTime = sliceItems[sliceItems.length - 1].startTime;
    const sweep = images.find((i) => i.motion?.type === 'light-sweep')!;
    expect(sweep).toBeTruthy();
    expect(sweep.startTime).toBe(lockTime);
    expect(sweep.endTime - sweep.startTime).toBeLessThanOrEqual(1.1 + 0.001);
    expect(sweep.zIndex).toBe(41);
    // Finale card carries the snap-zoom hit.
    const card = images.find((i) => i.zIndex === 50) as unknown as { animation?: { entrance: string } };
    expect(card.animation?.entrance).toBe('snap-zoom');
  });
});

describe('R54 clean frame — frame 0 is the sharp plate', () => {
  const art = fakeAsset('r54-art', 1080, 1350);
  const texts = { hook1: 'BIG NEWS', hook2: 'TONIGHT', cta: 'LINK IN BIO', sub: 'SAT • DEC 20' };
  const slices = () =>
    tilingBands(5).map((band, i) => ({
      asset: fakeAsset(`r54b${i}`, 1080, Math.round(1350 * (band.y1 - band.y0))), band,
    }));

  it('the only image active at t=0 is the sharp, unblurred full artwork — with and without a pulse', async () => {
    const { syntheticPulseForSkin } = await import('./pulse');
    const builds = [
      buildKineticProject(createDefaultProject('u', 'k'), art, slices(), texts, { duration: 15 }),
      buildKineticProject(createDefaultProject('u', 'k'), art, slices(), texts, {
        duration: 15, pulse: syntheticPulseForSkin('dancehall-raw', 15),
      }),
      buildKineticProject(createDefaultProject('u', 'k'), art, slices(), texts, {
        duration: 12, pulse: syntheticPulseForSkin('gospel-light', 12),
      }),
    ];
    type Img = { startTime: number; endTime: number; opacity?: number; backdropBlur?: boolean; mediaAssetId: string };
    for (const p of builds) {
      const atZero = (p.items.filter((i) => i.type === 'image') as unknown as Img[])
        .filter((i) => i.startTime <= 0 && i.endTime > 0);
      expect(atZero.length).toBe(1);
      expect(atZero[0].mediaAssetId).toBe(art.id);
      expect(atZero[0].backdropBlur).toBeFalsy();
      expect(atZero[0].opacity ?? 1).toBe(1);
      // …and it ends exactly when the first slice lands (no overlap,
      // so no slice ever travels over the sharp flyer).
      const firstSlice = (p.items.filter((i) => i.type === 'image') as unknown as Img[])
        .filter((i) => i.mediaAssetId !== art.id)
        .sort((a, b) => a.startTime - b.startTime)[0];
      expect(atZero[0].endTime).toBe(firstSlice.startTime);
    }
  });
});

describe('R54 clean frame — rollout openings', () => {
  const art = fakeAsset('r54-nf', 1080, 1350);
  const texts = { hook1: 'BIG NEWS', hook2: 'TONIGHT', cta: 'LINK IN BIO', sub: 'SAT • DEC 20' };

  it('newsflash stage art carries no entrance — an entrance ramps opacity from 0 at frame 0', () => {
    const p = buildNewsflashProject(createDefaultProject('u', 'NF'), art, texts, { duration: 12 });
    const stage = (p.items.filter((i) => i.type === 'image') as Array<{ startTime: number; animation?: unknown }>)[0];
    expect(stage.startTime).toBe(0);
    expect(stage.animation).toBeUndefined();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Canvas2DRenderer } from './canvas2dRenderer';
import type { Project } from '../../types/timeline';

/**
 * R50 Step 2 — image preloads are REQUIRED media in Canvas2DRenderer.
 *
 * Before this fix an image that failed to load RESOLVED SILENTLY in the
 * preload (video/audio failures aborted), so the export recorded a
 * video with captions over a background where the photo/logo belonged.
 * These tests run the real renderer against stubbed DOM/Image/
 * AudioContext globals: a failed image must reject the export with the
 * honest media-load error naming the asset, BEFORE any recording
 * starts (the near-empty-file / validateRenderResult path must never
 * be reached — captureStream and MediaRecorder are tripwires).
 */

class FakeImage {
  static instances: FakeImage[] = [];
  static presetComplete = false;
  static presetNaturalWidth = 0;

  crossOrigin: string | null = null;
  src = '';
  complete = FakeImage.presetComplete;
  naturalWidth = FakeImage.presetNaturalWidth;
  private listeners = new Map<string, Array<() => void>>();

  constructor() {
    FakeImage.instances.push(this);
  }
  addEventListener(event: string, cb: () => void) {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }
  removeEventListener() {}
  fire(event: string) {
    for (const cb of this.listeners.get(event) ?? []) cb();
  }
}

const captureStreamSpy = vi.fn(() => {
  throw new Error('captureStream must not be reached when an image failed to load');
});

// R50 (empty-recording fix): every constant source the renderer creates,
// so tests can prove the silent-track anchor exists and is started.
const constantSources: Array<{ connectedTo: unknown; started: boolean }> = [];

function projectWithImage(): Project {
  return {
    id: 'p1',
    ownerUid: 'u1',
    name: 'Promo',
    schemaVersion: 1,
    tracks: [],
    canvasWidth: 1080,
    canvasHeight: 1920,
    frameRate: 30,
    createdAt: 1,
    updatedAt: 1,
    items: [
      {
        id: 'img-item',
        type: 'image',
        trackId: 'image-track',
        startTime: 0,
        endTime: 5,
        zIndex: 0,
        visible: true,
        mediaAssetId: 'hero',
        role: 'photo',
        position: { x: 50, y: 50 },
        scale: 1,
        rotation: 0,
        opacity: 1,
      },
    ],
    mediaAssets: {
      hero: {
        id: 'hero',
        kind: 'image',
        fileName: 'hero-photo.png',
        mimeType: 'image/png',
        storageUrl: 'https://storage.example.com/hero-photo.png',
        sizeBytes: 1234,
        createdAt: 1,
      },
    },
  } as unknown as Project;
}

beforeEach(() => {
  FakeImage.instances = [];
  FakeImage.presetComplete = false;
  FakeImage.presetNaturalWidth = 0;
  captureStreamSpy.mockClear();
  constantSources.length = 0;

  vi.stubGlobal('Image', FakeImage);
  vi.stubGlobal('AudioContext', class {
    createMediaStreamDestination() {
      return { stream: { getAudioTracks: () => [] } };
    }
    createConstantSource() {
      const node = {
        connectedTo: null as unknown,
        started: false,
        connect(dest: unknown) { node.connectedTo = dest; },
        start() { node.started = true; },
        stop() {},
      };
      constantSources.push(node);
      return node;
    }
    async resume() {}
    async close() {}
  });
  vi.stubGlobal('document', {
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext: () => ({ setTransform: () => {} }),
          captureStream: captureStreamSpy,
        };
      }
      throw new Error(`unexpected createElement(${tag}) in this test`);
    },
    body: { appendChild: () => {} },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Canvas2DRenderer image preload (R50)', () => {
  it('an image that errors during preload aborts the export with an honest error naming the asset', async () => {
    const renderer = new Canvas2DRenderer();
    const promise = renderer.render(projectWithImage());
    // The preload created exactly one image; fail it.
    expect(FakeImage.instances).toHaveLength(1);
    FakeImage.instances[0].fire('error');
    await expect(promise).rejects.toThrow('Media failed to load (hero-photo.png)');
    await expect(promise).rejects.toThrow(/export cancelled/);
    // The rejection happened at preload — recording never started, so
    // the failure can NOT be swallowed into the near-empty-file
    // (validateRenderResult) path downstream.
    expect(captureStreamSpy).not.toHaveBeenCalled();
  });

  it('an image already complete-but-broken (naturalWidth 0) before listeners attach also aborts', async () => {
    FakeImage.presetComplete = true;
    FakeImage.presetNaturalWidth = 0;
    const renderer = new Canvas2DRenderer();
    await expect(renderer.render(projectWithImage())).rejects.toThrow(
      'Media failed to load (hero-photo.png)',
    );
    expect(captureStreamSpy).not.toHaveBeenCalled();
  });

  it('a constant silence source is connected to the mix destination and started (empty-recording fix)', async () => {
    const renderer = new Canvas2DRenderer();
    const promise = renderer.render(projectWithImage());
    expect(FakeImage.instances).toHaveLength(1);
    FakeImage.instances[0].fire('error');
    await expect(promise).rejects.toThrow('Media failed to load (hero-photo.png)');
    // The anchor is created up front (before preload), so even a
    // silent images-only project records a real audio timeline.
    expect(constantSources).toHaveLength(1);
    expect(constantSources[0].started).toBe(true);
    expect(constantSources[0].connectedTo).not.toBeNull();
  });

  it('the renderer source anchors the mix destination with a constant source', async () => {
    const { readFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'canvas2dRenderer.ts'), 'utf8');
    expect(src).toContain('createConstantSource()');
    expect(src).toContain('silence.connect(destination)');
    expect(src).toContain('silence.start()');
  });

  it('the image branch in source routes its error into failedMedia, not a silent resolve', async () => {
    const { readFileSync } = await import('node:fs');
    const { dirname, join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'canvas2dRenderer.ts'), 'utf8');
    const start = src.indexOf("if (item.type === 'image')");
    const imageBranch = src.slice(start, start + 900);
    expect(imageBranch).toContain('failedMedia.push(asset.fileName || asset.id)');
    expect(imageBranch).not.toContain("addEventListener('error', () => resolve()");
  });
});

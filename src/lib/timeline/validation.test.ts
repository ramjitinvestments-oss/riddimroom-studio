import { describe, it, expect } from 'vitest';
import { validateProject } from './validation';
import { createDefaultProject } from '../projects/persistence';
import { addItem, generateTimelineId, getTracksByType } from './utils';
import type { CaptionTimelineItem, Project } from '../../types/timeline';

function projectWithCaptionWordEnd(wordEnd: number): Project {
  const project = createDefaultProject('u1', 'Validation', 1080, 1920, { watermarkEnabled: false });
  const track = getTracksByType(project, 'caption')[0];
  const item: CaptionTimelineItem = {
    id: generateTimelineId('item'),
    type: 'caption',
    trackId: track.id,
    startTime: 0,
    endTime: 2,
    zIndex: 5,
    visible: true,
    words: [{ text: 'HELLO', start: 0, end: wordEnd }],
    captionStyleId: 'viral-gold-pop',
    source: 'manual',
    editable: true,
  };
  return addItem(project, item);
}

describe('validateProject — caption word-end tolerance (R50)', () => {
  it('a word end within the 2ms rounding tolerance still passes', () => {
    const result = validateProject(projectWithCaptionWordEnd(2.001));
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it('a word end 0.05s past the cue still fails', () => {
    const result = validateProject(projectWithCaptionWordEnd(2.05));
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.message.includes('exceeds this caption item'))).toBe(true);
  });
});

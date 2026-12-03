// The config pieces behind the participant page layout: third-width columns, facilitator-only blocks, list blocks,
// feedback switches, QR codes on slides, and the teachers' workshop template.
import { describe, it, expect } from 'vitest';
import {
  BlockSchema,
  TypeConfigSchema,
  TeacherFormSchema,
  configAfterSlideDelete,
  configAfterSlideSwap,
  readTypeConfig,
} from '../../src/lib/workshopTypeConfig.js';
import { teachersTemplateBlocks, TEACHERS_REFLECTION } from '../../src/lib/workshopTypeTemplates.js';

const base = { phases: [{ title: 'Make', minutes: 30 }] };

describe('page layout config', () => {
  it('accepts third and half widths, facilitator-only, and refuses other widths', () => {
    expect(BlockSchema.safeParse({ id: 'a', type: 'text', body: 'x', width: 'third' }).success).toBe(true);
    expect(BlockSchema.safeParse({ id: 'a', type: 'text', body: 'x', width: 'half', facilitatorOnly: true }).success).toBe(true);
    expect(BlockSchema.safeParse({ id: 'a', type: 'text', body: 'x', width: 'quarter' }).success).toBe(false);
  });

  it('list blocks need at least one point', () => {
    expect(BlockSchema.safeParse({ id: 'l', type: 'list', title: 'Key points', numbered: true, items: ['One', 'Two'] }).success).toBe(true);
    expect(BlockSchema.safeParse({ id: 'l', type: 'list', items: [] }).success).toBe(false);
  });

  it('heading blocks take an eyebrow and chips', () => {
    const r = BlockSchema.safeParse({ id: 'h', type: 'heading', title: 'T', eyebrow: 'For teachers', facts: ['Teachers', 'Year 7-10'] });
    expect(r.success).toBe(true);
  });

  it('feedback can be switched off for either audience', () => {
    const cfg = TypeConfigSchema.parse({ ...base, teacherFeedback: false, participantFeedback: false });
    expect(cfg.teacherFeedback).toBe(false);
    expect(cfg.participantFeedback).toBe(false);
    const on = TypeConfigSchema.parse(base);
    expect(on.teacherFeedback).toBeUndefined();
    expect(on.slideQrs).toEqual([]);
  });

  it('checks slide QR codes', () => {
    const ok = TypeConfigSchema.safeParse({ ...base, slideQrs: [{ slide: 3, kind: 'student', x: 0.7, y: 0.3, size: 0.2 }] });
    expect(ok.success).toBe(true);
    expect(TypeConfigSchema.safeParse({ ...base, slideQrs: [{ slide: 3, kind: 'nope', x: 0.7, y: 0.3, size: 0.2 }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, slideQrs: [{ slide: 0, kind: 'gallery', x: 0.7, y: 0.3, size: 0.2 }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, slideQrs: [{ slide: 2, kind: 'gallery', x: 0.7, y: 0.3, size: 0.9 }] }).success).toBe(false);
  });

  it('old stored configs without the new fields still read', () => {
    const cfg = readTypeConfig({ phases: [{ title: 'A', minutes: 5 }], clockFromSlide: 1, anchors: {}, blocks: [], cardDecks: [] });
    expect(cfg.slideQrs).toEqual([]);
  });

  it('QR codes follow their slide when slides are deleted or swapped', () => {
    const cfg = TypeConfigSchema.parse({
      ...base,
      slideQrs: [
        { slide: 2, kind: 'student', x: 0.1, y: 0.1, size: 0.2 },
        { slide: 4, kind: 'feedback', x: 0.1, y: 0.1, size: 0.2 },
      ],
    });
    const del = configAfterSlideDelete(cfg, 2);
    expect(del.slideQrs.map((q) => q.slide)).toEqual([3]);
    const swap = configAfterSlideSwap(cfg, 2, 3);
    expect(swap.slideQrs.map((q) => q.slide)).toEqual([3, 4]);
  });
});

describe("the teachers' workshop template", () => {
  it('produces a valid page, with and without card decks', () => {
    for (const deckIds of [[], ['d1']]) {
      const blocks = teachersTemplateBlocks({ title: 'Teachers', deckIds });
      const cfg = TypeConfigSchema.safeParse({
        ...base,
        blocks,
        cardDecks: deckIds.map((id) => ({ id, name: 'Deck', cards: ['One'] })),
        participantForm: TEACHERS_REFLECTION,
      });
      expect(cfg.success, JSON.stringify(cfg.success ? '' : cfg.error.issues)).toBe(true);
    }
  });

  it('puts prompt cards, the playground and the gallery in three columns, and keeps outcomes facilitator-only', () => {
    const blocks = teachersTemplateBlocks({ title: 'Teachers', deckIds: ['d1'] });
    expect(blocks.filter((b) => b.width === 'third').map((b) => b.type)).toEqual(['cards', 'image', 'gallery']);
    expect(blocks.filter((b) => b.facilitatorOnly).length).toBeGreaterThanOrEqual(4);
    expect(blocks.some((b) => b.type === 'feedback')).toBe(true);
  });

  it('reflection asks what they left with, gallery interest and collaboration', () => {
    expect(TeacherFormSchema.safeParse(TEACHERS_REFLECTION).success).toBe(true);
    const keys = TEACHERS_REFLECTION.questions.map((q) => q.key);
    expect(keys).toEqual(expect.arrayContaining(['leftwith', 'gallery', 'collab', 'email']));
    expect(TEACHERS_REFLECTION.questions.find((q) => q.key === 'leftwith')?.choices).toHaveLength(5);
  });
});

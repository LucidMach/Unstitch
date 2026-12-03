// The config pieces behind the participant page layout: third-width columns, facilitator-only blocks, list blocks,
// feedback switches, QR codes on slides, and the teachers' workshop template.
import { describe, it, expect } from 'vitest';
import {
  BlockSchema,
  TypeConfigSchema,
  TeacherFormSchema,
  configAfterSlideDelete,
  configAfterSlideSwap,
  checkTeacherAnswers,
  readTypeConfig,
} from '../../src/lib/workshopTypeConfig.js';
import { teachersTemplateBlocks, TEACHERS_REFLECTION } from '../../src/lib/workshopTypeTemplates.js';
import { questionNumbers } from '../../src/lib/questionNumbers.js';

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

  it('reflection asks what they left with, the reflective questions, contact details and the three opt-ins', () => {
    expect(TeacherFormSchema.safeParse(TEACHERS_REFLECTION).success).toBe(true);
    const keys = TEACHERS_REFLECTION.questions.map((q) => q.key);
    expect(keys).toEqual(['leftwith', 'interesting', 'difficult', 'mono', 'constraints', 'adapt', 'name', 'email', 'optin']);
    expect(TEACHERS_REFLECTION.questions.find((q) => q.key === 'leftwith')?.choices).toHaveLength(5);
    expect(TEACHERS_REFLECTION.questions.find((q) => q.key === 'optin')?.choices).toHaveLength(3);
    const email = TEACHERS_REFLECTION.questions.find((q) => q.key === 'email');
    expect(email).toMatchObject({ field: 'email', unnumbered: true });
    expect(TEACHERS_REFLECTION.questions.find((q) => q.key === 'name')?.section).toMatch(/contact details/i);
  });

  it('the gallery link is off unless asked for', () => {
    const gallery = teachersTemplateBlocks({ title: 'T', deckIds: [] }).find((b) => b.type === 'gallery');
    expect(gallery && 'showLink' in gallery ? gallery.showLink : undefined).toBeUndefined();
    expect(BlockSchema.safeParse({ id: 'g', type: 'gallery', showLink: true }).success).toBe(true);
  });
});

describe('questions with a heading, a short box, an email box or no number', () => {
  const form = TeacherFormSchema.parse(TEACHERS_REFLECTION);
  it('numbers only the questions that have a number', () => {
    expect(questionNumbers(form.questions)).toEqual([1, 2, 3, 4, 5, 6, null, null, null]);
  });
  it('takes the contact details and the ticked opt-ins, and checks the email address', () => {
    const ok = checkTeacherAnswers(form, { name: ' Sam ', email: 'sam@school.edu.au', optin: ['Receive the curated UnstitchxCREATE26 gallery'] });
    expect(ok).toEqual({ answers: { name: 'Sam', email: 'sam@school.edu.au', optin: ['Receive the curated UnstitchxCREATE26 gallery'] } });
    const bad = checkTeacherAnswers(form, { email: 'not an email' });
    expect('error' in bad && bad.error).toMatch(/email/i);
    const off = checkTeacherAnswers(form, { optin: ['Something else'] });
    expect('error' in off).toBe(true);
    expect('error' in checkTeacherAnswers(form, { name: 'x'.repeat(201) })).toBe(true);
  });
  it('names a required detail by its label, since it has no number', () => {
    const f = TeacherFormSchema.parse({ questions: [{ key: 'a', label: 'Name', kind: 'text', field: 'short', unnumbered: true, required: true }, { key: 'b', label: 'Why?', kind: 'text' }] });
    const r = checkTeacherAnswers(f, { b: 'because' });
    expect('error' in r && r.error).toBe('Please fill in "Name".');
  });
});

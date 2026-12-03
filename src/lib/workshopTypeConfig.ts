// src/lib/workshopTypeConfig.ts
//
// What a workshop type's `config` JSON may hold. Admin > Workshops > Workshop types edits it, the admin API
// checks it with this schema before saving, and the hub reads it back through GET /api/workshop. Keep it
// small and flat: it is stored as one JSON value, so adding an option here needs no database change.

import { z } from 'zod';
import { questionNumbers } from './questionNumbers.js';
import { DECK_COLOR_KEYS } from './deckColors.js';

export const MAX_PHASES = 12;

export const PhaseSchema = z.object({
  title: z.string().trim().min(1, 'Every phase needs a name').max(60),
  /** A shorter name for the small countdown on the slides. Optional. */
  short: z.string().trim().max(20).optional(),
  minutes: z.coerce.number().int('Minutes must be a whole number').min(1, 'Each phase needs at least 1 minute').max(180),
});

export const MAX_TEACHER_QUESTIONS = 20;

/** One question on a workshop type's own teacher feedback form. `key` is what the answer is stored under. */
export const TeacherQuestionSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{0,23}$/, 'Question keys use a-z, 0-9 and _'),
  label: z.string().trim().min(1, 'Every question needs its wording').max(300),
  kind: z.enum(['single', 'multi', 'text', 'scale']),
  /** Extra help under the wording (for example "Select all that apply"). */
  hint: z.string().trim().max(200).optional(),
  /** The answers to pick from (single and multi). Stored as written, so the read-out stays readable if the wording changes later. */
  choices: z.array(z.string().trim().min(1).max(220)).max(10).default([]),
  /** The two ends of a 1 to 5 scale (scale only). */
  low: z.string().trim().max(40).optional(),
  high: z.string().trim().max(40).optional(),
  required: z.boolean().default(false),
  /** A heading drawn above this question, starting a new group (for example "Share your contact details with us"). */
  section: z.string().trim().max(120).optional(),
  /** Written answers only: a single short line (a name) or an email address, instead of a larger box. */
  field: z.enum(['short', 'email']).optional(),
  /** No number beside it: a detail rather than a question. The numbers of the others carry on. */
  unnumbered: z.boolean().optional(),
}).superRefine((q, ctx) => {
  if ((q.kind === 'single' || q.kind === 'multi') && q.choices.length < 2) {
    ctx.addIssue({ code: 'custom', path: ['choices'], message: `"${q.label || 'A question'}" needs at least two answers to choose from` });
  }
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const TeacherFormSchema = z.object({
  title: z.string().trim().max(120).optional(),
  intro: z.string().trim().max(600).optional(),
  questions: z.array(TeacherQuestionSchema).min(1, 'Add at least one teacher question').max(MAX_TEACHER_QUESTIONS),
}).superRefine((f, ctx) => {
  const seen = new Set<string>();
  f.questions.forEach((q, i) => {
    if (seen.has(q.key)) ctx.addIssue({ code: 'custom', path: ['questions', i, 'key'], message: 'Two teacher questions share a key' });
    seen.add(q.key);
  });
});

export type TeacherQuestion = z.infer<typeof TeacherQuestionSchema>;
export type TeacherFormConfig = z.infer<typeof TeacherFormSchema>;

// ---- the participant page: blocks the team stacks in Admin, and prompt-card decks used by "cards" blocks.
export const MAX_BLOCKS = 40;
export const MAX_DECKS = 12;
const shortId = z.string().trim().regex(/^[a-z][a-z0-9_]{0,23}$/, 'Bad block id');
const opt = (max: number) => z.string().trim().max(max).optional();
/**
 * Every block: an id, and how wide it sits (two half-width blocks in a row make two columns, three
 * third-width blocks make three), and whether only the facilitator link sees it.
 */
const common = { id: shortId, width: z.enum(['full', 'half', 'third']).optional(), facilitatorOnly: z.boolean().optional() };
/** How a text block looks: normal body text, a big promo headline, a caption, or small print. */
export const TEXT_STYLES = ['body', 'promo', 'caption', 'small'] as const;
const TextStyle = z.enum(TEXT_STYLES);
const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((u) => /^https?:\/\/[^\s]+$/i.test(u), 'Links must start with https:// or http://');

export const BlockSchema = z.discriminatedUnion('type', [
  z.object({ ...common, type: z.literal('heading'), title: z.string().trim().min(1, 'A heading block needs a heading').max(120), intro: opt(600), /** The small line above the heading (default "Today's workshop"), and chips under the intro. */ eyebrow: opt(60), facts: z.array(z.string().trim().min(1).max(60)).max(6).optional() }),
  z.object({ ...common, type: z.literal('plan'), title: opt(80) }),
  z.object({ ...common, type: z.literal('constraints'), title: opt(80), items: z.array(z.string().trim().min(1).max(200)).min(1, 'Add at least one constraint').max(20) }),
  z.object({ ...common, type: z.literal('cards'), title: opt(80), intro: opt(300), deckIds: z.array(shortId).min(1, 'Choose at least one card deck').max(6) }),
  z.object({
    ...common, type: z.literal('links'), title: opt(80),
    items: z.array(z.object({ label: z.string().trim().min(1, 'Every link needs a label').max(80), url: httpsUrl })).min(1, 'Add at least one link').max(12),
  }),
  z.object({ ...common, type: z.literal('text'), title: opt(80), style: TextStyle.optional(), body: z.string().trim().min(1, 'A text block needs some text').max(3000) }),
  z.object({
    ...common, type: z.literal('image'),
    /** A web address, or an image uploaded in Admin (imageId). One of the two is needed. */
    url: httpsUrl.optional(),
    imageId: z.string().uuid().optional(),
    alt: z.string().trim().min(1, 'Describe the image for people who cannot see it').max(200),
    /** Three levels of text around the picture: a big headline, a caption, then small print. */
    headline: opt(100),
    caption: opt(200),
    note: opt(300),
    /** An optional button under the picture, e.g. "Open the playground". */
    buttonLabel: opt(60),
    buttonUrl: httpsUrl.optional(),
  }),
  /** A list of short points: key learning points, discussion questions, takeaways. */
  z.object({ ...common, type: z.literal('list'), title: opt(80), intro: opt(400), numbered: z.boolean().optional(), items: z.array(z.string().trim().min(1).max(300)).min(1, 'Add at least one point to the list').max(30) }),
  z.object({ ...common, type: z.literal('gallery'), title: opt(80), intro: opt(300), askContact: z.boolean().optional(), note: opt(300), /** Show a button to the separate gallery page. Off until the team is ready to share photos. */ showLink: z.boolean().optional() }),
  z.object({ ...common, type: z.literal('feedback'), title: opt(80), intro: opt(300) }),
  z.object({
    ...common, type: z.literal('promo'),
    title: z.string().trim().min(1, 'A promo block needs a heading').max(80),
    body: opt(600),
    /** Where the button and the QR code point. */
    url: httpsUrl.optional(),
    buttonLabel: opt(60),
    showQr: z.boolean().optional(),
    qrNote: opt(100),
    color: z.enum(DECK_COLOR_KEYS).optional(),
  }),
]);
export const CardDeckSchema = z.object({
  id: shortId,
  name: z.string().trim().min(1, 'Every card deck needs a name').max(60),
  /** The card colour for this deck (a role or discipline). See deckColors.ts. */
  color: z.enum(DECK_COLOR_KEYS).default('charcoal'),
  /** A card is its heading, or { text (the heading), subtitle?, color? }: a smaller line under the heading and/or its own colour instead of the deck's. */
  cards: z
    .array(z.union([z.string().trim().min(1).max(200), z.object({ text: z.string().trim().min(1).max(200), subtitle: z.string().trim().max(240).optional(), color: z.enum(DECK_COLOR_KEYS).optional() })]))
    .min(1, 'Add at least one card to each deck')
    .max(60),
});
export type Block = z.infer<typeof BlockSchema>;
export type CardDeck = z.infer<typeof CardDeckSchema>;

/** A QR code drawn over a slide of the type's own deck. x, y and size are fractions of the slide's width. */
export const SLIDE_QR_KINDS = ['student', 'feedback', 'gallery', 'teacher'] as const;
export const MAX_SLIDE_QRS = 12;
export const SlideQrSchema = z.object({
  slide: z.coerce.number().int().min(1).max(500),
  /** student = the participant page, feedback = the reflection form on it, gallery = the photo gallery page, teacher = teacher feedback. */
  kind: z.enum(SLIDE_QR_KINDS),
  x: z.coerce.number().min(0).max(0.95),
  y: z.coerce.number().min(0).max(0.95),
  size: z.coerce.number().min(0.05).max(0.5),
});
export type SlideQr = z.infer<typeof SlideQrSchema>;

export const TypeConfigSchema = z.object({
  /** The heading on the participant page. Blank = the workshop type's name. */
  title: z.string().trim().max(120).optional(),
  phases: z.array(PhaseSchema).min(1, 'Add at least one phase').max(MAX_PHASES),
  /** The countdown pill on the slides appears from this slide on (1 = from the start). */
  clockFromSlide: z.coerce.number().int().min(1).max(500).default(1),
  /** When the facilitator reaches slide N the countdown moves forward to phase M (both count from 1). */
  anchors: z.record(z.string().regex(/^\d+$/), z.coerce.number().int().min(1).max(MAX_PHASES)).default({}),
  /** The participant page, top to bottom. Empty = a heading and the plan. */
  blocks: z.array(BlockSchema).max(MAX_BLOCKS).default([]),
  /** Prompt-card decks that "cards" blocks draw from (a Shuffle button deals one card per deck). */
  cardDecks: z.array(CardDeckSchema).max(MAX_DECKS).default([]),
  /** QR codes drawn over slides in the projector view (the participant page, the reflection, the gallery). */
  slideQrs: z.array(SlideQrSchema).max(MAX_SLIDE_QRS).default([]),
  /** false = this workshop collects no teacher feedback (no tab, no form, no QR page). Absent = on. */
  teacherFeedback: z.boolean().optional(),
  /** false = this workshop has no reflection / participant feedback form. Absent = on. */
  participantFeedback: z.boolean().optional(),
  /** The teacher feedback form for this type. Absent = the standard school workshop questions. */
  teacherForm: TeacherFormSchema.optional(),
  /** The participant feedback form for this type (same kinds of questions as the teacher form). Absent = the standard statements. */
  participantForm: TeacherFormSchema.optional(),
}).superRefine((cfg, ctx) => {
  for (const [slide, phase] of Object.entries(cfg.anchors)) {
    if (phase > cfg.phases.length) {
      ctx.addIssue({ code: 'custom', path: ['anchors', slide], message: `Slide ${slide} points at phase ${phase}, but there are only ${cfg.phases.length} phases` });
    }
  }
  const deckIds = new Set<string>();
  cfg.cardDecks.forEach((d, i) => {
    if (deckIds.has(d.id)) ctx.addIssue({ code: 'custom', path: ['cardDecks', i, 'id'], message: 'Two card decks share an id' });
    deckIds.add(d.id);
  });
  const blockIds = new Set<string>();
  cfg.blocks.forEach((b, i) => {
    if (blockIds.has(b.id)) ctx.addIssue({ code: 'custom', path: ['blocks', i, 'id'], message: 'Two page blocks share an id' });
    blockIds.add(b.id);
    if (b.type === 'image') {
      if (!b.url && !b.imageId) ctx.addIssue({ code: 'custom', path: ['blocks', i, 'url'], message: 'An image block needs an uploaded image or an image address' });
      if (b.buttonLabel && !b.buttonUrl) ctx.addIssue({ code: 'custom', path: ['blocks', i, 'buttonUrl'], message: 'An image button needs a link' });
    }
    if (b.type === 'promo' && !b.url && (b.showQr || b.buttonLabel)) {
      ctx.addIssue({ code: 'custom', path: ['blocks', i, 'url'], message: 'A promo block with a button or QR code needs a link' });
    }
    if (b.type === 'cards' && b.deckIds.some((d) => !deckIds.has(d))) {
      ctx.addIssue({ code: 'custom', path: ['blocks', i, 'deckIds'], message: 'A cards block uses a card deck that no longer exists' });
    }
  });
});

export type TypeConfig = z.infer<typeof TypeConfigSchema>;

/** A sensible starting point for a new type. */
export const DEFAULT_TYPE_CONFIG: TypeConfig = {
  phases: [
    { title: 'Introduce', minutes: 5 },
    { title: 'Make', minutes: 20 },
    { title: 'Share', minutes: 10 },
  ],
  clockFromSlide: 1,
  anchors: {},
  blocks: [],
  cardDecks: [],
  slideQrs: [],
};

/** Reads a stored config, falling back to the defaults if it is missing or no longer valid. */
export function readTypeConfig(raw: unknown): TypeConfig {
  const parsed = TypeConfigSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_TYPE_CONFIG;
}

/** Slide limits for an uploaded deck (images are compressed to WebP in the browser before they are sent). */
export const MAX_SLIDES = 200;
export const MAX_SLIDE_BYTES = 1_800_000;

/** After slide `n` is deleted: its anchor goes, later slides move up one, and the clock start follows. */
export function configAfterSlideDelete(cfg: TypeConfig, n: number): TypeConfig {
  const anchors: Record<string, number> = {};
  for (const [k, phase] of Object.entries(cfg.anchors)) {
    const s = Number(k);
    if (s === n) continue;
    anchors[String(s > n ? s - 1 : s)] = phase;
  }
  const slideQrs = cfg.slideQrs.filter((q) => q.slide !== n).map((q) => (q.slide > n ? { ...q, slide: q.slide - 1 } : q));
  return { ...cfg, anchors, slideQrs, clockFromSlide: Math.max(1, cfg.clockFromSlide > n ? cfg.clockFromSlide - 1 : cfg.clockFromSlide) };
}

/** After slides `a` and `b` swap places: their anchors travel with them. */
export function configAfterSlideSwap(cfg: TypeConfig, a: number, b: number): TypeConfig {
  const anchors = { ...cfg.anchors };
  const ka = String(a);
  const kb = String(b);
  const va = anchors[ka];
  const vb = anchors[kb];
  delete anchors[ka];
  delete anchors[kb];
  if (va !== undefined) anchors[kb] = va;
  if (vb !== undefined) anchors[ka] = vb;
  const slideQrs = cfg.slideQrs.map((q) => (q.slide === a ? { ...q, slide: b } : q.slide === b ? { ...q, slide: a } : q));
  return { ...cfg, anchors, slideQrs };
}

/**
 * Checks a teacher's answers against a type's own teacher form. Returns the cleaned answers, or a message that
 * names the first question that is missing or wrong. Unknown keys are dropped.
 */
export function checkTeacherAnswers(form: TeacherFormConfig, raw: unknown): { answers: Record<string, string | string[] | number> } | { error: string } {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const answers: Record<string, string | string[] | number> = {};
  const nums = questionNumbers(form.questions);
  for (let i = 0; i < form.questions.length; i++) {
    const q = form.questions[i];
    const v = src[q.key];
    const where = nums[i] ? `question ${nums[i]}` : `"${q.label}"`;
    const missing = () => ({ error: nums[i] ? `Please answer question ${nums[i]}.` : `Please fill in "${q.label}".` });
    if (q.kind === 'text') {
      const t = typeof v === 'string' ? v.trim() : '';
      if (t.length > (q.field ? 200 : 1500)) return { error: `The answer to ${where} is too long.` };
      if (t && q.field === 'email' && !EMAIL_RE.test(t)) return { error: `"${q.label}" doesn't look like an email address.` };
      if (t) answers[q.key] = t;
      else if (q.required) return missing();
    } else if (q.kind === 'single') {
      if (typeof v === 'string' && v) {
        if (!q.choices.includes(v)) return { error: `The answer to ${where} is not on the list.` };
        answers[q.key] = v;
      } else if (q.required) return missing();
    } else if (q.kind === 'multi') {
      const list = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
      if (list.some((x) => !q.choices.includes(x))) return { error: `The answer to ${where} is not on the list.` };
      const uniq = [...new Set(list)];
      if (uniq.length) answers[q.key] = uniq;
      else if (q.required) return missing();
    } else {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v ? Number(v) : NaN;
      if (Number.isInteger(n) && n >= 1 && n <= 5) answers[q.key] = n;
      else if (v !== undefined && v !== null && v !== '') return { error: `The answer to ${where} should be a number from 1 to 5.` };
      else if (q.required) return missing();
    }
  }
  if (!Object.keys(answers).length) return { error: 'Answer at least one question before sending.' };
  return { answers };
}

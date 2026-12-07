// src/server/workshop.ts -- public. Wired in at /api/workshop via
// api/[...route].ts (and the dev middleware in astro.config.ts).
//
// GET  /api/workshop?code=ABC234   (the student and teacher QR link)
// GET  /api/workshop?key=<key>     (the facilitator's own link)
//   200 -> { role: 'student' | 'facilitator',  (plus `type: { id, name, config, slides, v }` when the booking runs a custom workshop type)
//            workshop: { code, schoolName, workshopDate, teams } }
//   404 -> unknown code or key
//   410 -> exists but is switched off, or (student code only) has expired. The facilitator link never expires;
//          only switching the workshop off closes it.
//
// GET  /api/workshop?code=ABC234&for=school   (the school feedback page: stays open for 21 days after the workshop date)
// GET  /api/workshop?key=<key>&notes=1   (facilitator only)
//   200 -> { notes: { "<slide>": "<edited notes>" } }   only the slides that were edited
// GET  /api/workshop?key=<key>&slide=N&v=<version>   (facilitator only; workshop types with an uploaded deck)
//   200 -> the slide's image (cached for a day; `v` changes when the slide is replaced)
// GET  /api/workshop?key=<key>&typeNotes=1   (facilitator only; workshop types with an uploaded deck)
//   200 -> { slides: [{ n, section, title, notes }] }   the deck's speaker notes
//
// GET  /api/workshop?typeImg=<id>   an image uploaded for an Image block (public; the page's blocks are not secret)
// GET  /api/workshop?photo=<id>     a gallery photo, only once the team has approved it
// GET  /api/workshop?code=ABC234&gallery=1   -> { photos: [{ id, caption, displayName }] }   the approved photos of that workshop
//
// POST /api/workshop               (feedback and notes; `kind` says which)
//   kind "student" (the default; sent with `code`):
//     { code, submissionId, scores: { reuse, connect, spatial, discover, team },
//       teamName?, whatWeMade?, interesting?, wouldChange? }
//     A booking whose workshop type has its own participant questions sends { code, submissionId, answers } instead.
//   kind "photo" (sent with `code`; a photo for the page's gallery, hidden until the team approves it):
//     { code, submissionId, image (a PNG/JPG/WebP data URL), caption?, displayName?, contact?, consent?: boolean }
//   kind "teacher" (sent with the student `code`, or with the facilitator `key` from the Teacher feedback tab):
//     { code | key, submissionId, engagement, observed[], appropriate, valuable?, improve?, recommend }
//     A booking whose workshop type has its own teacher form sends { code | key, submissionId, answers: { <question key>: answer } }
//     instead (checked against that form by checkTeacherAnswers).
//   kind "facilitator" (sent with the facilitator `key`, so students cannot send it):
//     { key, submissionId, answers: { outcomes, delivery, checks, open, onboarding } }
//   kind "school" (sent with `code`; the teacher liaison and other school staff):
//     { code, submissionId, answers: { q1 ... q15, q3_other } }   see schoolForm in workshopFeedback.ts
//   kind "notes" (sent with the facilitator `key`): { key, slide, notes }
//     saves the edited speaker notes for a slide, for every workshop; empty or null notes put the deck's version back.
//     For a booking that runs a workshop type, the notes are saved on that type's slide instead.
//   200 -> { ok: true }   (also when the same submissionId arrives twice)
//
// The questions and choices are listed in src/lib/constants/workshopFeedback.ts.
//
// The hub's content is not secret. The code ties a session to a booking
// (school name, team count) and lets us switch a workshop off afterwards.
// The facilitator key is a separate, longer value, so a student's link
// never shows the Facilitator tab.
//
// Rate limits are per IP and generous on purpose: a whole class sits behind
// one school Wi-Fi address and opens the QR link within the same minute.

import { z } from 'zod';
import { sendJson, parseRequestBody, formatZodError } from '../lib/apiHelper.js';
import { checkRateLimit } from '../lib/rateLimit.js';
import prisma from '../lib/prisma.js';
import { readTypeConfig, checkTeacherAnswers } from '../lib/workshopTypeConfig.js';
import { readImageDataUrl, MAX_PHOTO_BYTES } from '../lib/imageData.js';
import {
  schoolQuestions,
  studentStatements,
  teacherForm,
  facilitatorScaleAll,
  facilitatorOutcomes,
  facilitatorDeliveryOpen,
  facilitatorDeliveryChecks,
  facilitatorLegacyChecks,
  facilitatorYesPartlyNo,
  facilitatorOpen,
  facilitatorOnboarding,
} from '../lib/constants/workshopFeedback.js';

const clean = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));

const codeField = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,16}$/, 'Missing workshop code');
const keyField = z.string().trim().regex(/^[A-Za-z0-9]{5,24}$/, 'Missing facilitator link');
const submissionField = z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, 'Invalid submission id');

const score = z.coerce.number().int().min(1, 'Answer every statement').max(5, 'Answer every statement');

const StudentSchema = z.object({
  code: codeField,
  submissionId: submissionField,
  scores: z.object({
    reuse: score,
    connect: score,
    spatial: score,
    discover: score,
    team: score,
  }),
  teamName: clean(80),
  whatWeMade: clean(240),
  interesting: clean(500),
  wouldChange: clean(500),
});

const values = (choices: readonly { v: string }[]) => choices.map((c) => c.v) as [string, ...string[]];

const TeacherSchema = z.object({
  // Either the student code (the teacher's own QR link) or the facilitator key (the Teacher feedback tab).
  code: codeField.optional(),
  key: keyField.optional(),
  submissionId: submissionField,
  engagement: z.enum(values(teacherForm.engagement.choices), { message: 'Choose one for the first question' }),
  observed: z.array(z.enum(values(teacherForm.observed.choices))).max(10).default([]),
  appropriate: z.enum(values(teacherForm.appropriate.choices), { message: 'Choose one for the third question' }),
  valuable: clean(1500),
  improve: clean(1500),
  recommend: z.enum(values(teacherForm.recommend.choices), { message: 'Choose one for the last question' }),
}).refine((v) => !!v.code !== !!v.key, { message: 'Send the workshop code or the facilitator link' });

// The facilitator's answers are stored as one JSON object. Every known key is optional (a section can be
// skipped); unknown keys are dropped, and text is trimmed and length-limited.
const text = (max: number) => z.string().trim().max(max).optional();
const oneOf = (choices: readonly { v: string }[]) => z.enum(values(choices)).optional();
const shape = <T extends readonly { key: string }[]>(items: T, make: (item: T[number]) => z.ZodTypeAny) =>
  z.object(Object.fromEntries(items.map((i) => [i.key, make(i).optional()])) as Record<string, z.ZodTypeAny>).default({});

// Outcomes accept the old 1/2/3 values and checks accept the old `time` key, so a hub page that was
// open before the refinement can still send. The removed quick observations (`obs`) are simply dropped.
const FacilitatorAnswers = z.object({
  outcomes: shape(facilitatorOutcomes, () => oneOf(facilitatorScaleAll)),
  delivery: shape(facilitatorDeliveryOpen, () => text(1000)),
  checks: shape([...facilitatorDeliveryChecks, ...facilitatorLegacyChecks], () => z.object({ choice: oneOf(facilitatorYesPartlyNo), note: text(1000) })),
  open: shape(facilitatorOpen, () => text(1500)),
  // Guest facilitators only; the hub shows these after a pop-up.
  onboarding: z.object({
    prepared: oneOf(facilitatorOnboarding.prepared.choices),
    helped: z.array(z.enum(values(facilitatorOnboarding.helped.choices))).max(10).optional(),
    helpedOther: text(200),
    missing: text(2000),
    more: text(2000),
    future: oneOf(facilitatorOnboarding.future.choices),
    contact: text(200),
  }).default({}),
});

const StudentEnvelopeSchema = z.object({
  code: codeField,
  submissionId: submissionField,
  answers: z.record(z.string(), z.unknown()),
});

const PhotoSchema = z.object({
  code: codeField,
  submissionId: submissionField,
  image: z.string().max(2_300_000, 'That photo is too large.'),
  caption: clean(200),
  displayName: clean(80),
  contact: clean(200),
  consent: z.boolean().optional().default(false),
});
const MAX_PHOTOS_PER_WORKSHOP = 300;

const TeacherEnvelopeSchema = z.object({
  code: codeField.optional(),
  key: keyField.optional(),
  submissionId: submissionField,
  answers: z.record(z.string(), z.unknown()),
}).refine((v) => !!v.code !== !!v.key, { message: 'Send the workshop code or the facilitator link' });

const NotesSchema = z.object({
  key: keyField,
  slide: z.coerce.number().int().min(1).max(100),
  notes: z.string().max(4000).nullable(),
});

// The school evaluation: the answers object is built from the questions, so a new question only needs adding
// to schoolForm. Required questions are checked afterwards (missingSchoolAnswer) so the message can name one.
const schoolShape: Record<string, z.ZodTypeAny> = {};
for (const q of schoolQuestions) {
  if (q.kind === 'single') schoolShape[q.key] = oneOf(q.choices);
  else if (q.kind === 'multi') {
    schoolShape[q.key] = z.array(z.enum(values(q.choices))).max(12).optional();
    schoolShape[`${q.key}_other`] = text(300);
  } else if (q.kind === 'text') schoolShape[q.key] = text(3000);
  else schoolShape[q.key] = q.type === 'email' ? z.union([z.literal(''), z.string().trim().max(200).email('Check the email address')]).optional() : text(200);
}

const SchoolSchema = z.object({
  code: codeField,
  submissionId: submissionField,
  answers: z.object(schoolShape).default({}),
});

/** The first required school question that has no answer, or null. The testimonial permission is needed only when one was written. */
function missingSchoolAnswer(a: Record<string, any>): { key: string; n: number } | null {
  const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : typeof v === 'string' ? v.trim().length > 0 : v != null);
  for (const q of schoolQuestions) {
    const needed = q.key === 'q12' ? filled(a.q11) : !q.optional;
    if (!needed) continue;
    const ok = q.kind === 'multi' ? filled(a[q.key]) || filled(a[`${q.key}_other`]) : filled(a[q.key]);
    if (!ok) return { key: q.key, n: q.n };
  }
  return null;
}

const FacilitatorSchema = z.object({
  key: keyField,
  submissionId: submissionField,
  answers: FacilitatorAnswers,
});

/** True when the object holds at least one non-empty answer anywhere inside it. */
function hasAnyAnswer(v: unknown): boolean {
  if (typeof v === 'string') return v.trim().length > 0;
  if (v && typeof v === 'object') return Object.values(v as object).some(hasAnyAnswer);
  return false;
}

/** Drops empty strings and empty groups so the stored JSON only holds what was answered. */
function prune(v: any): any {
  if (typeof v === 'string') return v.trim() || undefined;
  if (Array.isArray(v)) {
    const items = [...new Set(v.map(prune).filter((x) => x !== undefined))];
    return items.length ? items : undefined;
  }
  if (v && typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x);
      if (p !== undefined) out[k] = p;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return v ?? undefined;
}

// The facilitator link never expires: it only stops working when the workshop is switched off (active = false).
function isLiveForFacilitator(row: { active: boolean }): boolean {
  return row.active;
}

function isLive(row: { active: boolean; expiresAt: Date | null }): boolean {
  return row.active && !(row.expiresAt && row.expiresAt.getTime() < Date.now());
}

// School staff often answer a few days after the workshop, so their form stays open for 21 days after the
// workshop date (or until the code's own cut-off if that is later, or for 21 days after the cut-off when no date
// is set). Switching a workshop off (active = false) still closes it.
const SCHOOL_GRACE_MS = 21 * 86_400_000;
function isLiveForSchool(row: { active: boolean; expiresAt: Date | null; workshopDate?: Date | null }): boolean {
  if (!row.active) return false;
  const closes = Math.max(
    row.workshopDate ? row.workshopDate.getTime() + SCHOOL_GRACE_MS : 0,
    row.expiresAt ? row.expiresAt.getTime() + (row.workshopDate ? 0 : SCHOOL_GRACE_MS) : 0,
  );
  return closes === 0 || closes >= Date.now();
}

export default async function handler(req: any, res: any): Promise<any> {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // 200 a minute is far above a classroom scanning a QR code together and far
  // below what is needed to guess a 6-character code (31^6 possibilities).
  // Slide images get their own, larger allowance: a whole deck is fetched in one go and a class shares one address.
  const isSlideImage = req.method === 'GET' && /[?&](slide=\d|typeImg=|photo=)/.test(String(req.url || ''));
  const rate = checkRateLimit(req, {
    limit: isSlideImage ? 1000 : req.method === 'POST' ? 300 : 200,
    windowMs: 60000,
    prefix: isSlideImage ? 'workshop-slide' : req.method === 'POST' ? 'workshop-feedback' : 'workshop',
  });
  if (!rate.success) return sendJson(res, 429, { error: 'Too many attempts. Wait a minute and try again.' });

  if (!prisma) {
    return sendJson(res, 503, process.env.NODE_ENV !== 'production'
      ? { error: 'Dev: no database is configured. Set DATABASE_URL in .env and restart the dev server.', dev: true }
      : { error: 'Not configured' });
  }

  if (req.method === 'POST') {
    const body = parseRequestBody(req) as any;
    const kind = body && typeof body === 'object' && typeof body.kind === 'string' ? body.kind : 'student';
    if (kind !== 'student' && kind !== 'teacher' && kind !== 'facilitator' && kind !== 'notes' && kind !== 'school' && kind !== 'photo') {
      return sendJson(res, 400, { error: 'Unknown feedback type' });
    }
    // A custom teacher form sends `answers` (and none of the fixed questions); it is checked after the booking is found.
    const customTeacher = kind === 'teacher' && body && typeof body === 'object' && body.answers !== undefined;
    // Likewise a custom participant form sends `answers` instead of the five scores.
    const customStudent = kind === 'student' && body && typeof body === 'object' && body.answers !== undefined;
    const schema = kind === 'photo' ? PhotoSchema : customStudent ? StudentEnvelopeSchema : customTeacher ? TeacherEnvelopeSchema : kind === 'teacher' ? TeacherSchema : kind === 'facilitator' ? FacilitatorSchema : kind === 'notes' ? NotesSchema : kind === 'school' ? SchoolSchema : StudentSchema;
    const parsed = (schema as z.ZodTypeAny).safeParse(body);
    if (!parsed.success) {
      const formatted = formatZodError(parsed.error);
      return sendJson(res, 400, { error: formatted.message, fieldErrors: formatted.fieldErrors });
    }
    const data = parsed.data as any;
    try {
      const select = { id: true, teams: true, active: true, expiresAt: true, workshopDate: true, typeId: true, ...(customTeacher || customStudent || kind === 'teacher' || kind === 'student' ? { type: { select: { config: true } } } : {}) } as const;
      // The facilitator link (and anything sent with it) never expires; codes follow their own windows.
      const byKey = kind === 'facilitator' || kind === 'notes' || (kind === 'teacher' && !!data.key);
      const workshop = byKey
        ? await prisma.workshop.findFirst({ where: { facilitatorKey: { equals: data.key, mode: 'insensitive' } }, select })
        : await prisma.workshop.findUnique({ where: { code: data.code }, select });
      if (!workshop) return sendJson(res, 404, { error: byKey ? 'Facilitator link not found' : 'Code not found' });
      const open = byKey ? isLiveForFacilitator(workshop) : kind === 'school' ? isLiveForSchool(workshop) : isLive(workshop);
      if (!open) return sendJson(res, 410, { error: byKey ? 'This workshop has been switched off' : 'This workshop code has expired' });

      if (kind === 'notes') {
        const text = (data.notes ?? '').trim();
        if ((workshop as any).typeId) {
          // A workshop type keeps its notes on its own slides (the team edits them in Admin too).
          const done = await prisma.workshopTypeSlide.updateMany({
            where: { typeId: (workshop as any).typeId, n: data.slide },
            data: { notes: text || null },
          });
          if (!done.count) return sendJson(res, 404, { error: 'Slide not found' });
        } else if (text) {
          await prisma.workshopSlideNote.upsert({
            where: { slide: data.slide },
            create: { slide: data.slide, notes: text },
            update: { notes: text },
          });
        } else {
          await prisma.workshopSlideNote.deleteMany({ where: { slide: data.slide } });
        }
        res.setHeader('Cache-Control', 'no-store');
        return sendJson(res, 200, { ok: true });
      }

      // A workshop type can switch teacher or participant feedback off altogether.
      if ((kind === 'teacher' || kind === 'student') && (workshop as any).type) {
        const cfg = readTypeConfig((workshop as any).type.config);
        if ((kind === 'teacher' ? cfg.teacherFeedback : cfg.participantFeedback) === false) {
          return sendJson(res, 409, { error: kind === 'teacher' ? 'Teacher feedback is switched off for this workshop.' : 'Feedback is switched off for this workshop.' });
        }
      }

      try {
        if (kind === 'photo') {
          const img = readImageDataUrl(data.image, MAX_PHOTO_BYTES);
          if ('error' in img) return sendJson(res, 400, { error: img.error });
          const have = await prisma.workshopPhoto.count({ where: { workshopId: workshop.id } });
          if (have >= MAX_PHOTOS_PER_WORKSHOP) return sendJson(res, 400, { error: 'The gallery is full.' });
          await prisma.workshopPhoto.create({
            data: {
              workshopId: workshop.id,
              submissionId: data.submissionId,
              image: img.bytes,
              contentType: img.contentType,
              caption: data.caption,
              displayName: data.displayName,
              contact: data.contact,
              approved: false,
              shareOk: data.consent === true,
            },
          });
        } else if (kind === 'student' && customStudent) {
          const form = (workshop as any).type ? readTypeConfig((workshop as any).type.config).participantForm : undefined;
          if (!form) return sendJson(res, 400, { error: "This workshop doesn't have its own feedback questions." });
          const checked = checkTeacherAnswers(form, data.answers);
          if ('error' in checked) return sendJson(res, 400, { error: checked.error });
          await prisma.workshopFeedback.create({
            data: { workshopId: workshop.id, submissionId: data.submissionId, answers: checked.answers },
          });
        } else if (kind === 'student') {
          await prisma.workshopFeedback.create({
            data: {
              workshopId: workshop.id,
              submissionId: data.submissionId,
              scoreReuse: data.scores.reuse,
              scoreConnect: data.scores.connect,
              scoreSpatial: data.scores.spatial,
              scoreDiscover: data.scores.discover,
              scoreTeam: data.scores.team,
              whatWeMade: data.whatWeMade,
              interesting: data.interesting,
              wouldChange: data.wouldChange,
              teamName: data.teamName,
            },
          });
        } else if (kind === 'school') {
          const missing = missingSchoolAnswer(data.answers);
          if (missing) {
            return sendJson(res, 400, { error: `Please answer question ${missing.n}.`, fieldErrors: { [missing.key]: [`Please answer question ${missing.n}.`] } });
          }
          await prisma.workshopSchoolFeedback.create({
            data: { workshopId: workshop.id, submissionId: data.submissionId, answers: prune(data.answers) ?? {} },
          });
        } else if (kind === 'teacher' && customTeacher) {
          const form = (workshop as any).type ? readTypeConfig((workshop as any).type.config).teacherForm : undefined;
          if (!form) return sendJson(res, 400, { error: "This workshop doesn't have a custom teacher form." });
          const checked = checkTeacherAnswers(form, data.answers);
          if ('error' in checked) return sendJson(res, 400, { error: checked.error });
          await prisma.workshopTeacherFeedback.create({
            data: { workshopId: workshop.id, submissionId: data.submissionId, observed: [], answers: checked.answers },
          });
        } else if (kind === 'teacher') {
          await prisma.workshopTeacherFeedback.create({
            data: {
              workshopId: workshop.id,
              submissionId: data.submissionId,
              engagement: data.engagement,
              observed: [...new Set<string>(data.observed)],
              appropriate: data.appropriate,
              valuable: data.valuable,
              improve: data.improve,
              recommend: data.recommend,
            },
          });
        } else {
          if (!hasAnyAnswer(data.answers)) {
            return sendJson(res, 400, { error: 'Answer at least one question before sending.' });
          }
          await prisma.workshopFacilitatorFeedback.create({
            data: { workshopId: workshop.id, submissionId: data.submissionId, answers: prune(data.answers) ?? {} },
          });
        }
      } catch (err: any) {
        // The same submission arriving twice (a retry or a double tap) is fine.
        if (err?.code !== 'P2002') throw err;
      }
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      console.error('[workshop] Feedback save failed:', err);
      // On a developer's machine, say what is wrong (usually a database or Prisma client that is behind the
      // schema). The page shows this only when `dev` is set; in production the message stays generic.
      if (process.env.NODE_ENV !== 'production') {
        const code = (err as any)?.code;
        const msg = String((err as any)?.message || err);
        const behind = code === 'P2021' || code === 'P2022' || /does not exist|Unknown (argument|field)|Invalid `prisma/i.test(msg);
        const detail = behind
          ? 'Dev: the database or the Prisma client is behind the schema. Run pnpm db:generate and pnpm db:push, then restart the dev server.'
          : `Dev: ${msg.split('\n').filter(Boolean).pop()?.slice(0, 240) || 'save failed'}`;
        return sendJson(res, 500, { error: detail, dev: true });
      }
      return sendJson(res, 500, { error: 'We could not save your feedback. Please try again.' });
    }
  }

  const { searchParams } = new URL(req.url, 'http://placeholder.local');
  const code = (searchParams.get('code') || '').trim().toUpperCase();
  const key = (searchParams.get('key') || '').trim();
  const bykey = !!key;

  // A picture for an Image block, or an approved gallery photo. Both are public (the page they sit on is), and an
  // unapproved photo is never served here: the team previews those in Admin.
  const typeImgId = searchParams.get('typeImg');
  const photoId = searchParams.get('photo');
  if (typeImgId || photoId) {
    const id = (typeImgId || photoId || '').trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return sendJson(res, 404, { error: 'Not found' });
    try {
      const row: { image: Uint8Array; contentType: string } | null = typeImgId
        ? await prisma.workshopTypeImage.findUnique({ where: { id }, select: { image: true, contentType: true } })
        : await prisma.workshopPhoto.findFirst({ where: { id, approved: true }, select: { image: true, contentType: true } });
      if (!row) return sendJson(res, 404, { error: 'Not found' });
      res.statusCode = 200;
      res.setHeader('Content-Type', row.contentType || 'image/webp');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // An uploaded block image never changes (a new upload gets a new id); a photo can be hidden again, so it caches for less.
      res.setHeader('Cache-Control', typeImgId ? 'public, max-age=86400' : 'public, max-age=600');
      return res.end(Buffer.from(row.image));
    } catch (err) {
      console.error('[workshop] Image lookup failed:', err);
      return sendJson(res, 500, { error: 'Unable to load the image right now.' });
    }
  }

  if (bykey ? !/^[A-Za-z0-9]{5,24}$/.test(key) : !/^[A-Z0-9]{4,16}$/.test(code)) {
    return sendJson(res, 404, { error: 'Code not found' });
  }

  // The approved photos of this workshop (the page's Gallery block).
  if (searchParams.get('gallery')) {
    try {
      const w = await prisma.workshop.findFirst({
        where: bykey ? { facilitatorKey: { equals: key, mode: 'insensitive' } } : { code },
        select: { id: true, active: true, expiresAt: true },
      });
      if (!w) return sendJson(res, 404, { error: 'Code not found' });
      if (!(bykey ? isLiveForFacilitator(w) : isLive(w))) return sendJson(res, 410, { error: 'This workshop has been switched off' });
      const photos = await prisma.workshopPhoto.findMany({
        where: { workshopId: w.id, approved: true },
        orderBy: { createdAt: 'asc' },
        take: 200,
        select: { id: true, caption: true, displayName: true, createdAt: true },
      });
      res.setHeader('Cache-Control', 'no-store');
      // Only the year is needed (the gallery's wall labels show it); the exact time stays private.
      return sendJson(res, 200, { photos: photos.map((p: { id: string; caption: string | null; displayName: string | null; createdAt: Date }) => ({ id: p.id, caption: p.caption, displayName: p.displayName, year: p.createdAt.getFullYear() })) });
    } catch (err) {
      console.error('[workshop] Gallery lookup failed:', err);
      return sendJson(res, 500, { error: 'Unable to load the gallery right now.' });
    }
  }

  // A slide of the workshop type's uploaded deck (facilitator link only: the deck is not for students).
  if (bykey && searchParams.get('slide')) {
    const n = Number(searchParams.get('slide'));
    if (!Number.isInteger(n) || n < 1 || n > 500) return sendJson(res, 404, { error: 'Slide not found' });
    try {
      const row = await prisma.workshop.findFirst({
        where: { facilitatorKey: { equals: key, mode: 'insensitive' } },
        select: { active: true, typeId: true },
      });
      if (!row) return sendJson(res, 404, { error: 'Facilitator link not found' });
      if (!isLiveForFacilitator(row)) return sendJson(res, 410, { error: 'This workshop has been switched off' });
      const slide = row.typeId
        ? await prisma.workshopTypeSlide.findUnique({ where: { typeId_n: { typeId: row.typeId, n } }, select: { image: true, contentType: true } })
        : null;
      if (!slide || !slide.image) return sendJson(res, 404, { error: 'Slide not found' });
      res.statusCode = 200;
      res.setHeader('Content-Type', slide.contentType || 'image/webp');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // The version in the link changes whenever a slide is replaced, so a day of caching is safe.
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.end(Buffer.from(slide.image));
    } catch (err) {
      console.error('[workshop] Slide lookup failed:', err);
      return sendJson(res, 500, { error: 'Unable to load the slide right now.' });
    }
  }

  // The speaker notes of the workshop type's deck, in the same shape as the built-in deck's notes file.
  if (bykey && searchParams.get('typeNotes')) {
    try {
      const row = await prisma.workshop.findFirst({
        where: { facilitatorKey: { equals: key, mode: 'insensitive' } },
        select: { active: true, typeId: true },
      });
      if (!row) return sendJson(res, 404, { error: 'Facilitator link not found' });
      if (!isLiveForFacilitator(row)) return sendJson(res, 410, { error: 'This workshop has been switched off' });
      const rows = row.typeId
        ? await prisma.workshopTypeSlide.findMany({ where: { typeId: row.typeId }, orderBy: { n: 'asc' }, select: { n: true, notes: true } })
        : [];
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, { slides: rows.map((r: { n: number; notes: string | null }) => ({ n: r.n, section: '', title: `Slide ${r.n}`, notes: r.notes ?? '' })) });
    } catch (err) {
      console.error('[workshop] Type notes lookup failed:', err);
      return sendJson(res, 500, { error: 'Unable to load the notes right now.' });
    }
  }

  // The facilitator's edited speaker notes (only the slides that were changed).
  if (bykey && searchParams.get('notes')) {
    try {
      const row = await prisma.workshop.findFirst({
        where: { facilitatorKey: { equals: key, mode: 'insensitive' } },
        select: { active: true, expiresAt: true },
      });
      if (!row) return sendJson(res, 404, { error: 'Facilitator link not found' });
      if (!isLiveForFacilitator(row)) return sendJson(res, 410, { error: 'This workshop has been switched off' });
      const rows = await prisma.workshopSlideNote.findMany({ select: { slide: true, notes: true } });
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, { notes: Object.fromEntries(rows.map((r: { slide: number; notes: string }) => [String(r.slide), r.notes])) });
    } catch (err) {
      console.error('[workshop] Notes lookup failed:', err);
      return sendJson(res, 500, { error: 'Unable to load the notes right now.' });
    }
  }

  try {
    const select = { code: true, schoolName: true, workshopDate: true, teams: true, galleryTitle: true, gallerySeries: true, galleryIntro: true, active: true, expiresAt: true, type: { select: { id: true, name: true, config: true, slides: { select: { n: true, updatedAt: true } } } } } as const;
    const row = bykey
      ? await prisma.workshop.findFirst({ where: { facilitatorKey: { equals: key, mode: 'insensitive' } }, select })
      : await prisma.workshop.findUnique({ where: { code }, select });
    if (!row) return sendJson(res, 404, { error: 'Code not found' });
    const forSchool = !bykey && searchParams.get('for') === 'school';
    if (!(bykey ? isLiveForFacilitator(row) : forSchool ? isLiveForSchool(row) : isLive(row))) {
      return sendJson(res, 410, { error: bykey ? 'This workshop has been switched off' : 'This workshop code has expired' });
    }
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, {
      role: bykey ? 'facilitator' : 'student',
      workshop: {
        code: row.code,
        schoolName: row.schoolName,
        workshopDate: row.workshopDate ? row.workshopDate.toISOString().slice(0, 10) : null,
        teams: row.teams,
        // Optional wording for the gallery page; null = the page's default.
        galleryTitle: row.galleryTitle ?? null,
        gallerySeries: row.gallerySeries ?? null,
        galleryIntro: row.galleryIntro ?? null,
      },
      // The workshop type this booking runs (phases, slides, page blocks). Absent = the built-in school workshop.
      // `slides` is the uploaded deck's length (0 = none) and `v` its newest change, used to refresh cached images.
      // Students get the page text but the slide images only load for the facilitator link.
      ...(row.type
        ? {
            type: {
              id: row.type.id,
              name: row.type.name,
              config: readTypeConfig(row.type.config),
              slides: (row.type.slides ?? []).length,
              v: Math.max(0, ...(row.type.slides ?? []).map((x: { updatedAt: Date }) => new Date(x.updatedAt).getTime())),
            },
          }
        : {}),
    });
  } catch (err) {
    console.error('[workshop] Lookup failed:', err);
    return sendJson(res, 500, { error: 'Unable to check that code right now.' });
  }
}

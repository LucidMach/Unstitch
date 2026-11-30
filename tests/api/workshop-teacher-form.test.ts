import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({
  workshop: { findFirst: vi.fn(), findUnique: vi.fn() },
  workshopTeacherFeedback: { create: vi.fn(), findMany: vi.fn() },
  workshopFeedback: { findMany: vi.fn() },
  workshopFacilitatorFeedback: { findMany: vi.fn() },
  workshopSchoolFeedback: { findMany: vi.fn() },
}));
vi.mock('../../src/lib/prisma.js', () => ({ default: db }));

import publicHandler from '../../src/server/workshop.js';
import adminWorkshops from '../../src/server/admin/workshops.js';
import { buildAdminSessionCookie } from '../../src/lib/adminAuth.js';
import { TypeConfigSchema, TeacherFormSchema, checkTeacherAnswers } from '../../src/lib/workshopTypeConfig.js';

function mockRes() {
  const res: any = {
    statusCode: 200, headers: {}, body: null,
    setHeader(k: string, v: string) { res.headers[k.toLowerCase()] = v; return res; },
    end(d?: any) { if (typeof d === 'string') { try { res.body = JSON.parse(d); } catch { res.body = d; } } return res; },
  };
  return res;
}

const FORM = {
  title: 'About the session',
  questions: [
    { key: 'engaged', label: 'How engaged were they?', kind: 'scale', low: 'Not', high: 'Very', required: true },
    { key: 'liked', label: 'What did they like?', kind: 'multi', choices: ['Building', 'Teamwork', 'Slides'] },
    { key: 'again', label: 'Run it again?', kind: 'single', choices: ['Yes', 'No'], required: true },
    { key: 'notes', label: 'Anything else?', kind: 'text' },
  ],
};
const CONFIG = { phases: [{ title: 'A', minutes: 5 }], teacherForm: FORM };

describe('teacher form config', () => {
  it('accepts a valid form and fills defaults', () => {
    const f = TeacherFormSchema.parse(FORM);
    expect(f.questions[1].choices).toEqual(['Building', 'Teamwork', 'Slides']);
    expect(f.questions[3].required).toBe(false);
    expect(TypeConfigSchema.parse(CONFIG).teacherForm?.questions).toHaveLength(4);
    expect(TypeConfigSchema.parse({ phases: [{ title: 'A', minutes: 5 }] }).teacherForm).toBeUndefined();
  });
  it('rejects no questions, a pick-one with one answer, duplicate keys, bad keys and more than 20 questions', () => {
    expect(TeacherFormSchema.safeParse({ questions: [] }).success).toBe(false);
    expect(TeacherFormSchema.safeParse({ questions: [{ key: 'a', label: 'Q', kind: 'single', choices: ['Only'] }] }).success).toBe(false);
    expect(TeacherFormSchema.safeParse({ questions: [{ key: 'a', label: 'Q', kind: 'text' }, { key: 'a', label: 'R', kind: 'text' }] }).success).toBe(false);
    expect(TeacherFormSchema.safeParse({ questions: [{ key: 'A b', label: 'Q', kind: 'text' }] }).success).toBe(false);
    expect(TeacherFormSchema.safeParse({ questions: Array.from({ length: 21 }, (_, i) => ({ key: `q${i}`, label: 'Q', kind: 'text' })) }).success).toBe(false);
  });
});

describe('checkTeacherAnswers', () => {
  const form = TeacherFormSchema.parse(FORM);
  it('keeps valid answers, trims text, and drops unknown keys', () => {
    const r: any = checkTeacherAnswers(form, { engaged: 4, liked: ['Building', 'Building', 'Slides'], again: 'Yes', notes: '  fun  ', extra: 'x' });
    expect(r.answers).toEqual({ engaged: 4, liked: ['Building', 'Slides'], again: 'Yes', notes: 'fun' });
  });
  it('names the first required question that is missing', () => {
    expect((checkTeacherAnswers(form, { again: 'Yes' }) as any).error).toBe('Please answer question 1.');
    expect((checkTeacherAnswers(form, { engaged: 3 }) as any).error).toBe('Please answer question 3.');
  });
  it('refuses answers that are not on the list, scales out of range, and empty submissions', () => {
    expect((checkTeacherAnswers(form, { engaged: 3, again: 'Maybe' }) as any).error).toMatch(/not on the list/);
    expect((checkTeacherAnswers(form, { engaged: 9, again: 'Yes' }) as any).error).toMatch(/1 to 5/);
    expect((checkTeacherAnswers(form, { engaged: 3, again: 'Yes', liked: ['Nope'] }) as any).error).toMatch(/not on the list/);
    const optional = TeacherFormSchema.parse({ questions: [{ key: 'a', label: 'Q', kind: 'text' }] });
    expect((checkTeacherAnswers(optional, {}) as any).error).toMatch(/at least one/);
  });
});

describe('POST /api/workshop (custom teacher form)', () => {
  let ip = 0;
  const post = async (body: any) => {
    const res = mockRes();
    await publicHandler({ method: 'POST', url: '/api/workshop', headers: { 'x-forwarded-for': `10.5.0.${++ip}` }, body } as any, res);
    return res;
  };
  const live = { id: 'w1', teams: 9, active: true, expiresAt: null, workshopDate: null, typeId: 'ty1' };
  beforeEach(() => vi.clearAllMocks());

  it('saves the answers as JSON and leaves the fixed columns empty (code link)', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, type: { config: CONFIG } });
    const res = await post({ kind: 'teacher', code: 'k7q4mx', submissionId: 'sub-12345678', answers: { engaged: 5, again: 'Yes', liked: ['Teamwork'] } });
    expect(res.statusCode).toBe(200);
    expect(db.workshopTeacherFeedback.create.mock.calls[0][0].data).toEqual({ workshopId: 'w1', submissionId: 'sub-12345678', observed: [], answers: { engaged: 5, liked: ['Teamwork'], again: 'Yes' } });
  });

  it('also works from the Teacher feedback tab (facilitator key)', async () => {
    db.workshop.findFirst.mockResolvedValue({ ...live, type: { config: CONFIG } });
    const res = await post({ kind: 'teacher', key: 'FACKEY123', submissionId: 'sub-12345679', answers: { engaged: 2, again: 'No' } });
    expect(res.statusCode).toBe(200);
    expect(db.workshopTeacherFeedback.create).toHaveBeenCalled();
  });

  it('refuses a missing required answer with its question number, and saves nothing', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, type: { config: CONFIG } });
    const res = await post({ kind: 'teacher', code: 'K7Q4MX', submissionId: 'sub-1234567a', answers: { engaged: 2 } });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe('Please answer question 3.');
    expect(db.workshopTeacherFeedback.create).not.toHaveBeenCalled();
  });

  it('refuses custom answers for a booking whose type has no teacher form', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, type: { config: { phases: [{ title: 'A', minutes: 5 }] } } });
    expect((await post({ kind: 'teacher', code: 'K7Q4MX', submissionId: 'sub-1234567b', answers: { a: 1 } })).statusCode).toBe(400);
    db.workshop.findUnique.mockResolvedValue({ ...live, typeId: null, type: null });
    expect((await post({ kind: 'teacher', code: 'K7Q4MX', submissionId: 'sub-1234567c', answers: { a: 1 } })).statusCode).toBe(400);
    expect(db.workshopTeacherFeedback.create).not.toHaveBeenCalled();
  });

  it('still needs exactly one of the code or the key, and the standard form still validates as before', async () => {
    expect((await post({ kind: 'teacher', code: 'K7Q4MX', key: 'FACKEY123', submissionId: 'sub-1234567d', answers: { a: 1 } })).statusCode).toBe(400);
    expect((await post({ kind: 'teacher', code: 'K7Q4MX', submissionId: 'sub-1234567e', engagement: 'very' })).statusCode).toBe(400);
  });

  it('a repeated submission counts once', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, type: { config: CONFIG } });
    db.workshopTeacherFeedback.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    expect((await post({ kind: 'teacher', code: 'K7Q4MX', submissionId: 'sub-1234567f', answers: { engaged: 5, again: 'Yes' } })).statusCode).toBe(200);
  });
});

describe('admin read-out', () => {
  beforeEach(() => { vi.clearAllMocks(); process.env.SESSION_SECRET = 'test-secret-teacher-form'; });
  const get = async () => {
    const res = mockRes();
    await adminWorkshops({ method: 'GET', url: '/api/admin/workshops?feedback=w1', headers: { cookie: buildAdminSessionCookie().split(';')[0] } } as any, res);
    return res;
  };
  it('returns the booking\'s own teacher form with the answers', async () => {
    db.workshopFeedback.findMany.mockResolvedValue([]);
    db.workshopFacilitatorFeedback.findMany.mockResolvedValue([]);
    db.workshopSchoolFeedback.findMany.mockResolvedValue([]);
    db.workshopTeacherFeedback.findMany.mockResolvedValue([{ id: 't1', answers: { engaged: 4 } }]);
    db.workshop.findUnique.mockResolvedValue({ type: { config: CONFIG } });
    const res = await get();
    expect(res.body.teacherForm.questions).toHaveLength(4);
    expect(db.workshopTeacherFeedback.findMany.mock.calls[0][0].select.answers).toBe(true);
    db.workshop.findUnique.mockResolvedValue({ type: null });
    expect((await get()).body.teacherForm).toBeNull();
  });
});

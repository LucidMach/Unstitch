import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({
  workshop: { findFirst: vi.fn(), findUnique: vi.fn() },
  workshopFeedback: { create: vi.fn(), findMany: vi.fn() },
  workshopPhoto: { create: vi.fn(), count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
  workshopType: { findUnique: vi.fn(), update: vi.fn() },
  workshopTypeImage: { create: vi.fn(), count: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
}));
vi.mock('../../src/lib/prisma.js', () => ({ default: db }));

import publicHandler from '../../src/server/workshop.js';
import adminWorkshops from '../../src/server/admin/workshops.js';
import typesHandler from '../../src/server/admin/workshop-types.js';
import { buildAdminSessionCookie } from '../../src/lib/adminAuth.js';
import { TypeConfigSchema, BlockSchema } from '../../src/lib/workshopTypeConfig.js';

function mockRes() {
  const res: any = {
    statusCode: 200, headers: {}, body: null, raw: null,
    setHeader(k: string, v: string) { res.headers[k.toLowerCase()] = v; return res; },
    end(d?: any) { res.raw = d; if (typeof d === 'string') { try { res.body = JSON.parse(d); } catch { res.body = d; } } return res; },
  };
  return res;
}

const PID = '22222222-2222-4222-8222-222222222222';
const TID = '11111111-1111-4111-8111-111111111111';
const webp = () => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(30, 1)]);
const dataUrl = (b: Buffer, t = 'webp') => `data:image/${t};base64,${b.toString('base64')}`;
let ip = 0;
const post = async (body: any) => { const res = mockRes(); await publicHandler({ method: 'POST', url: '/api/workshop', headers: { 'x-forwarded-for': `10.9.0.${++ip}` }, body } as any, res); return res; };
const get = async (qs: string) => { const res = mockRes(); await publicHandler({ method: 'GET', url: `/api/workshop?${qs}`, headers: { 'x-forwarded-for': `10.9.1.${++ip}` } } as any, res); return res; };
const live = { id: 'w1', teams: 9, active: true, expiresAt: null, workshopDate: null, typeId: 'ty1' };

describe('gallery photos from participants', () => {
  beforeEach(() => { vi.clearAllMocks(); db.workshop.findUnique.mockResolvedValue(live); db.workshopPhoto.count.mockResolvedValue(0); });
  const photo = (extra: any = {}) => ({ kind: 'photo', code: 'k7q4mx', submissionId: 'photo12345', image: dataUrl(webp()), consent: true, ...extra });

  it('stores a photo as pending (not approved) with the optional name, caption and contact', async () => {
    const res = await post(photo({ caption: ' My bag ', displayName: 'Sam', contact: 'sam@example.com' }));
    expect(res.statusCode).toBe(200);
    const data = db.workshopPhoto.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ workshopId: 'w1', submissionId: 'photo12345', caption: 'My bag', displayName: 'Sam', contact: 'sam@example.com', approved: false, contentType: 'image/webp' });
    expect(Buffer.isBuffer(data.image)).toBe(true);
  });
  it('the share tick is optional: it is stored, and an unticked photo is still kept (privately)', async () => {
    expect((await post(photo({ consent: true }))).statusCode).toBe(200);
    expect(db.workshopPhoto.create.mock.calls.at(-1)![0].data.shareOk).toBe(true);
    expect((await post(photo({ consent: false, submissionId: 'photo12346' }))).statusCode).toBe(200);
    expect(db.workshopPhoto.create.mock.calls.at(-1)![0].data.shareOk).toBe(false);
    expect((await post({ ...photo({ submissionId: 'photo12347' }), consent: undefined })).statusCode).toBe(200);
    expect(db.workshopPhoto.create.mock.calls.at(-1)![0].data.shareOk).toBe(false);
  });
  it('refuses something that is not really an image, or too big', async () => {
    expect((await post(photo({ image: dataUrl(Buffer.from('<script>alert(1)</script>')) }))).statusCode).toBe(400);
    expect((await post(photo({ image: 'data:text/html;base64,PGI+' }))).statusCode).toBe(400);
    expect((await post(photo({ image: dataUrl(Buffer.concat([webp(), Buffer.alloc(1_600_000)])) }))).statusCode).toBe(400);
  });
  it('refuses when the workshop has expired or the gallery is full, and a repeat of the same photo is fine', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, expiresAt: new Date(Date.now() - 1000) });
    expect((await post(photo())).statusCode).toBe(410);
    db.workshop.findUnique.mockResolvedValue(live);
    db.workshopPhoto.count.mockResolvedValue(300);
    expect((await post(photo())).statusCode).toBe(400);
    db.workshopPhoto.count.mockResolvedValue(0);
    db.workshopPhoto.create.mockRejectedValue(Object.assign(new Error('dup'), { code: 'P2002' }));
    expect((await post(photo())).statusCode).toBe(200);
  });
  it('lists only approved photos, with no contact details', async () => {
    db.workshop.findFirst.mockResolvedValue({ id: 'w1', active: true, expiresAt: null });
    db.workshopPhoto.findMany.mockResolvedValue([{ id: PID, caption: 'A bag', displayName: 'Sam', createdAt: new Date('2026-10-03T10:00:00') }]);
    const res = await get('code=K7Q4MX&gallery=1');
    expect(res.statusCode).toBe(200);
    expect(res.body.photos).toEqual([{ id: PID, caption: 'A bag', displayName: 'Sam', year: 2026 }]);
    expect(db.workshopPhoto.findMany.mock.calls[0][0].where).toEqual({ workshopId: 'w1', approved: true });
    expect(db.workshopPhoto.findMany.mock.calls[0][0].select.contact).toBeUndefined();
  });
  it('serves an approved photo, and 404s a pending one or a bad id', async () => {
    db.workshopPhoto.findFirst.mockResolvedValueOnce({ image: webp(), contentType: 'image/webp' });
    const ok = await get(`photo=${PID}`);
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/webp');
    expect(db.workshopPhoto.findFirst.mock.calls[0][0].where).toEqual({ id: PID, approved: true });
    db.workshopPhoto.findFirst.mockResolvedValueOnce(null);
    expect((await get(`photo=${PID}`)).statusCode).toBe(404);
    expect((await get('photo=not-an-id')).statusCode).toBe(404);
  });
  it('serves an uploaded block image', async () => {
    db.workshopTypeImage.findUnique.mockResolvedValue({ image: webp(), contentType: 'image/webp' });
    const res = await get(`typeImg=${PID}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toContain('max-age');
    db.workshopTypeImage.findUnique.mockResolvedValue(null);
    expect((await get(`typeImg=${PID}`)).statusCode).toBe(404);
  });
});

describe('a workshop type\'s own participant questions', () => {
  const form = { questions: [{ key: 'enjoy', label: 'How much did you enjoy it?', kind: 'scale', choices: [], required: true }, { key: 'made', label: 'What did you make?', kind: 'text', choices: [], required: false }] };
  beforeEach(() => { vi.clearAllMocks(); });
  it('saves the answers as JSON and checks them against the form', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, type: { config: { phases: [{ title: 'A', minutes: 5 }], participantForm: form } } });
    const ok = await post({ kind: 'student', code: 'k7q4mx', submissionId: 'stud123456', answers: { enjoy: 5, made: ' a bag ' } });
    expect(ok.statusCode).toBe(200);
    expect(db.workshopFeedback.create.mock.calls[0][0].data).toEqual({ workshopId: 'w1', submissionId: 'stud123456', answers: { enjoy: 5, made: 'a bag' } });
    const missing = await post({ kind: 'student', code: 'k7q4mx', submissionId: 'stud123457', answers: { made: 'x' } });
    expect(missing.statusCode).toBe(400);
    expect(missing.body.error).toMatch(/question 1/);
  });
  it('refuses answers when the type has no participant form', async () => {
    db.workshop.findUnique.mockResolvedValue({ ...live, type: { config: { phases: [{ title: 'A', minutes: 5 }] } } });
    expect((await post({ kind: 'student', code: 'k7q4mx', submissionId: 'stud123458', answers: { a: 1 } })).statusCode).toBe(400);
  });
});

describe('feedback switched off for a workshop type', () => {
  beforeEach(() => { vi.clearAllMocks(); });
  const cfg = (extra: any) => ({ ...live, type: { config: { phases: [{ title: 'A', minutes: 5 }], ...extra } } });
  it('refuses participant feedback (and nothing is saved) when participantFeedback is false', async () => {
    db.workshop.findUnique.mockResolvedValue(cfg({ participantFeedback: false }));
    const res = await post({ kind: 'student', code: 'k7q4mx', submissionId: 'stud123459', answers: { a: 1 } });
    expect(res.statusCode).toBe(409);
    expect(db.workshopFeedback.create).not.toHaveBeenCalled();
  });
  it('refuses teacher feedback when teacherFeedback is false, but still takes photos', async () => {
    db.workshop.findUnique.mockResolvedValue(cfg({ teacherFeedback: false }));
    const res = await post({ kind: 'teacher', code: 'k7q4mx', submissionId: 'teach12345', answers: { a: 1 } });
    expect(res.statusCode).toBe(409);
    db.workshopPhoto.count.mockResolvedValue(0);
    const photo = await post({ kind: 'photo', code: 'k7q4mx', submissionId: 'photo12399', image: dataUrl(webp()), consent: true });
    expect(photo.statusCode).toBe(200);
  });
});

describe('admin: approving photos and uploading block images', () => {
  const cookie = () => buildAdminSessionCookie().split(';')[0];
  const admin = async (method: string, url: string, body?: any) => { const res = mockRes(); await adminWorkshops({ method, url, headers: { cookie: cookie() }, body } as any, res); return res; };
  beforeEach(() => { vi.clearAllMocks(); process.env.SESSION_SECRET = 'test-secret-gallery'; });

  it('lists a booking\'s photos with their contact details, and previews a pending one', async () => {
    db.workshopPhoto.findMany.mockResolvedValue([{ id: PID, caption: 'x', displayName: 'Sam', contact: 'sam@example.com', approved: false, createdAt: new Date() }]);
    const list = await admin('GET', '/api/admin/workshops?photos=w1');
    expect(list.body.photos[0].contact).toBe('sam@example.com');
    db.workshopPhoto.findUnique.mockResolvedValue({ image: webp(), contentType: 'image/webp' });
    expect((await admin('GET', `/api/admin/workshops?photo=${PID}`)).statusCode).toBe(200);
  });
  it('approves, hides and deletes a photo; needs the admin cookie', async () => {
    db.workshopPhoto.updateMany.mockResolvedValue({ count: 1 });
    expect((await admin('PATCH', '/api/admin/workshops', { photoId: PID, approved: true })).statusCode).toBe(200);
    expect(db.workshopPhoto.updateMany).toHaveBeenCalledWith({ where: { id: PID, shareOk: true }, data: { approved: true } });
    db.workshopPhoto.updateMany.mockResolvedValueOnce({ count: 0 });
    expect((await admin('PATCH', '/api/admin/workshops', { photoId: PID, approved: true })).statusCode).toBe(409);
    db.workshopPhoto.updateMany.mockResolvedValue({ count: 1 });
    await admin('PATCH', '/api/admin/workshops', { photoId: PID, approved: false });
    expect(db.workshopPhoto.updateMany).toHaveBeenLastCalledWith({ where: { id: PID }, data: { approved: false } });
    db.workshopPhoto.deleteMany.mockResolvedValue({ count: 1 });
    expect((await admin('DELETE', `/api/admin/workshops?photoId=${PID}`)).statusCode).toBe(200);
    const anon = mockRes();
    await adminWorkshops({ method: 'PATCH', url: '/api/admin/workshops', headers: {}, body: { photoId: PID, approved: true } } as any, anon);
    expect(anon.statusCode).toBe(401);
  });
  it('stores an uploaded block image and returns its id; unused images go when the type is saved', async () => {
    db.workshopType.findUnique.mockResolvedValue({ id: TID });
    db.workshopTypeImage.count.mockResolvedValue(0);
    db.workshopTypeImage.create.mockResolvedValue({ id: PID });
    const res = mockRes();
    await typesHandler({ method: 'POST', url: '/api/admin/workshop-types', headers: { cookie: cookie() }, body: { kind: 'block-image', typeId: TID, image: dataUrl(webp()) } } as any, res);
    expect(res.body).toEqual({ imageId: PID });
    const bad = mockRes();
    await typesHandler({ method: 'POST', url: '/api/admin/workshop-types', headers: { cookie: cookie() }, body: { kind: 'block-image', typeId: TID, image: dataUrl(Buffer.from('nope')) } } as any, bad);
    expect(bad.statusCode).toBe(400);

    db.workshopType.update.mockResolvedValue({ id: TID, name: 'T', config: {}, updatedAt: new Date() });
    const save = mockRes();
    await typesHandler({ method: 'POST', url: '/api/admin/workshop-types', headers: { cookie: cookie() }, body: { id: TID, name: 'T', config: { phases: [{ title: 'A', minutes: 5 }], blocks: [{ id: 'i1', type: 'image', imageId: PID, alt: 'A screenshot' }] } } } as any, save);
    expect(save.statusCode).toBe(200);
    db.workshopType.findUnique.mockResolvedValue({ id: TID });
    expect(db.workshopTypeImage.deleteMany).toHaveBeenCalledWith({ where: { typeId: TID, id: { notIn: [PID] } } });
  });
});

describe('config: text styles, image, gallery, participant form', () => {
  const base = { phases: [{ title: 'A', minutes: 5 }] };
  it('accepts text styles, an uploaded image with button and three text levels, and a gallery block', () => {
    const blocks = [
      { id: 't1', type: 'text', style: 'promo', body: 'Bundle deal' },
      { id: 't2', type: 'text', style: 'caption', body: 'Save 20%' },
      { id: 't3', type: 'text', style: 'small', body: 'Terms apply' },
      { id: 'i1', type: 'image', imageId: PID, alt: 'Playground', headline: 'Try it', caption: 'Make your own', note: 'Free to use', buttonLabel: 'Open the playground', buttonUrl: 'https://example.com/play' },
      { id: 'g1', type: 'gallery', title: 'Share a photo', askContact: true, note: 'Photos of your creation only.' },
    ];
    expect(TypeConfigSchema.safeParse({ ...base, blocks }).success).toBe(true);
  });
  it('refuses a bad text style, an image with no source, a button with no link, and a bad button link', () => {
    expect(BlockSchema.safeParse({ id: 't', type: 'text', style: 'huge', body: 'x' }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, blocks: [{ id: 'i', type: 'image', alt: 'x' }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, blocks: [{ id: 'i', type: 'image', url: 'https://example.com/a.png', alt: 'x', buttonLabel: 'Go' }] }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'i', type: 'image', url: 'https://example.com/a.png', alt: 'x', buttonLabel: 'Go', buttonUrl: 'javascript:1' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'i', type: 'image', imageId: 'not-a-uuid', alt: 'x' }).success).toBe(false);
  });
  it('accepts a participant form', () => {
    const r = TypeConfigSchema.safeParse({ ...base, participantForm: { title: 'How was it?', questions: [{ key: 'q1', label: 'Enjoyed it?', kind: 'scale', choices: [], required: true }] } });
    expect(r.success).toBe(true);
  });
});

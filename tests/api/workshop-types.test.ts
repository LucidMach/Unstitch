import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({
  workshop: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  workshopType: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  workshopTypeImage: { deleteMany: vi.fn() },
}));
vi.mock('../../src/lib/prisma.js', () => ({ default: db }));

import typesHandler from '../../src/server/admin/workshop-types.js';
import adminWorkshops from '../../src/server/admin/workshops.js';
import publicHandler from '../../src/server/workshop.js';
import { buildAdminSessionCookie } from '../../src/lib/adminAuth.js';
import { TypeConfigSchema, readTypeConfig, DEFAULT_TYPE_CONFIG } from '../../src/lib/workshopTypeConfig.js';

function createMockRes() {
  const res: any = {
    statusCode: 200, headers: {}, body: null,
    setHeader(k: string, v: string) { res.headers[k.toLowerCase()] = v; return res; },
    status(c: number) { res.statusCode = c; return res; },
    json(d: any) { res.body = d; return res; },
    end(d?: any) { if (d) { try { res.body = JSON.parse(d); } catch { res.body = d; } } return res; },
  };
  return res;
}

const TID = '11111111-1111-4111-8111-111111111111';
const CONFIG = {
  title: 'Tiny Machines',
  phases: [{ title: 'Warm up', minutes: 5 }, { title: 'Build', minutes: 25, short: 'Build' }, { title: 'Show', minutes: 10 }],
  clockFromSlide: 3,
  anchors: { '1': 1, '4': 2, '9': 3 },
};

describe('workshop type config', () => {
  it('accepts a valid config and fills in the defaults', () => {
    const r = TypeConfigSchema.parse({ phases: [{ title: ' Make ', minutes: '15' }] });
    expect(r.phases).toEqual([{ title: 'Make', minutes: 15 }]);
    expect(r.clockFromSlide).toBe(1);
    expect(r.anchors).toEqual({});
    expect(r.blocks).toEqual([]);
    expect(r.cardDecks).toEqual([]);
  });
  it('rejects no phases, a zero-minute phase, a nameless phase, too many phases, and an anchor past the last phase', () => {
    expect(TypeConfigSchema.safeParse({ phases: [] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ phases: [{ title: 'A', minutes: 0 }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ phases: [{ title: ' ', minutes: 5 }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ phases: Array.from({ length: 13 }, () => ({ title: 'A', minutes: 1 })) }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ phases: [{ title: 'A', minutes: 5 }], anchors: { '3': 2 } }).success).toBe(false);
  });
  it('falls back to the defaults when a stored config is unreadable', () => {
    expect(readTypeConfig({ phases: 'nope' })).toEqual(DEFAULT_TYPE_CONFIG);
    expect(readTypeConfig(null)).toEqual(DEFAULT_TYPE_CONFIG);
    expect(readTypeConfig(CONFIG).phases).toHaveLength(3);
  });
});

describe('admin/workshop-types handler', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.SESSION_SECRET = 'test-secret-for-workshop-types';
  });
  const cookie = () => buildAdminSessionCookie().split(';')[0];
  const call = async (method: string, body?: any, url = '/api/admin/workshop-types') => {
    const res = createMockRes();
    await typesHandler({ method, url, headers: { cookie: cookie() }, body } as any, res);
    return res;
  };

  it('requires admin auth', async () => {
    for (const method of ['GET', 'POST', 'DELETE']) {
      const res = createMockRes();
      await typesHandler({ method, url: '/api/admin/workshop-types', headers: {} } as any, res);
      expect(res.statusCode).toBe(401);
    }
  });

  it('lists the types with their booking and slide counts', async () => {
    db.workshopType.findMany.mockResolvedValue([{ id: TID, name: 'Tiny Machines', config: CONFIG, updatedAt: new Date(), _count: { workshops: 2 }, slides: Array.from({ length: 12 }, (_, i) => ({ n: i + 1, notes: null, updatedAt: new Date() })) }]);
    const res = await call('GET');
    expect(res.statusCode).toBe(200);
    expect(res.body.types[0]).toMatchObject({ id: TID, name: 'Tiny Machines', bookings: 2, slides: 12 });
    expect(res.body.types[0].config.phases).toHaveLength(3);
  });

  it('creates a type', async () => {
    db.workshopType.create.mockImplementation(async ({ data }: any) => ({ id: TID, ...data, updatedAt: new Date() }));
    const res = await call('POST', { name: ' Tiny Machines ', config: CONFIG });
    expect(res.statusCode).toBe(200);
    expect(db.workshopType.create.mock.calls[0][0].data.name).toBe('Tiny Machines');
    expect(db.workshopType.create.mock.calls[0][0].data.config.phases[1]).toEqual({ title: 'Build', minutes: 25, short: 'Build' });
    expect(res.body.type.id).toBe(TID);
  });

  it('updates a type, and 404s for one that does not exist', async () => {
    db.workshopType.findUnique.mockResolvedValue({ id: TID });
    db.workshopType.update.mockImplementation(async ({ data }: any) => ({ id: TID, ...data, updatedAt: new Date() }));
    expect((await call('POST', { id: TID, name: 'Renamed', config: CONFIG })).statusCode).toBe(200);
    db.workshopType.findUnique.mockResolvedValue(null);
    expect((await call('POST', { id: TID, name: 'Renamed', config: CONFIG })).statusCode).toBe(404);
  });

  it('refuses a bad config with a readable message', async () => {
    const res = await call('POST', { name: 'X', config: { phases: [{ title: 'A', minutes: 0 }] } });
    expect(res.statusCode).toBe(400);
    expect(db.workshopType.create).not.toHaveBeenCalled();
    expect((await call('POST', { name: '', config: CONFIG })).statusCode).toBe(400);
  });

  it('will not delete a type that bookings still use', async () => {
    db.workshopType.findUnique.mockResolvedValue({ id: TID, _count: { workshops: 2 } });
    const res = await call('DELETE', undefined, `/api/admin/workshop-types?id=${TID}`);
    expect(res.statusCode).toBe(409);
    expect(res.body.error).toMatch(/2 bookings/);
    expect(db.workshopType.delete).not.toHaveBeenCalled();
    db.workshopType.findUnique.mockResolvedValue({ id: TID, _count: { workshops: 0 } });
    db.workshopType.delete.mockResolvedValue({});
    expect((await call('DELETE', undefined, `/api/admin/workshop-types?id=${TID}`)).statusCode).toBe(200);
  });
});

describe('a booking and its workshop type', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.SESSION_SECRET = 'test-secret-for-workshop-types';
  });
  const cookie = () => buildAdminSessionCookie().split(';')[0];
  const save = async (body: any) => {
    const res = createMockRes();
    await adminWorkshops({ method: 'POST', url: '/api/admin/workshops', headers: { cookie: cookie() }, body: { schoolName: 'S', teams: 9, active: true, ...body } } as any, res);
    return res;
  };

  it('saves the chosen type on a booking, and null for the built-in school workshop', async () => {
    db.workshop.findUnique.mockResolvedValue(null);
    db.workshop.findFirst.mockResolvedValue(null);
    db.workshopType.findUnique.mockResolvedValue({ id: TID });
    db.workshop.create.mockImplementation(async ({ data }: any) => ({ id: 'w1', ...data }));
    await save({ typeId: TID });
    expect(db.workshop.create.mock.calls[0][0].data.typeId).toBe(TID);
    await save({ typeId: '' });
    expect(db.workshop.create.mock.calls[1][0].data.typeId).toBeNull();
  });

  it('saves the optional gallery wording on a booking (blank becomes null) and serves it with the booking', async () => {
    db.workshop.findUnique.mockResolvedValue(null);
    db.workshop.findFirst.mockResolvedValue(null);
    db.workshop.create.mockImplementation(async ({ data }: any) => ({ id: 'w1', ...data }));
    await save({ galleryTitle: ' Gallery Collection ', gallerySeries: 'UNSTITCHxCREATE26', galleryIntro: 'Made at CREATE 2026.' });
    expect(db.workshop.create.mock.calls[0][0].data).toMatchObject({ galleryTitle: 'Gallery Collection', gallerySeries: 'UNSTITCHxCREATE26', galleryIntro: 'Made at CREATE 2026.' });
    await save({ galleryTitle: '', gallerySeries: null });
    expect(db.workshop.create.mock.calls[1][0].data).toMatchObject({ galleryTitle: null, gallerySeries: null, galleryIntro: null });
    const row = { code: 'K7Q4MX', schoolName: 'Test School', workshopDate: null, teams: 9, active: true, expiresAt: new Date(Date.now() + 86_400_000), type: null };
    db.workshop.findUnique.mockResolvedValue({ ...row, galleryTitle: 'Our wall', gallerySeries: null, galleryIntro: undefined });
    const res = createMockRes();
    await publicHandler({ method: 'GET', url: '/api/workshop?code=K7Q4MX', headers: { 'x-forwarded-for': '10.9.0.3' } } as any, res);
    expect(res.body.workshop).toMatchObject({ galleryTitle: 'Our wall', gallerySeries: null, galleryIntro: null });
  });

  it('refuses a type that does not exist', async () => {
    db.workshop.findUnique.mockResolvedValue(null);
    db.workshop.findFirst.mockResolvedValue(null);
    db.workshopType.findUnique.mockResolvedValue(null);
    const res = await save({ typeId: TID });
    expect(res.statusCode).toBe(400);
    expect(db.workshop.create).not.toHaveBeenCalled();
  });

  it('GET /api/workshop returns the type (phases, clock, slide anchors) with the booking, and nothing for a built-in booking', async () => {
    const row = { code: 'K7Q4MX', schoolName: 'Test School', workshopDate: new Date('2026-11-30'), teams: 9, active: true, expiresAt: new Date(Date.now() + 86_400_000) };
    db.workshop.findUnique.mockResolvedValue({ ...row, type: { id: TID, name: 'Tiny Machines', config: CONFIG } });
    let res = createMockRes();
    await publicHandler({ method: 'GET', url: '/api/workshop?code=K7Q4MX', headers: { 'x-forwarded-for': '10.9.0.1' } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.body.type).toMatchObject({ id: TID, name: 'Tiny Machines' });
    expect(res.body.type.config.phases.map((p: any) => p.minutes)).toEqual([5, 25, 10]);
    expect(res.body.type.config.clockFromSlide).toBe(3);
    db.workshop.findUnique.mockResolvedValue({ ...row, type: null });
    res = createMockRes();
    await publicHandler({ method: 'GET', url: '/api/workshop?code=K7Q4MX', headers: { 'x-forwarded-for': '10.9.0.2' } } as any, res);
    expect(res.body.type).toBeUndefined();
  });
});

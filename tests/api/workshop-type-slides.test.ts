import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => {
  const d: any = {
    workshop: { findFirst: vi.fn(), findUnique: vi.fn() },
    workshopType: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    workshopTypeSlide: { findUnique: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), delete: vi.fn() },
    workshopSlideNote: { upsert: vi.fn(), deleteMany: vi.fn(), findMany: vi.fn() },
  };
  d.$transaction = vi.fn(async (fn: any) => fn(d));
  return d;
});
vi.mock('../../src/lib/prisma.js', () => ({ default: db }));

import typesHandler from '../../src/server/admin/workshop-types.js';
import publicHandler from '../../src/server/workshop.js';
import { buildAdminSessionCookie } from '../../src/lib/adminAuth.js';
import { configAfterSlideDelete, configAfterSlideSwap, readTypeConfig } from '../../src/lib/workshopTypeConfig.js';

function mockRes() {
  const res: any = {
    statusCode: 200, headers: {}, body: null, raw: null,
    setHeader(k: string, v: string) { res.headers[k.toLowerCase()] = v; return res; },
    end(d?: any) {
      res.raw = d;
      if (typeof d === 'string') { try { res.body = JSON.parse(d); } catch { res.body = d; } }
      return res;
    },
  };
  return res;
}

const TID = '11111111-1111-4111-8111-111111111111';
const CONFIG = { phases: [{ title: 'A', minutes: 5 }, { title: 'B', minutes: 10 }, { title: 'C', minutes: 5 }], clockFromSlide: 4, anchors: { '1': 1, '3': 2, '5': 3 } };
// A tiny real WebP header (RIFF....WEBP) is enough for the upload check.
const webp = (extra = 20) => Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(extra, 1)]);
const dataUrl = (b: Buffer, type = 'webp') => `data:image/${type};base64,${b.toString('base64')}`;

describe('slide helpers', () => {
  it('deleting a slide drops its anchor, moves later ones up, and keeps the clock start pointing at the same slide', () => {
    const cfg = readTypeConfig(CONFIG);
    const r = configAfterSlideDelete(cfg, 3);
    expect(r.anchors).toEqual({ '1': 1, '4': 3 });
    expect(r.clockFromSlide).toBe(3);
    expect(configAfterSlideDelete(cfg, 6).anchors).toEqual(cfg.anchors);
  });
  it('swapping two slides moves their anchors with them', () => {
    const r = configAfterSlideSwap(readTypeConfig(CONFIG), 3, 4);
    expect(r.anchors).toEqual({ '1': 1, '4': 2, '5': 3 });
    expect(configAfterSlideSwap(readTypeConfig(CONFIG), 1, 2).anchors).toEqual({ '2': 1, '3': 2, '5': 3 });
  });
});

describe('admin slide operations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.$transaction.mockImplementation(async (fn: any) => fn(db));
    process.env.SESSION_SECRET = 'test-secret-for-slides';
    db.workshopType.findUnique.mockResolvedValue({ id: TID, config: CONFIG });
    db.workshopTypeSlide.count.mockResolvedValue(5);
    db.workshopTypeSlide.findMany.mockResolvedValue([{ n: 1, notes: null, updatedAt: new Date(1000) }]);
  });
  const cookie = () => buildAdminSessionCookie().split(';')[0];
  const post = async (body: any) => {
    const res = mockRes();
    await typesHandler({ method: 'POST', url: '/api/admin/workshop-types', headers: { cookie: cookie() }, body } as any, res);
    return res;
  };

  it('adds a slide at the end and answers with the new slide list', async () => {
    const res = await post({ kind: 'slide', typeId: TID, image: dataUrl(webp()) });
    expect(res.statusCode).toBe(200);
    const arg = db.workshopTypeSlide.create.mock.calls[0][0].data;
    expect(arg).toMatchObject({ typeId: TID, n: 6, contentType: 'image/webp' });
    expect(Buffer.isBuffer(arg.image)).toBe(true);
    expect(res.body.slideInfo).toEqual([{ n: 1, notes: '', v: 1000 }]);
  });

  it('replaces slide n when n is sent', async () => {
    const res = await post({ kind: 'slide', typeId: TID, n: 2, image: dataUrl(webp()) });
    expect(res.statusCode).toBe(200);
    expect(db.workshopTypeSlide.update.mock.calls[0][0].where).toEqual({ typeId_n: { typeId: TID, n: 2 } });
    expect(db.workshopTypeSlide.create).not.toHaveBeenCalled();
  });

  it('refuses files that are not images, are mislabelled, or are too large', async () => {
    expect((await post({ kind: 'slide', typeId: TID, image: 'data:text/html;base64,PGI+' })).statusCode).toBe(400);
    expect((await post({ kind: 'slide', typeId: TID, image: dataUrl(Buffer.from('<script>alert(1)</script>'), 'png') })).statusCode).toBe(400);
    expect((await post({ kind: 'slide', typeId: TID, image: dataUrl(webp(2_000_000)) })).statusCode).toBe(413);
    expect(db.workshopTypeSlide.create).not.toHaveBeenCalled();
  });

  it('refuses a 201st slide and a slide for a type that does not exist', async () => {
    db.workshopTypeSlide.count.mockResolvedValue(200);
    expect((await post({ kind: 'slide', typeId: TID, image: dataUrl(webp()) })).statusCode).toBe(400);
    db.workshopType.findUnique.mockResolvedValue(null);
    expect((await post({ kind: 'slide', typeId: TID, image: dataUrl(webp()) })).statusCode).toBe(404);
  });

  it('saves speaker notes, trimmed, and blank notes clear them', async () => {
    await post({ kind: 'slide-notes', typeId: TID, n: 2, notes: '  Say hello  ' });
    expect(db.workshopTypeSlide.update.mock.calls[0][0].data).toEqual({ notes: 'Say hello' });
    await post({ kind: 'slide-notes', typeId: TID, n: 2, notes: '   ' });
    expect(db.workshopTypeSlide.update.mock.calls[1][0].data).toEqual({ notes: null });
    expect((await post({ kind: 'slide-notes', typeId: TID, n: 9, notes: 'x' })).statusCode).toBe(404);
  });

  it('deleting a slide renumbers the later ones and rewrites the anchors', async () => {
    const res = await post({ kind: 'slide-delete', typeId: TID, n: 3 });
    expect(res.statusCode).toBe(200);
    expect(db.workshopTypeSlide.delete.mock.calls[0][0].where).toEqual({ typeId_n: { typeId: TID, n: 3 } });
    expect(db.workshopTypeSlide.update.mock.calls.map((c: any) => [c[0].where.typeId_n.n, c[0].data.n])).toEqual([[4, 3], [5, 4]]);
    expect(db.workshopType.update.mock.calls[0][0].data.config.anchors).toEqual({ '1': 1, '4': 3 });
    expect(res.body.config.anchors).toEqual({ '1': 1, '4': 3 });
  });

  it('moving a slide swaps through a spare number, and refuses to move past the ends', async () => {
    const res = await post({ kind: 'slide-move', typeId: TID, n: 3, dir: 'down' });
    expect(res.statusCode).toBe(200);
    expect(db.workshopTypeSlide.update.mock.calls.map((c: any) => [c[0].where.typeId_n.n, c[0].data.n])).toEqual([[3, 0], [4, 3], [0, 4]]);
    expect(db.workshopType.update.mock.calls[0][0].data.config.anchors).toEqual({ '1': 1, '4': 2, '5': 3 });
    expect((await post({ kind: 'slide-move', typeId: TID, n: 1, dir: 'up' })).statusCode).toBe(400);
    expect((await post({ kind: 'slide-move', typeId: TID, n: 5, dir: 'down' })).statusCode).toBe(400);
  });

  it('serves a slide image to the admin screen', async () => {
    db.workshopTypeSlide.findUnique.mockResolvedValue({ image: webp(), contentType: 'image/webp' });
    const res = mockRes();
    await typesHandler({ method: 'GET', url: `/api/admin/workshop-types?typeId=${TID}&slide=2`, headers: { cookie: cookie() } } as any, res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(Buffer.isBuffer(res.raw)).toBe(true);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('public slides and notes', () => {
  let ip = 0;
  const get = async (qs: string) => {
    const res = mockRes();
    await publicHandler({ method: 'GET', url: `/api/workshop?${qs}`, headers: { 'x-forwarded-for': `10.7.0.${++ip}` } } as any, res);
    return res;
  };
  beforeEach(() => vi.clearAllMocks());

  it('gives the facilitator link a slide image, cached for a day', async () => {
    db.workshop.findFirst.mockResolvedValue({ active: true, typeId: TID });
    db.workshopTypeSlide.findUnique.mockResolvedValue({ image: webp(), contentType: 'image/webp' });
    const res = await get('key=FACKEY123&slide=2&v=77');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toMatch(/max-age=86400/);
    expect(db.workshopTypeSlide.findUnique.mock.calls[0][0].where).toEqual({ typeId_n: { typeId: TID, n: 2 } });
  });

  it('never gives a slide to a student code, a switched-off workshop, or a booking without a type', async () => {
    expect((await get('code=K7Q4MX&slide=2')).statusCode).not.toBe(200);
    expect(db.workshopTypeSlide.findUnique).not.toHaveBeenCalled();
    db.workshop.findFirst.mockResolvedValue({ active: false, typeId: TID });
    expect((await get('key=FACKEY123&slide=2')).statusCode).toBe(410);
    db.workshop.findFirst.mockResolvedValue({ active: true, typeId: null });
    expect((await get('key=FACKEY123&slide=2')).statusCode).toBe(404);
  });

  it('returns the type deck notes in the same shape as the built-in deck', async () => {
    db.workshop.findFirst.mockResolvedValue({ active: true, typeId: TID });
    db.workshopTypeSlide.findMany.mockResolvedValue([{ n: 1, notes: 'Welcome' }, { n: 2, notes: null }]);
    const res = await get('key=FACKEY123&typeNotes=1');
    expect(res.body.slides).toEqual([
      { n: 1, section: '', title: 'Slide 1', notes: 'Welcome' },
      { n: 2, section: '', title: 'Slide 2', notes: '' },
    ]);
  });

  it('reports the deck length and a version with the booking lookup', async () => {
    db.workshop.findFirst.mockResolvedValue({
      code: 'K7Q4MX', schoolName: 'S', workshopDate: null, teams: 9, active: true, expiresAt: null,
      type: { id: TID, name: 'T', config: CONFIG, slides: [{ n: 1, updatedAt: new Date(1000) }, { n: 2, updatedAt: new Date(5000) }] },
    });
    const res = await get('key=FACKEY123');
    expect(res.body.type).toMatchObject({ slides: 2, v: 5000 });
  });
});

describe('saving notes from the hub', () => {
  let ip = 100;
  const post = async (body: any) => {
    const res = mockRes();
    await publicHandler({ method: 'POST', url: '/api/workshop', headers: { 'x-forwarded-for': `10.8.0.${++ip}` }, body } as any, res);
    return res;
  };
  beforeEach(() => vi.clearAllMocks());

  it('a booking with a type saves notes on the type slide, not on the global notes', async () => {
    db.workshop.findFirst.mockResolvedValue({ id: 'w1', active: true, typeId: TID });
    db.workshopTypeSlide.updateMany.mockResolvedValue({ count: 1 });
    const res = await post({ kind: 'notes', key: 'FACKEY123', slide: 4, notes: ' Hello ' });
    expect(res.statusCode).toBe(200);
    expect(db.workshopTypeSlide.updateMany.mock.calls[0][0]).toEqual({ where: { typeId: TID, n: 4 }, data: { notes: 'Hello' } });
    expect(db.workshopSlideNote.upsert).not.toHaveBeenCalled();
  });

  it('a built-in booking still saves to the global notes', async () => {
    db.workshop.findFirst.mockResolvedValue({ id: 'w1', active: true, typeId: null });
    const res = await post({ kind: 'notes', key: 'FACKEY123', slide: 4, notes: 'Hi' });
    expect(res.statusCode).toBe(200);
    expect(db.workshopSlideNote.upsert).toHaveBeenCalled();
    expect(db.workshopTypeSlide.updateMany).not.toHaveBeenCalled();
  });
});

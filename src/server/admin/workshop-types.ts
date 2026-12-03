// src/server/admin/workshop-types.ts -- authenticated CRUD for workshop types
// (Admin > Workshops > Workshop types), wired in at /api/admin/workshop-types via
// api/admin/[...action].ts.
//
// GET    /api/admin/workshop-types          -> every type { id, name, config, bookings, slides, updatedAt }
// POST   /api/admin/workshop-types          -> create (no id) or update (id): { id?, name, config }
// DELETE /api/admin/workshop-types?id=<uuid> -> removes a type that no booking uses (its slides go with it)
// GET    /api/admin/workshop-types?typeId=<uuid>&slide=N -> the slide's image (what the admin thumbnails show)
//
// The slide deck is edited with POST and a `kind`:
//   kind "slide"        { typeId, image: "data:image/webp;base64,...", n? }  add a slide at the end (or replace slide n)
//   kind "slide-notes"  { typeId, n, notes }                                  speaker notes for one slide
//   kind "slide-delete" { typeId, n }                                         later slides move up; anchors follow
//   kind "slide-move"   { typeId, n, dir: "up" | "down" }                     swap with its neighbour; anchors follow
// Every slide answer is { ok, slideInfo: [{ n, notes, v }], config } so the screen can redraw from it.
//
// `config` is checked by TypeConfigSchema (src/lib/workshopTypeConfig.ts).

import { z } from 'zod';
import { sendJson, parseRequestBody, formatZodError } from '../../lib/apiHelper.js';
import { requireAdmin } from '../../lib/adminAuth.js';
import prisma from '../../lib/prisma.js';
import { readImageDataUrl, MAX_BLOCK_IMAGE_BYTES } from '../../lib/imageData.js';
import {
  TypeConfigSchema,
  readTypeConfig,
  configAfterSlideDelete,
  configAfterSlideSwap,
  MAX_SLIDES,
  MAX_SLIDE_BYTES,
} from '../../lib/workshopTypeConfig.js';

const TypeSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Give the workshop type a name').max(120),
  config: TypeConfigSchema,
});

const SlideSchema = z.object({
  kind: z.literal('slide'),
  typeId: z.string().uuid(),
  image: z.string().regex(/^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/, 'Upload a PNG, JPG or WebP image'),
  n: z.coerce.number().int().min(1).max(MAX_SLIDES).optional(),
});
const SlideNotesSchema = z.object({
  kind: z.literal('slide-notes'),
  typeId: z.string().uuid(),
  n: z.coerce.number().int().min(1).max(MAX_SLIDES),
  notes: z.string().max(4000).nullable(),
});
const SlideDeleteSchema = z.object({ kind: z.literal('slide-delete'), typeId: z.string().uuid(), n: z.coerce.number().int().min(1).max(MAX_SLIDES) });
const SlideMoveSchema = z.object({
  kind: z.literal('slide-move'),
  typeId: z.string().uuid(),
  n: z.coerce.number().int().min(1).max(MAX_SLIDES),
  dir: z.enum(['up', 'down']),
});

/** True when the bytes start like the image type the data URL claims (PNG, JPEG or WebP). */
function looksLikeImage(buf: Buffer, type: string): boolean {
  if (type === 'png') return buf.length > 8 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG';
  if (type === 'jpeg') return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;
  return buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
}

/** The slides' numbers, notes and a version (for cache busting); never the image bytes. */
async function slideInfo(typeId: string) {
  const rows = await prisma.workshopTypeSlide.findMany({ where: { typeId }, orderBy: { n: 'asc' }, select: { n: true, notes: true, updatedAt: true } });
  return rows.map((r: any) => ({ n: r.n, notes: r.notes ?? '', v: new Date(r.updatedAt).getTime() }));
}

async function handleSlideOps(body: any, res: any): Promise<any> {
  const kind = body.kind;
  const schema = kind === 'slide' ? SlideSchema : kind === 'slide-notes' ? SlideNotesSchema : kind === 'slide-delete' ? SlideDeleteSchema : SlideMoveSchema;
  const parsed = (schema as z.ZodTypeAny).safeParse(body);
  if (!parsed.success) {
    const formatted = formatZodError(parsed.error);
    return sendJson(res, 400, { error: formatted.message, fieldErrors: formatted.fieldErrors });
  }
  const data = parsed.data as any;
  try {
    const type = await prisma.workshopType.findUnique({ where: { id: data.typeId }, select: { id: true, config: true } });
    if (!type) return sendJson(res, 404, { error: 'Workshop type not found.' });
    const count = await prisma.workshopTypeSlide.count({ where: { typeId: data.typeId } });
    let config = readTypeConfig(type.config);
    let configChanged = false;

    if (kind === 'slide') {
      const m = /^data:image\/(webp|png|jpeg);base64,(.*)$/.exec(data.image)!;
      const bytes = Buffer.from(m[2], 'base64');
      if (bytes.length > MAX_SLIDE_BYTES) return sendJson(res, 413, { error: 'That slide image is too large. Use an image under about 1.8 MB.' });
      if (!looksLikeImage(bytes, m[1])) return sendJson(res, 400, { error: `That file is not a valid ${m[1].toUpperCase()} image.` });
      const contentType = `image/${m[1]}`;
      if (data.n) {
        if (data.n > count) return sendJson(res, 404, { error: 'Slide not found.' });
        await prisma.workshopTypeSlide.update({ where: { typeId_n: { typeId: data.typeId, n: data.n } }, data: { image: bytes, contentType } });
      } else {
        if (count >= MAX_SLIDES) return sendJson(res, 400, { error: `A deck can hold up to ${MAX_SLIDES} slides.` });
        await prisma.workshopTypeSlide.create({ data: { typeId: data.typeId, n: count + 1, image: bytes, contentType } });
      }
    } else if (kind === 'slide-notes') {
      if (data.n > count) return sendJson(res, 404, { error: 'Slide not found.' });
      const notes = (data.notes ?? '').trim();
      await prisma.workshopTypeSlide.update({ where: { typeId_n: { typeId: data.typeId, n: data.n } }, data: { notes: notes || null } });
    } else if (kind === 'slide-delete') {
      if (data.n > count) return sendJson(res, 404, { error: 'Slide not found.' });
      // Later slides move up one at a time, lowest first, so the (type, n) pair stays unique at every step.
      await prisma.$transaction(async (tx: any) => {
        await tx.workshopTypeSlide.delete({ where: { typeId_n: { typeId: data.typeId, n: data.n } } });
        for (let i = data.n + 1; i <= count; i++) {
          await tx.workshopTypeSlide.update({ where: { typeId_n: { typeId: data.typeId, n: i } }, data: { n: i - 1 } });
        }
      });
      config = configAfterSlideDelete(config, data.n);
      configChanged = true;
    } else {
      const other = data.dir === 'up' ? data.n - 1 : data.n + 1;
      if (data.n > count) return sendJson(res, 404, { error: 'Slide not found.' });
      if (other < 1 || other > count) return sendJson(res, 400, { error: 'That slide cannot move any further.' });
      // Swap through a spare number (0) so the unique (type, n) pair is never duplicated.
      await prisma.$transaction(async (tx: any) => {
        await tx.workshopTypeSlide.update({ where: { typeId_n: { typeId: data.typeId, n: data.n } }, data: { n: 0 } });
        await tx.workshopTypeSlide.update({ where: { typeId_n: { typeId: data.typeId, n: other } }, data: { n: data.n } });
        await tx.workshopTypeSlide.update({ where: { typeId_n: { typeId: data.typeId, n: 0 } }, data: { n: other } });
      });
      config = configAfterSlideSwap(config, data.n, other);
      configChanged = true;
    }

    if (configChanged) await prisma.workshopType.update({ where: { id: data.typeId }, data: { config } });
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, { ok: true, slideInfo: await slideInfo(data.typeId), config });
  } catch (err) {
    console.error('[admin/workshop-types] Slide change failed:', err);
    return sendJson(res, 500, { error: setupHint(err) || 'Failed to save the slide.' });
  }
}

const BlockImageSchema = z.object({ kind: z.literal('block-image'), typeId: z.string().uuid(), image: z.string().max(2_600_000) });
const MAX_BLOCK_IMAGES = 40;

/** Uploads a picture for an Image block. The block keeps the returned id; images no block uses are dropped when the type is saved. */
async function handleBlockImage(body: any, res: any): Promise<any> {
  const parsed = BlockImageSchema.safeParse(body);
  if (!parsed.success) {
    const formatted = formatZodError(parsed.error);
    return sendJson(res, 400, { error: formatted.message, fieldErrors: formatted.fieldErrors });
  }
  const img = readImageDataUrl(parsed.data.image, MAX_BLOCK_IMAGE_BYTES);
  if ('error' in img) return sendJson(res, 400, { error: img.error });
  try {
    const type = await prisma.workshopType.findUnique({ where: { id: parsed.data.typeId }, select: { id: true } });
    if (!type) return sendJson(res, 404, { error: 'Workshop type not found.' });
    const have = await prisma.workshopTypeImage.count({ where: { typeId: parsed.data.typeId } });
    if (have >= MAX_BLOCK_IMAGES) return sendJson(res, 400, { error: `A workshop type can hold up to ${MAX_BLOCK_IMAGES} uploaded images.` });
    const row = await prisma.workshopTypeImage.create({ data: { typeId: parsed.data.typeId, image: img.bytes, contentType: img.contentType }, select: { id: true } });
    res.setHeader('Cache-Control', 'no-store');
    return sendJson(res, 200, { imageId: row.id });
  } catch (err) {
    console.error('[admin/workshop-types] Image upload failed:', err);
    return sendJson(res, 500, { error: setupHint(err) || 'Failed to save the image.' });
  }
}

function setupHint(err: any): string | null {
  const msg = String(err?.message || '');
  if (err?.code === 'P2021' || err?.code === 'P2022' || /workshop_type|workshopType|does not exist/i.test(msg)) {
    return 'The workshop types table is not set up yet. Run "pnpm db:generate" then "pnpm db:push", and restart the dev server.';
  }
  return null;
}

export default async function handler(req: any, res: any): Promise<any> {
  if (!prisma) return sendJson(res, 503, { error: 'Not configured' });
  if (!requireAdmin(req, res)) return;

  if (req.method === 'GET') {
    const q = new URL(req.url, 'http://placeholder.local').searchParams;
    if (q.get('typeId') && q.get('slide')) {
      const n = Number(q.get('slide'));
      if (!/^[0-9a-f-]{36}$/i.test(q.get('typeId')!) || !Number.isInteger(n) || n < 1) return sendJson(res, 400, { error: 'Bad slide request.' });
      try {
        const row = await prisma.workshopTypeSlide.findUnique({ where: { typeId_n: { typeId: q.get('typeId'), n } }, select: { image: true, contentType: true } });
        if (!row || !row.image) return sendJson(res, 404, { error: 'Slide not found.' });
        res.statusCode = 200;
        res.setHeader('Content-Type', row.contentType || 'image/webp');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.end(Buffer.from(row.image));
      } catch (err) {
        console.error('[admin/workshop-types] Slide read failed:', err);
        return sendJson(res, 500, { error: 'Failed to load the slide.' });
      }
    }
    try {
      const rows = await prisma.workshopType.findMany({
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, name: true, config: true, updatedAt: true,
          _count: { select: { workshops: true } },
          slides: { orderBy: { n: 'asc' }, select: { n: true, notes: true, updatedAt: true } },
        },
      });
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, {
        types: rows.map((r: any) => ({
          id: r.id,
          name: r.name,
          config: readTypeConfig(r.config),
          bookings: r._count?.workshops ?? 0,
          slides: (r.slides ?? []).length,
          slideInfo: (r.slides ?? []).map((x: any) => ({ n: x.n, notes: x.notes ?? '', v: new Date(x.updatedAt).getTime() })),
          updatedAt: r.updatedAt,
        })),
      });
    } catch (err) {
      console.error('[admin/workshop-types] Load failed:', err);
      return sendJson(res, 500, { error: setupHint(err) || 'Failed to load the workshop types.' });
    }
  }

  if (req.method === 'POST') {
    const body = parseRequestBody(req);
    if (body && typeof body.kind === 'string' && body.kind.startsWith('slide')) {
      if (!['slide', 'slide-notes', 'slide-delete', 'slide-move'].includes(body.kind)) return sendJson(res, 400, { error: 'Unknown slide action.' });
      return handleSlideOps(body, res);
    }
    if (body && body.kind === 'block-image') return handleBlockImage(body, res);
    const parsed = TypeSchema.safeParse(body);
    if (!parsed.success) {
      const formatted = formatZodError(parsed.error);
      return sendJson(res, 400, { error: formatted.message, fieldErrors: formatted.fieldErrors });
    }
    const { id, name, config } = parsed.data;
    try {
      let type;
      if (id) {
        const existing = await prisma.workshopType.findUnique({ where: { id }, select: { id: true } });
        if (!existing) return sendJson(res, 404, { error: 'Workshop type not found.' });
        type = await prisma.workshopType.update({ where: { id }, data: { name, config }, select: { id: true, name: true, config: true, updatedAt: true } });
        // Uploaded block images that no block uses any more (replaced or removed) are cleaned up.
        const used = (config.blocks ?? []).flatMap((b: any) => (b.type === 'image' && b.imageId ? [b.imageId as string] : []));
        await prisma.workshopTypeImage.deleteMany({ where: { typeId: id, id: { notIn: used } } });
      } else {
        type = await prisma.workshopType.create({ data: { name, config }, select: { id: true, name: true, config: true, updatedAt: true } });
      }
      return sendJson(res, 200, { type: { ...type, config: readTypeConfig(type.config) } });
    } catch (err) {
      console.error('[admin/workshop-types] Save failed:', err);
      return sendJson(res, 500, { error: setupHint(err) || 'Failed to save the workshop type.' });
    }
  }

  if (req.method === 'DELETE') {
    const { searchParams } = new URL(req.url, 'http://placeholder.local');
    const id = searchParams.get('id');
    if (!id) return sendJson(res, 400, { error: 'Missing id.' });
    try {
      const existing = await prisma.workshopType.findUnique({ where: { id }, select: { id: true, _count: { select: { workshops: true } } } });
      if (!existing) return sendJson(res, 404, { error: 'Workshop type not found.' });
      const used = existing._count?.workshops ?? 0;
      if (used > 0) {
        return sendJson(res, 409, { error: `${used} booking${used === 1 ? ' uses' : 's use'} this type. Move ${used === 1 ? 'it' : 'them'} to another type before deleting.` });
      }
      await prisma.workshopType.delete({ where: { id } });
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      console.error('[admin/workshop-types] Delete failed:', err);
      return sendJson(res, 500, { error: 'Failed to delete the workshop type.' });
    }
  }

  res.setHeader('Allow', 'GET, POST, DELETE');
  return sendJson(res, 405, { error: 'Method not allowed' });
}

// src/server/admin/workshop-types.ts -- authenticated CRUD for workshop types
// (Admin > Workshops > Workshop types), wired in at /api/admin/workshop-types via
// api/admin/[...action].ts.
//
// GET    /api/admin/workshop-types          -> every type { id, name, config, bookings, slides, updatedAt }
// POST   /api/admin/workshop-types          -> create (no id) or update (id): { id?, name, config }
// DELETE /api/admin/workshop-types?id=<uuid> -> removes a type that no booking uses (its slides go with it)
//
// `config` is checked by TypeConfigSchema (src/lib/workshopTypeConfig.ts).

import { z } from 'zod';
import { sendJson, parseRequestBody, formatZodError } from '../../lib/apiHelper.js';
import { requireAdmin } from '../../lib/adminAuth.js';
import prisma from '../../lib/prisma.js';
import { TypeConfigSchema, readTypeConfig } from '../../lib/workshopTypeConfig.js';

const TypeSchema = z.object({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1, 'Give the workshop type a name').max(120),
  config: TypeConfigSchema,
});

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
    try {
      const rows = await prisma.workshopType.findMany({
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true, config: true, updatedAt: true, _count: { select: { workshops: true, slides: true } } },
      });
      res.setHeader('Cache-Control', 'no-store');
      return sendJson(res, 200, {
        types: rows.map((r: any) => ({
          id: r.id,
          name: r.name,
          config: readTypeConfig(r.config),
          bookings: r._count?.workshops ?? 0,
          slides: r._count?.slides ?? 0,
          updatedAt: r.updatedAt,
        })),
      });
    } catch (err) {
      console.error('[admin/workshop-types] Load failed:', err);
      return sendJson(res, 500, { error: setupHint(err) || 'Failed to load the workshop types.' });
    }
  }

  if (req.method === 'POST') {
    const parsed = TypeSchema.safeParse(parseRequestBody(req));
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

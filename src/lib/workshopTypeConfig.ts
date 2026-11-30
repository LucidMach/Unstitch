// src/lib/workshopTypeConfig.ts
//
// What a workshop type's `config` JSON may hold. Admin > Workshops > Workshop types edits it, the admin API
// checks it with this schema before saving, and the hub reads it back through GET /api/workshop. Keep it
// small and flat: it is stored as one JSON value, so adding an option here needs no database change.

import { z } from 'zod';

export const MAX_PHASES = 12;

export const PhaseSchema = z.object({
  title: z.string().trim().min(1, 'Every phase needs a name').max(60),
  /** A shorter name for the small countdown on the slides. Optional. */
  short: z.string().trim().max(20).optional(),
  minutes: z.coerce.number().int('Minutes must be a whole number').min(1, 'Each phase needs at least 1 minute').max(180),
});

export const TypeConfigSchema = z.object({
  /** The heading on the participant page. Blank = the workshop type's name. */
  title: z.string().trim().max(120).optional(),
  phases: z.array(PhaseSchema).min(1, 'Add at least one phase').max(MAX_PHASES),
  /** The countdown pill on the slides appears from this slide on (1 = from the start). */
  clockFromSlide: z.coerce.number().int().min(1).max(500).default(1),
  /** When the facilitator reaches slide N the countdown moves forward to phase M (both count from 1). */
  anchors: z.record(z.string().regex(/^\d+$/), z.coerce.number().int().min(1).max(MAX_PHASES)).default({}),
  /** Participant page blocks and prompt-card decks (added in later steps; kept loose here). */
  blocks: z.array(z.record(z.string(), z.unknown())).max(60).default([]),
  cardDecks: z.array(z.record(z.string(), z.unknown())).max(12).default([]),
}).superRefine((cfg, ctx) => {
  for (const [slide, phase] of Object.entries(cfg.anchors)) {
    if (phase > cfg.phases.length) {
      ctx.addIssue({ code: 'custom', path: ['anchors', slide], message: `Slide ${slide} points at phase ${phase}, but there are only ${cfg.phases.length} phases` });
    }
  }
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
  return { ...cfg, anchors, clockFromSlide: Math.max(1, cfg.clockFromSlide > n ? cfg.clockFromSlide - 1 : cfg.clockFromSlide) };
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
  return { ...cfg, anchors };
}

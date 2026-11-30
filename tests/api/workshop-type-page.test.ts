import { describe, it, expect } from 'vitest';
import { TypeConfigSchema, BlockSchema, CardDeckSchema } from '../../src/lib/workshopTypeConfig.js';

const base = { phases: [{ title: 'A', minutes: 5 }] };
const decks = [{ id: 'd1', name: 'Material', cards: ['Cardboard', 'Fabric'] }, { id: 'd2', name: 'Twist', cards: ['No glue'] }];

describe('participant page blocks', () => {
  it('accepts every block type', () => {
    const blocks = [
      { id: 'b1', type: 'heading', title: 'Tiny Machines', intro: 'Build one.' },
      { id: 'b2', type: 'plan' },
      { id: 'b3', type: 'constraints', title: 'Rules', items: ['No glue', 'Ten minutes'] },
      { id: 'b4', type: 'cards', deckIds: ['d1', 'd2'] },
      { id: 'b5', type: 'links', items: [{ label: 'Guide', url: 'https://example.com/guide' }] },
      { id: 'b6', type: 'text', body: 'Hello\n\nthere' },
      { id: 'b7', type: 'image', url: 'https://example.com/a.png', alt: 'A machine' },
    ];
    const r = TypeConfigSchema.safeParse({ ...base, blocks, cardDecks: decks });
    expect(r.success).toBe(true);
  });
  it('refuses empty or unsafe blocks', () => {
    expect(BlockSchema.safeParse({ id: 'b', type: 'heading', title: ' ' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'b', type: 'constraints', items: [] }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'b', type: 'links', items: [{ label: 'x', url: 'javascript:alert(1)' }] }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'b', type: 'links', items: [{ label: 'x', url: 'data:text/html,hi' }] }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'b', type: 'image', url: 'https://example.com/a.png', alt: '' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'b', type: 'image', url: 'javascript:1', alt: 'x' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'b', type: 'video', url: 'https://x.y' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'B d', type: 'plan' }).success).toBe(false);
  });
  it('refuses a cards block that uses a missing deck, and duplicate ids', () => {
    expect(TypeConfigSchema.safeParse({ ...base, blocks: [{ id: 'b4', type: 'cards', deckIds: ['gone'] }], cardDecks: decks }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, blocks: [{ id: 'x', type: 'plan' }, { id: 'x', type: 'plan' }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, cardDecks: [decks[0], decks[0]] }).success).toBe(false);
  });
  it('limits decks and cards', () => {
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: [] }).success).toBe(false);
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: Array.from({ length: 61 }, (_, i) => `c${i}`) }).success).toBe(false);
    expect(CardDeckSchema.safeParse({ id: 'd', name: '', cards: ['a'] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, cardDecks: Array.from({ length: 13 }, (_, i) => ({ id: `d${i}`, name: 'N', cards: ['a'] })) }).success).toBe(false);
  });
  it('an empty page is fine (the hub shows the heading and plan)', () => {
    expect(TypeConfigSchema.parse(base).blocks).toEqual([]);
  });
});

import { describe, it, expect } from 'vitest';
import { TypeConfigSchema, BlockSchema, CardDeckSchema } from '../../src/lib/workshopTypeConfig.js';
import { DECK_COLORS } from '../../src/lib/deckColors.js';

const base = { phases: [{ title: 'A', minutes: 5 }] };
const decks = [{ id: 'd1', name: 'Material', cards: ['Cardboard', 'Fabric'] }, { id: 'd2', name: 'Twist', cards: ['No glue'] }];

describe('deck colours', () => {
  it('defaults to charcoal, accepts any palette colour and refuses others', () => {
    expect(CardDeckSchema.parse({ id: 'd', name: 'N', cards: ['a'] }).color).toBe('charcoal');
    expect(CardDeckSchema.parse({ id: 'd', name: 'N', cards: ['a'], color: 'yellow' }).color).toBe('yellow');
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: ['a'], color: '#ff0000' }).success).toBe(false);
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: ['a'], color: 'red; background:url(x)' }).success).toBe(false);
  });
  it('every colour has readable text on it', () => {
    const lum = (h: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    for (const c of DECK_COLORS) {
      const [a, b] = [lum(c.bg), lum(c.fg)].sort((x, y) => y - x);
      expect((a + 0.05) / (b + 0.05), c.key).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('cards with their own colour', () => {
  it('accepts plain cards and cards with a colour in one deck, and refuses a colour that is not on the palette', () => {
    const ok = CardDeckSchema.parse({ id: 'd', name: 'Roles', color: 'charcoal', cards: ['Plain', { text: 'Designer', color: 'pink' }, { text: 'No colour set' }] });
    expect(ok.cards).toEqual(['Plain', { text: 'Designer', color: 'pink' }, { text: 'No colour set' }]);
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: [{ text: 'x', color: 'neon' }] }).success).toBe(false);
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: [{ text: ' ', color: 'pink' }] }).success).toBe(false);
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: [{ color: 'pink' }] }).success).toBe(false);
  });
});

describe('card subtitles', () => {
  it('a card can have a heading and a subtitle, with or without its own colour', () => {
    const d = CardDeckSchema.parse({ id: 'd', name: 'Roles', cards: [{ text: 'Designer', subtitle: ' Makes it look right ', color: 'pink' }, { text: 'Engineer', subtitle: 'Makes it work' }, 'Plain'] });
    expect(d.cards[0]).toEqual({ text: 'Designer', subtitle: 'Makes it look right', color: 'pink' });
    expect(d.cards[1]).toEqual({ text: 'Engineer', subtitle: 'Makes it work' });
    expect(CardDeckSchema.safeParse({ id: 'd', name: 'N', cards: [{ text: 'x', subtitle: 'y'.repeat(241) }] }).success).toBe(false);
  });
});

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
  it('accepts promo and feedback blocks, and half-width blocks', () => {
    const blocks = [
      { id: 'p1', type: 'promo', title: 'Keep this QR', body: 'Scan it later.', url: 'https://example.com/kit', buttonLabel: 'See the kit', showQr: true, qrNote: 'Scan to keep', color: 'plum' },
      { id: 'p2', type: 'promo', title: 'Just words' },
      { id: 'f1', type: 'feedback', title: 'How was it?', intro: 'Tell us.' },
      { id: 'c1', type: 'constraints', width: 'half', items: ['No glue'] },
      { id: 't1', type: 'text', width: 'half', body: 'Hi' },
    ];
    const r = TypeConfigSchema.safeParse({ ...base, blocks });
    expect(r.success).toBe(true);
    if (r.success) expect((r.data.blocks[3] as { width?: string }).width).toBe('half');
  });
  it('refuses a promo without a heading, a button or QR with no link, a bad link, or a bad width', () => {
    expect(BlockSchema.safeParse({ id: 'p', type: 'promo', title: ' ' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'p', type: 'promo', title: 'x', url: 'javascript:alert(1)' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'p', type: 'promo', title: 'x', color: 'neon' }).success).toBe(false);
    expect(BlockSchema.safeParse({ id: 'p', type: 'text', body: 'x', width: 'quarter' }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, blocks: [{ id: 'p', type: 'promo', title: 'x', showQr: true }] }).success).toBe(false);
    expect(TypeConfigSchema.safeParse({ ...base, blocks: [{ id: 'p', type: 'promo', title: 'x', buttonLabel: 'Go' }] }).success).toBe(false);
  });
  it('an empty page is fine (the hub shows the heading and plan)', () => {
    expect(TypeConfigSchema.parse(base).blocks).toEqual([]);
  });
});

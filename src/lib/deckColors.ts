// src/lib/deckColors.ts -- the colours a prompt-card deck can use (Admin > Workshop types > Prompt-card decks).
// Kept free of other imports so both the hub and the admin page can use it without pulling in the config schema.
// Every pair has enough contrast for the large card text; `fg` is the text colour that goes on `bg`.

export const DECK_COLORS = [
  { key: 'charcoal', label: 'Charcoal', bg: '#382F3D', fg: '#FFFFFF' },
  { key: 'plum', label: 'Plum', bg: '#7A4D6E', fg: '#FFFFFF' },
  { key: 'teal', label: 'Teal', bg: '#2F7F7A', fg: '#FFFFFF' },
  { key: 'coral', label: 'Coral', bg: '#C8452D', fg: '#FFFFFF' },
  { key: 'mauve', label: 'Mauve', bg: '#C9A0BB', fg: '#382F3D' },
  { key: 'pink', label: 'Pink', bg: '#EBA6CC', fg: '#382F3D' },
  { key: 'green', label: 'Green', bg: '#6CC796', fg: '#382F3D' },
  { key: 'yellow', label: 'Yellow', bg: '#F7D55C', fg: '#382F3D' },
  { key: 'orange', label: 'Orange', bg: '#F08A4B', fg: '#382F3D' },
  { key: 'blue', label: 'Blue', bg: '#A3C4D9', fg: '#382F3D' },
  { key: 'cream', label: 'Cream', bg: '#FAF7F2', fg: '#382F3D' },
] as const;

export type DeckColorKey = (typeof DECK_COLORS)[number]['key'];
export const DECK_COLOR_KEYS = DECK_COLORS.map((c) => c.key) as [DeckColorKey, ...DeckColorKey[]];
export const deckColor = (key: string | undefined) => DECK_COLORS.find((c) => c.key === key) ?? DECK_COLORS[0];

// src/lib/imageData.ts -- checks an image sent as a data URL (the browser shrinks it to WebP first) before it is stored.
// Server code: relative imports elsewhere must end in .js (see tests/api/server-import-extensions.test.ts).

const DATA_URL = /^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/=]+)$/;

/** True when the bytes start like the image type the data URL claims (PNG, JPEG or WebP). */
export function looksLikeImage(buf: Buffer, type: string): boolean {
  if (type === 'png') return buf.length > 8 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG';
  if (type === 'jpeg') return buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;
  return buf.length > 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP';
}

/** The bytes and content type of a PNG/JPEG/WebP data URL, or an error message that is safe to show. */
export function readImageDataUrl(dataUrl: string, maxBytes: number): { bytes: Buffer; contentType: string } | { error: string } {
  const m = DATA_URL.exec(dataUrl);
  if (!m) return { error: 'Choose a PNG, JPG or WebP image.' };
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > maxBytes) return { error: `That image is too large. Use one under about ${(maxBytes / 1_000_000).toFixed(1)} MB.` };
  if (!looksLikeImage(bytes, m[1])) return { error: `That file is not a valid ${m[1].toUpperCase()} image.` };
  return { bytes, contentType: `image/${m[1]}` };
}

export const MAX_BLOCK_IMAGE_BYTES = 1_800_000;
export const MAX_PHOTO_BYTES = 1_500_000;

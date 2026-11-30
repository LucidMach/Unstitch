// Guards a deploy-only failure: the server code runs as native ES modules on Vercel, where a relative import
// without ".js" cannot be found. Vitest and the local dev server resolve it anyway, so nothing else catches it,
// and one bad import in a shared file takes down every route that bundles it (the whole admin catch-all, /api/workshop).
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = ['src/server', 'src/lib', 'api'];
// Used only by pages (Astro bundles the images), never by a serverless function.
const PAGE_ONLY = new Set(['src/lib/constants/objects.ts']);

function* tsFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* tsFiles(p);
    else if (p.endsWith('.ts')) yield p.split('\\').join('/');
  }
}

describe('server imports', () => {
  it('every runtime relative import ends in .js (or .json)', () => {
    const bad: string[] = [];
    for (const root of ROOTS) {
      for (const file of tsFiles(root)) {
        if (PAGE_ONLY.has(file)) continue;
        const src = readFileSync(file, 'utf8');
        // `import x from './y'`, `export { x } from './y'`, side-effect imports and dynamic import('./y'); type-only imports are erased.
        const re = /^\s*(?:import|export)\s+(?!type\b)[^;]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|^\s*import\s+['"](\.{1,2}\/[^'"]+)['"]|\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/gm;
        for (const m of src.matchAll(re)) {
          const spec = m[1] || m[2] || m[3];
          if (!/\.(js|json)$/.test(spec)) bad.push(`${file}: ${spec}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

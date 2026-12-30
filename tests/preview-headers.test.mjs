import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { lockCloudflareHeaders } from '../scripts/lock-cloudflare-headers.mjs';

test('limits preview CSP to the requested Supabase project and the OCR asset CDN', () => {
  const directory = mkdtempSync(join(tmpdir(), 'parko-headers-'));
  try {
    const ref = 'ctwmoatvtiwobaobmjsl';
    const headerPath = join(directory, '_headers');
    writeFileSync(headerPath, '/*\n  Content-Security-Policy: script-src self wasm-unsafe-eval; worker-src self blob:; img-src self data: https://*.supabase.co; connect-src self https://*.supabase.co wss://*.supabase.co;\n');
    lockCloudflareHeaders(directory, ref);
    const result = readFileSync(headerPath, 'utf8');
    assert.match(result, new RegExp(`img-src 'self' data: blob: https://${ref}\\.supabase\\.co`));
    assert.match(result, new RegExp(`connect-src 'self' https://${ref}\\.supabase\\.co https://cdn\\.jsdelivr\\.net wss://${ref}\\.supabase\\.co`));
    assert.match(result, /script-src self wasm-unsafe-eval https:\/\/cdn\.jsdelivr\.net/);
    assert.match(result, /worker-src 'self' blob:/);
    assert.doesNotMatch(result, /\*\.supabase\.co/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects an invalid project reference before rewriting headers', () => {
  assert.throws(() => lockCloudflareHeaders('/missing', 'not-a-project-ref'), /Référence Supabase invalide/);
});

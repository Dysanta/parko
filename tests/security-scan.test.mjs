import assert from 'node:assert/strict';
import test from 'node:test';
import { containsSupabaseSecretKey } from '../scripts/security-scan.mjs';

test('does not flag Supabase library code that only checks key prefixes', () => {
  assert.equal(containsSupabaseSecretKey('key.startsWith("sb_secret_")'), false);
});

test('flags a complete-looking Supabase secret key without printing it', () => {
  assert.equal(containsSupabaseSecretKey('configured="sb_secret_123456789012345678901234"'), true);
});

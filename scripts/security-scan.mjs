// Supabase JS includes the literal `sb_secret_` prefix in key-format checks.
// Require a realistic suffix so that package code does not look like a key.
const supabaseSecretKeyPattern = /sb_secret_[A-Za-z0-9_-]{20,}/;

export function containsSupabaseSecretKey(value) {
  return supabaseSecretKeyPattern.test(value);
}

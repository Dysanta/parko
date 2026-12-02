import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { parseEnv } from 'node:util';
import { lockCloudflareHeaders } from './lock-cloudflare-headers.mjs';
import { containsSupabaseSecretKey } from './security-scan.mjs';

const expectedRef = 'ctwmoatvtiwobaobmjsl';
const expectedParkingId = '10000000-0000-4000-8000-000000000001';
const values = parseEnv(readFileSync('.env.parko-preview.local', 'utf8'));
const expectedUrl = `https://${expectedRef}.supabase.co`;

if (values.EXPO_PUBLIC_SUPABASE_URL !== expectedUrl) {
  throw new Error('Export refusé : .env.parko-preview.local doit cibler le projet Supabase de test dédié.');
}
if (!values.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_')) {
  throw new Error('Export refusé : clé publiable du projet de test manquante.');
}
if (values.EXPO_PUBLIC_PARKING_ID !== expectedParkingId) {
  throw new Error('Export refusé : identifiant du parking de test incorrect.');
}

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('EXPO_PUBLIC_')));
Object.assign(env, {
  EXPO_NO_DOTENV: '1',
  EXPO_PUBLIC_SUPABASE_URL: values.EXPO_PUBLIC_SUPABASE_URL,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: values.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  EXPO_PUBLIC_PARKING_ID: expectedParkingId,
  EXPO_PUBLIC_REQUIRE_SHARED_REGISTER: 'true',
  EXPO_PUBLIC_PARKO_MODE: 'release',
});

const child = spawn(process.execPath, ['./node_modules/expo/bin/cli', 'export', '--platform', 'web', '--output-dir', 'dist-preview'], {
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => {
  if (code !== 0) { process.exitCode = code ?? 1; return; }
  try {
    function collectFiles(directory) {
      return readdirSync(directory).flatMap((name) => {
        const path = join(directory, name);
        return statSync(path).isDirectory() ? collectFiles(path) : [path];
      });
    }
    const files = collectFiles('dist-preview').filter((file) => /\.(?:js|html|json|map)$/.test(file));
    if (!files.length) throw new Error('Export refusé : aucun bundle Web n’a été produit.');
    const bundle = files.map((file) => readFileSync(file, 'utf8')).join('\n');
    if (containsSupabaseSecretKey(bundle)) throw new Error('Export refusé : une clé Supabase secrète est présente dans le bundle.');
    if (bundle.includes('rrqtqtkhmazncjzcjovp')) throw new Error('Export refusé : la référence Supabase de production est présente dans le bundle.');
    if (!bundle.includes(expectedUrl)) throw new Error('Export refusé : l’URL Supabase de test est absente du bundle.');
    lockCloudflareHeaders('dist-preview', expectedRef);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Export de prévisualisation refusé.');
    process.exitCode = 1;
  }
});
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });

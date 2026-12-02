import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { parseEnv } from 'node:util';
import { lockCloudflareHeaders } from './lock-cloudflare-headers.mjs';
import { containsSupabaseSecretKey } from './security-scan.mjs';

const expectedRef = 'rrqtqtkhmazncjzcjovp';
const expectedParkingId = '846b0fe4-fd28-41b4-b89e-0dab6eb53c4e';
const values = parseEnv(readFileSync('.env.parko-production.local', 'utf8'));
const expectedUrl = `https://${expectedRef}.supabase.co`;
if (values.EXPO_PUBLIC_SUPABASE_URL !== expectedUrl
  || !values.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_')
  || values.EXPO_PUBLIC_PARKING_ID !== expectedParkingId) {
  throw new Error('Export refusé : .env.parko-production.local doit cibler le projet de production avec sa clé publiable.');
}

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('EXPO_PUBLIC_')));
Object.assign(env, {
  EXPO_NO_DOTENV: '1',
  EXPO_PUBLIC_SUPABASE_URL: expectedUrl,
  EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: values.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  EXPO_PUBLIC_PARKING_ID: expectedParkingId,
  EXPO_PUBLIC_REQUIRE_SHARED_REGISTER: 'true',
  EXPO_PUBLIC_PARKO_MODE: 'release',
});

function collectFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? collectFiles(path) : [path];
  });
}

const child = spawn(process.execPath, ['./node_modules/expo/bin/cli', 'export', '--platform', 'web', '--output-dir', 'dist-production'], {
  env,
  stdio: 'inherit',
});
child.on('exit', (code) => {
  if (code !== 0) { process.exitCode = code ?? 1; return; }
  try {
    const bundles = collectFiles('dist-production').filter((file) => /\.(?:js|html|json|map)$/.test(file));
    const contents = bundles.map((file) => readFileSync(file, 'utf8')).join('\n');
    if (!bundles.length || !contents.includes(expectedUrl) || containsSupabaseSecretKey(contents)
      || contents.includes('ctwmoatvtiwobaobmjsl')) {
      throw new Error('Export refusé : bundle incomplet, clé secrète ou référence de test détectée.');
    }
    lockCloudflareHeaders('dist-production', expectedRef);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Export de production refusé.');
    process.exitCode = 1;
  }
});
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });

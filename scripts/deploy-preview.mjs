import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { containsSupabaseSecretKey } from './security-scan.mjs';

const expectedRef = 'ctwmoatvtiwobaobmjsl';
const forbiddenProductionRef = 'rrqtqtkhmazncjzcjovp';
const root = 'dist-preview';
if (!process.env.GITHUB_SHA && execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) {
  throw new Error('Déploiement refusé : committe les changements avant de publier la prévisualisation.');
}
const commitHash = process.env.GITHUB_SHA ?? execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const commitMessage = execFileSync('git', ['log', '-1', '--format=%s', commitHash], { encoding: 'utf8' }).trim();

function collectFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? collectFiles(path) : [path];
  });
}

const files = collectFiles(root);
const bundles = files.filter((file) => /\.(?:js|html|json|map)$/.test(file));
if (!files.length || !bundles.length) throw new Error('Déploiement refusé : lance d’abord npm run export:web:preview.');
const content = bundles.map((file) => readFileSync(file, 'utf8')).join('\n');
if (!content.includes(`https://${expectedRef}.supabase.co`)) {
  throw new Error('Déploiement refusé : le build ne contient pas l’URL Supabase du projet de test.');
}
if (containsSupabaseSecretKey(content)) {
  throw new Error('Déploiement refusé : une clé Supabase secrète est présente dans le build.');
}
if (content.includes(forbiddenProductionRef)) {
  throw new Error('Déploiement refusé : le build contient une référence Supabase de production.');
}

const child = spawn('npx', [
  '--yes', 'wrangler@4.169.0', 'pages', 'deploy', root,
  '--project-name', 'parko-parking-test', '--branch', 'preview',
  '--commit-hash', commitHash, '--commit-message', commitMessage,
], { stdio: 'inherit' });
child.on('exit', (code) => { process.exitCode = code ?? 1; });
child.on('error', (error) => { console.error(error.message); process.exitCode = 1; });

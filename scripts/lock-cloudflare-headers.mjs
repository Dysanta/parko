import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function lockCloudflareHeaders(directory, projectRef) {
  if (!/^[a-z0-9]{20}$/.test(projectRef)) throw new Error('Référence Supabase invalide pour la CSP.');
  const headersPath = `${directory}/_headers`;
  const headers = readFileSync(headersPath, 'utf8');
  const origin = `https://${projectRef}.supabase.co`;
  const imageDirectives = headers.match(/img-src [^;]+;/g) ?? [];
  const connectionDirectives = headers.match(/connect-src [^;]+;/g) ?? [];
  const scriptDirectives = headers.match(/script-src [^;]+;/g) ?? [];
  const workerDirectives = headers.match(/worker-src [^;]+;/g) ?? [];
  if (imageDirectives.length !== 1 || connectionDirectives.length !== 1
    || scriptDirectives.length !== 1 || workerDirectives.length !== 1) {
    throw new Error('CSP invalide : il faut des directives img-src, script-src, worker-src et connect-src.');
  }
  const strictHeaders = headers
    .replace(/img-src [^;]+;/, `img-src 'self' data: blob: ${origin};`)
    .replace(/script-src ([^;]+);/, (_directive, sources) =>
      `script-src ${sources.includes('https://cdn.jsdelivr.net') ? sources : `${sources} https://cdn.jsdelivr.net`};`)
    .replace(/worker-src [^;]+;/, "worker-src 'self' blob:;")
    .replace(/connect-src [^;]+;/, `connect-src 'self' ${origin} https://cdn.jsdelivr.net wss://${projectRef}.supabase.co;`);
  if (/https:\/\/\*\.supabase\.co|wss:\/\/\*\.supabase\.co/.test(strictHeaders)) {
    throw new Error('CSP refusée : une destination Supabase trop large subsiste.');
  }
  writeFileSync(headersPath, strictHeaders);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    lockCloudflareHeaders(process.argv[2], process.argv[3]);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'CSP non modifiée.');
    process.exitCode = 1;
  }
}

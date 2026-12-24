import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../photoBlob.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
new Function('exports', outputText)(exports);
const { photoDataUrlToBlob } = exports;

test('converts an image data URL into the original byte blob', async () => {
  const sourceBytes = new Uint8Array([0xff, 0xd8, 0x10, 0x20, 0xff, 0xd9]);
  const dataUrl = `data:image/jpeg;base64,${Buffer.from(sourceBytes).toString('base64')}`;
  const blob = photoDataUrlToBlob(dataUrl);
  assert.equal(blob.type, 'image/jpeg');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), sourceBytes);
});

test('rejects malformed image data URLs', () => {
  assert.throws(() => photoDataUrlToBlob('not a data URL'));
  assert.throws(() => photoDataUrlToBlob('data:image/jpeg;base64,%%%'));
});

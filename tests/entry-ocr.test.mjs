import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

function load(name) {
  if (name.endsWith('.json')) {
    return JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
  }
  const source = readFileSync(new URL(`../${name}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const requireSource = (dependency) => load(dependency.replace(/^\.\//, ''));
  new Function('require', 'exports', outputText)(requireSource, exports);
  return exports;
}

const { extractPlate, extractKeyNumber } = load('entryOcr');

test('normalizes plates read with or without hyphens, including four digits', () => {
  assert.equal(extractPlate('tg2587be'), 'TG2587BE');
  assert.equal(extractPlate('TG – 0001 – BG'), 'TG0001BG');
  assert.equal(extractPlate('TG\n2587\nBE'), 'TG2587BE');
  assert.equal(extractPlate('AB-123-CD'), 'AB123CD');
  assert.equal(extractPlate('1234 AB 75'), '1234AB75');
  assert.equal(extractPlate('TG2587BE\nTG-2587-BE'), 'TG2587BE');
  assert.equal(extractPlate('TG2587BE\nTG0001BG'), null);
  assert.equal(extractPlate('XTG2587BE9'), null);
  assert.equal(extractPlate('TG-25B7-BE'), null);
});

test('reads key tags without losing leading zeroes and rejects ambiguous text', () => {
  assert.equal(extractKeyNumber('007'), '007');
  assert.equal(extractKeyNumber('N° 007'), '007');
  assert.equal(extractKeyNumber('CLÉ N° : A–007'), 'A-007');
  assert.equal(extractKeyNumber('NUMÉRO DE CLÉ\n0001'), '0001');
  assert.equal(extractKeyNumber('Parc\nClé : A007\nZone B'), 'A007');
  assert.equal(extractKeyNumber('Clé 007\nClé 009'), null);
  assert.equal(extractKeyNumber('007\n009'), null);
  assert.equal(extractKeyNumber('CLEABC'), null);
});

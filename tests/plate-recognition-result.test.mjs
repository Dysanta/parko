import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../supabase/functions/_shared/plate-recognition-result.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
new Function('exports', outputText)(exports);
const { classifyPlateRecognitionResults } = exports;

test('classifies a single confident normalized plate', () => {
  assert.deepEqual(classifyPlateRecognitionResults([{ plate: 'ab-123-cd', score: 0.94 }], 0.8), {
    plate: 'AB123CD', confidence: 0.94, candidateCount: 1, reason: 'recognized',
  });
});

test('distinguishes no plate from a low confidence candidate', () => {
  assert.equal(classifyPlateRecognitionResults([], 0.8).reason, 'no-plate');
  assert.equal(classifyPlateRecognitionResults([{ plate: 'AB123CD', score: 0.61 }], 0.8).reason, 'low-confidence');
});

test('rejects ambiguity and invalid provider responses without returning a candidate', () => {
  assert.equal(classifyPlateRecognitionResults([
    { plate: 'AB123CD', score: 0.92 }, { plate: 'EF456GH', score: 0.88 },
  ], 0.8).reason, 'ambiguous');
  assert.equal(classifyPlateRecognitionResults({ results: [] }, 0.8).reason, 'invalid-response');
});

test('deduplicates repeated confident readings of the same plate', () => {
  const result = classifyPlateRecognitionResults([
    { plate: 'AB123CD', score: 0.82 }, { plate: 'AB-123-CD', score: 0.96 },
  ], 0.8);
  assert.equal(result.reason, 'recognized');
  assert.equal(result.confidence, 0.96);
});

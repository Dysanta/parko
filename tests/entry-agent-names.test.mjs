import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../entryAgentNames.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});
const exports = {};
new Function('exports', outputText)(exports);
const { readEntryAgentNamesInBatches } = exports;

test('fetches an agent name for a visit beyond the first 1,000 rows', async () => {
  const visitIds = Array.from({ length: 1_206 }, (_, index) => `visit-${index}`);
  const targetVisitId = visitIds[1_004];
  const requestedBatches = [];

  const names = await readEntryAgentNamesInBatches(visitIds, async (batch) => {
    requestedBatches.push(batch);
    return batch.filter((visitId) => visitId === targetVisitId)
      .map((visit_id) => ({ visit_id, display_name: 'Samir' }));
  }, 250);

  assert.equal(requestedBatches.length, 5);
  assert.ok(requestedBatches.every((batch) => batch.length <= 250));
  assert.deepEqual(requestedBatches.flat(), visitIds);
  assert.equal(names.get(targetVisitId), 'Samir');
});

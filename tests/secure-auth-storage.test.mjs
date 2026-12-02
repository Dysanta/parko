import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import ts from 'typescript';

const nodeRequire = createRequire(import.meta.url);

function createStorageFixture() {
  const asyncValues = new Map();
  const secureValues = new Map();
  let failWrites = false;
  const asyncStorage = {
    getItem: async (key) => asyncValues.get(key) ?? null,
    setItem: async (key, value) => { asyncValues.set(key, value); },
    removeItem: async (key) => { asyncValues.delete(key); },
  };
  const secureStore = {
    getItemAsync: async (key) => secureValues.get(key) ?? null,
    setItemAsync: async (key, value) => {
      if (failWrites) throw new Error('mock secure storage failure');
      secureValues.set(key, value);
    },
    deleteItemAsync: async (key) => { secureValues.delete(key); },
  };
  const source = readFileSync(new URL('../secureAuthStorage.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    if (name === '@react-native-async-storage/async-storage') return { __esModule: true, default: asyncStorage };
    if (name === 'expo-secure-store') return secureStore;
    return nodeRequire(name);
  }, exports);
  return { ...exports, asyncValues, secureValues, setFailWrites: (value) => { failWrites = value; } };
}

test('migrates an existing Supabase session and stores large values in small pieces', async () => {
  const fixture = createStorageFixture();
  const value = `token-${'x'.repeat(10_000)}`;
  fixture.asyncValues.set('sb-test-auth', value);
  assert.equal(await fixture.secureAuthStorage.getItem('sb-test-auth'), value);
  assert.equal(fixture.asyncValues.has('sb-test-auth'), false);
  assert.ok([...fixture.secureValues.values()].every((part) => part.length <= 1_400));
  assert.ok(![...fixture.secureValues.values()].includes(value));
});

test('removes a Keychain session after app data indicates a reinstall', async () => {
  const fixture = createStorageFixture();
  await fixture.secureAuthStorage.setItem('sb-test-auth', 'session-after-update');
  fixture.asyncValues.clear();
  assert.equal(await fixture.secureAuthStorage.getItem('sb-test-auth'), null);
  assert.equal(fixture.secureValues.size, 0);
});

test('surfaces secure storage write errors rather than saving a session insecurely', async () => {
  const fixture = createStorageFixture();
  fixture.setFailWrites(true);
  await assert.rejects(fixture.secureAuthStorage.setItem('sb-test-auth', 'session'), /Impossible de protéger la session/);
});

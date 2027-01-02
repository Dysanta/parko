import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { decode, encode } from 'fast-png';

function load(file, modules = {}, globals = {}) {
  const src = readFileSync(new URL('../' + file + '.ts', import.meta.url), 'utf8');
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), out)(
    (name) => modules[name] ?? {}, exports, ...Object.values(globals));
  return exports;
}

const plate = load('supabase/functions/_shared/plate-recognition-result');
const parking = '10000000-0000-4000-8000-000000000001';

function edge({ response = { results: [{ plate: 'AB-123-CD', score: 0.9 }] }, status = 200, allowed = true } = {}) {
  let handler;
  const logs = [];
  const calls = [];
  const env = { SUPABASE_URL: 'https://example.invalid', SUPABASE_ANON_KEY: 'anon', PLATE_RECOGNIZER_API_TOKEN: 'test-token' };
  const client = {
    auth: { getUser: async () => ({ data: { user: {} } }) },
    rpc: async () => ({ data: { role: 'agent' } }),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: allowed ? {} : null }) }) }) }),
  };
  load('supabase/functions/recognize-plate/index', {
    'npm:@supabase/supabase-js@2': { createClient: () => client },
    '../_shared/plate-recognition-result.ts': plate,
  }, {
    Deno: { env: { get: (name) => env[name] }, serve: (h) => { handler = h; } },
    console: { info: (line) => logs.push(JSON.parse(line)) },
    fetch: async (_, options) => {
      calls.push(options);
      return Response.json(response, { status });
    },
  });
  const send = async (task) => {
    const body = new FormData();
    body.append('image', new Blob(['test-image'], { type: 'image/jpeg' }), 'sensitive.jpg');
    body.append('parking_id', parking);
    if (task) body.append('task', task);
    return handler(new Request('https://example.invalid', { method: 'POST', body, headers: { authorization: 'Bearer test' } }));
  };
  return { send, calls, logs };
}

test('Edge sends only the plate image and region for both current and legacy plate requests', async () => {
  const { send, calls, logs } = edge();
  for (const task of ['plate', undefined]) {
    assert.equal((await (await send(task)).json()).plate, 'AB123CD');
  }
  assert.equal(calls.length, 2);
  for (const { body, signal } of calls) {
    assert.deepEqual([...body.keys()].sort(), ['regions', 'upload']);
    assert.equal(body.get('regions'), 'fr');
    assert.equal(body.get('upload').name, 'plate.jpg');
    assert.ok(signal instanceof AbortSignal);
  }
  assert.deepEqual(Object.keys(logs[0]).sort(), ['elapsedMs', 'event', 'reason', 'status', 'task']);
  assert.ok(!JSON.stringify(logs).includes('AB123CD'));
});

test('Edge rejects retired vehicle requests and all local photo types before contacting the provider', async () => {
  const { send, calls } = edge();
  for (const task of ['vehicle', 'key', 'vehicle-badge', 'vehicle-logo']) {
    assert.equal((await send(task)).status, 400, task);
  }
  assert.equal(calls.length, 0);
});

test('Edge enforces parking access and reports provider errors for plates', async () => {
  const denied = edge({ allowed: false });
  assert.equal((await denied.send('plate')).status, 403);
  assert.equal(denied.calls.length, 0);
  assert.equal((await edge({ status: 429 }).send('plate')).status, 429);
  assert.equal((await (await edge({ status: 403 }).send('plate')).json()).reason, 'provider-access');
});

test('web uploads only plates and reads keys, logos, make and model lettering locally', async () => {
  const calls = [];
  const functions = {
    async invoke(name, { body }) {
      calls.push([name, body.get('task'), body.get('image').name]);
      return { data: { plate: 'AB123CD' } };
    },
  };
  const { readEntryPhoto } = load('registerCamera', {
    'react-native': { Platform: { OS: 'web' } },
    './registerEnvironment': { registerStorageKey: (s) => s },
    './cloudRegister': { cloudConfig: { parkingId: parking, client: { functions } } },
    './photoBlob': load('photoBlob'),
    './photoMetrics': load('photoMetrics'),
    './entryOcr': load('entryOcr', {
      './vehicleDetails': load('vehicleDetails'),
      './vehicleCatalog': { VEHICLE_CATALOG: [{ name: 'Peugeot', models: ['208'] }] },
    }),
    './localPhotoReader': { readPhotoText: async (text) => ({ text }), readLogoPixels: async () => new Uint8Array() },
    './vehicleLogo': { readVehicleLogo: () => ({ detected: { makeModel: 'Peugeot', model: null } }) },
  });
  const image = 'data:image/jpeg;base64,/9j/2Q==';
  await assert.rejects(readEntryPhoto(image, 'vehicle'), { reason: 'invalid' });
  assert.equal((await readEntryPhoto('007', 'key')).detected, '007');
  assert.deepEqual((await readEntryPhoto(image, 'vehicle-logo')).detected, { makeModel: 'Peugeot', model: null });
  assert.deepEqual((await readEntryPhoto('PEUGEOT', 'vehicle-badge')).detected, { makeModel: 'Peugeot', model: null });
  assert.deepEqual((await readEntryPhoto('208', 'vehicle-badge', 'Peugeot')).detected, { makeModel: 'Peugeot', model: '208' });
  assert.deepEqual(calls, []);
  assert.equal((await readEntryPhoto(image, 'plate')).detected, 'AB123CD');
  assert.deepEqual(calls, [['recognize-plate', 'plate', 'plate.jpg']]);
});

test('Android recovery keeps form fields but discards a retired capture and any obsolete pending review', async () => {
  const deleted = [];
  const saved = {
    kind: 'vehicle', plate: 'AB123CD', details: { keyNumber: '007', makeModel: 'Peugeot', model: '208' },
    photos: { vehicle: { uri: 'file:///cache/old.jpg', needsConfirmation: true }, key: { uri: null, status: 'success' } },
  };
  const { recoverCameraDraft } = load('registerCamera', {
    'react-native': { Platform: { OS: 'android' } },
    './registerEnvironment': { registerStorageKey: (s) => s },
    './vehicleDetails': load('vehicleDetails'),
    './photoMetrics': load('photoMetrics'),
    '@react-native-async-storage/async-storage': {
      getItem: async () => JSON.stringify(saved), removeItem: async () => {},
    },
    'expo-image-picker': { getPendingResultAsync: async () => ({ assets: [{ uri: 'file:///cache/current.jpg' }] }) },
    'expo-file-system': {
      Paths: { cache: { uri: 'file:///cache/' } },
      File: class {
        constructor(uri) { this.uri = uri; }
        exists = true;
        delete() { deleted.push(this.uri); }
      },
    },
  });
  const draft = await recoverCameraDraft();
  assert.equal(draft.kind, null);
  assert.equal(draft.photoUri, null);
  assert.equal(draft.previousPlate, saved.plate);
  assert.equal(draft.details.keyNumber, '007');
  assert.equal(draft.details.model, '208');
  assert.deepEqual(draft.photos, { key: saved.photos.key });
  assert.deepEqual(deleted.sort(), ['file:///cache/current.jpg', 'file:///cache/old.jpg']);
});

test('Android and iOS send the Expo File using the SDK multipart encoder, without an ArrayBuffer Blob', async () => {
  const { convertFormDataAsync } = load('node_modules/expo/src/winter/fetch/convertFormData');
  const { installFormDataPatch } = load('node_modules/expo/src/winter/FormData');
  const NativeForm = installFormDataPatch(class { _parts = []; });
  class Capture {
    name = 'capture.jpg';
    type = 'image/jpeg';
    size = 4;
    async bytes() { return Uint8Array.of(255, 216, 255, 217); }
    async arrayBuffer() { throw new Error('Unexpected RN Blob conversion'); }
  }
  const functions = {
    async invoke(name, { body }) {
      assert.equal(name, 'recognize-plate');
      assert.ok(body.get('image') instanceof Capture);
      const { body: data, boundary } = await convertFormDataAsync(body);
      const form = await new Response(data, { headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary } }).formData();
      assert.equal(form.get('parking_id'), parking);
      assert.equal(form.get('image').type, 'image/jpeg');
      assert.equal(form.get('image').size, 4);
      assert.equal(form.get('task'), 'plate');
      return { data: { plate: 'AB123CD' } };
    },
  };
  for (const OS of ['android', 'ios']) {
    const { readEntryPhoto } = load('registerCamera', {
      'expo-file-system': { File: Capture },
      'react-native': { Platform: { OS } },
      './registerEnvironment': { registerStorageKey: (s) => s },
      './cloudRegister': { cloudConfig: { parkingId: parking, client: { functions } } },
    }, { FormData: NativeForm });
    assert.equal((await readEntryPhoto('file:///cache/capture.jpg', 'plate')).detected, 'AB123CD');
  }
});

test('the native crop is readable as a grayscale PNG and is removed even on OCR failure', async () => {
  const saved = new Map();
  let fail = false;
  class CacheFile {
    constructor(uri) { this.uri = uri; }
    get exists() { return saved.has(this.uri); }
    async bytes() { return saved.get(this.uri); }
    async write(bytes) { saved.set(this.uri, bytes); }
    delete() { saved.delete(this.uri); }
  }
  const image = {
    width: 900, height: 1200, release() {},
    async saveAsync() {
      const data = new Uint8Array(336 * 140 * 4).fill(180);
      saved.set('cache:crop', encode({ width: 336, height: 140, data, channels: 4 }));
      return { uri: 'cache:crop' };
    },
  };
  const context = {
    crop: () => context, resize: () => context, release() {}, renderAsync: async () => image,
  };
  const { readPhotoText } = load('localPhotoReader', {
    'expo-file-system': { File: CacheFile },
    'expo-image-manipulator': { ImageManipulator: { manipulate: () => context }, SaveFormat: { PNG: 'png' } },
    'fast-png': { decode, encode },
    './photoProcessing': load('photoProcessing'),
    'expo-ocr-kit': {
      async recognizeText(uri) {
        const png = decode(saved.get(uri));
        assert.equal(png.channels, 1);
        if (fail) throw new Error('OCR failed');
        return { text: '007' };
      },
    },
  });
  assert.equal((await readPhotoText('cache:photo', 'key', 'frame')).text, '007');
  assert.equal(saved.size, 0);
  fail = true;
  await assert.rejects(readPhotoText('cache:photo', 'key', 'digits'), /OCR failed/);
  assert.equal(saved.size, 0);
});

test('the digits-only pass can suggest a key but cannot silently truncate an alphanumeric key', async () => {
  const calls = [];
  const { readEntryPhoto } = load('registerCamera', {
    'react-native': { Platform: { OS: 'web' } },
    './registerEnvironment': { registerStorageKey: (s) => s },
    './entryOcr': {
      extractPlate: () => null,
      readKeyTag: (text) => ({ detected: text || null }),
    },
    './localPhotoReader': {
      readPhotoText: async (_, kind, pass) => {
        calls.push([kind, pass]);
        return { text: pass === 'digits' ? '007' : '', confidence: 90 };
      },
    },
  });
  const result = await readEntryPhoto('local:photo', 'key');
  assert.deepEqual(calls, [['key', 'frame'], ['key', 'full'], ['key', 'digits']]);
  assert.deepEqual(result, { detected: null, suggestions: ['007'], failure: 'low-confidence' });
});

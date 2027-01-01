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

const vehicle = load('supabase/functions/_shared/vehicle-recognition-result');
const plate = load('supabase/functions/_shared/plate-recognition-result');
const parking = '10000000-0000-4000-8000-000000000001';
const first = { make: 'Renault', model: 'Clio', score: 0.93 };
const second = { make: 'Renault', model: 'Captur', score: 0.45 };
const car = (...predictions) => ({ vehicle: { props: { make_model: predictions } } });
const classify = (rows) => vehicle.classifyVehicleRecognitionResults(rows, 0.8);

test('MMC supports both response formats, one vehicle with multiple predictions and multiple vehicles', () => {
  assert.deepEqual(classify([car(second, first, first)]), {
    reason: 'recognized', confidence: 0.93, candidateCount: 2, makeModel: 'Renault', model: 'Clio',
  });
  assert.equal(classify([{ model_make: [first] }]).model, 'Clio');
  assert.equal(classify([{ model_make: first }]).makeModel, 'Renault');
  assert.equal(classify([car(first), car(first)]).reason, 'ambiguous');
  assert.equal(classify([car(first), { vehicle: {} }]).reason, 'ambiguous');
  assert.equal(classify([car(first), { plate: {} }]).model, 'Clio');
  assert.equal(classify([{ vehicle: { props: {} } }]).reason, 'model-unavailable');
  assert.equal(classify([{ plate: {} }]).reason, 'no-vehicle');
  assert.equal(classify([]).reason, 'no-vehicle');
  assert.equal(classify(undefined).reason, 'invalid-response');
  assert.equal(vehicle.vehicleConfidenceThreshold('0.92'), 0.92);
  for (const invalid of ['0', '2', 'NaN', '', undefined]) assert.equal(vehicle.vehicleConfidenceThreshold(invalid), 0.8);
});

test('close scores and weak matches require review and only return sanitized suggestions', () => {
  const close = classify([car({ ...second, score: 0.9 }, first)]);
  assert.equal(close.reason, 'low-confidence');
  assert.equal(close.model, null);
  assert.equal(close.suggestions[0].model, 'Clio');
  assert.deepEqual(classify([car(second)]).suggestions, [{ makeModel: 'Renault', model: 'Captur' }]);
  for (const bad of [{ score: 2 }, { score: NaN }, { make: 'Unknown' }, { make: 'X'.repeat(81) }]) {
    assert.equal(classify([car({ ...first, ...bad })]).makeModel, null);
  }
});

function edge({ response = { results: [car(first)] }, status = 200, allowed = true } = {}) {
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
    '../_shared/vehicle-recognition-result.ts': vehicle,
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

test('Edge sends vehicle detection config only for vehicles and logs no personal data', async () => {
  const { send, calls, logs } = edge();
  assert.equal((await (await send('vehicle')).json()).model, 'Clio');
  assert.equal(calls[0].body.get('mmc'), 'true');
  assert.deepEqual(JSON.parse(calls[0].body.get('config')), { detection_mode: 'vehicle' });
  assert.equal(calls[0].body.get('upload').name, 'vehicle.jpg');
  assert.equal(calls[0].body.has('parking_id'), false);
  assert.ok(calls[0].signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(logs[0]).sort(), ['elapsedMs', 'event', 'reason', 'status', 'task']);
  const legacy = edge({ response: { results: [{ plate: 'AB-123-CD', score: 0.9 }] } });
  assert.equal((await (await legacy.send()).json()).plate, 'AB123CD');
  assert.equal(legacy.calls[0].body.get('regions'), 'fr');
  assert.equal(legacy.calls[0].body.has('mmc'), false);
  assert.equal(legacy.calls[0].body.has('config'), false);
  assert.ok(!JSON.stringify(legacy.logs).includes('AB123CD'));
});

test('Edge enforces parking access before sending and never forwards a key, badge or logo', async () => {
  const denied = edge({ allowed: false });
  assert.equal((await denied.send('vehicle')).status, 403);
  for (const task of ['key', 'vehicle-badge', 'vehicle-logo']) assert.equal((await denied.send(task)).status, 400);
  assert.equal(denied.calls.length, 0);
  assert.equal((await edge({ status: 429 }).send('vehicle')).status, 429);
  assert.equal((await (await edge({ status: 403 }).send('vehicle')).json()).reason, 'provider-access');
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
      return { data: form.get('task') === 'vehicle' ? classify([car(first)]) : { plate: 'AB123CD' } };
    },
  };
  for (const OS of ['android', 'ios']) {
    const { readEntryPhoto } = load('registerCamera', {
      'expo-file-system': { File: Capture },
      'react-native': { Platform: { OS } },
      './registerEnvironment': { registerStorageKey: (s) => s },
      './entryOcr': { vehicleValue: (makeModel, model) => ({ makeModel, model }) },
      './cloudRegister': { cloudConfig: { parkingId: parking, client: { functions } } },
    }, { FormData: NativeForm });
    assert.equal((await readEntryPhoto('file:///cache/capture.jpg', 'vehicle')).detected.model, 'Clio');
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

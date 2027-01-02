import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';
import * as base64 from 'js-base64';

function load(name) {
  if (name === 'js-base64') return base64;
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

const { extractPlate, extractKeyNumber, readKeyTag, readVehicleBadge } = load('entryOcr');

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

test('key OCR isolates labels and does not guess a number from a plate or a different key', () => {
  for (const [tag, key] of [['N 007', '007'], ['N° 02', '02'], ['PARKO\n007', '007'],
    ['02\nPERFECT LINE', '02'], ['0 0 7', '007'], ['CLÉ : 012\n2025', '012'], ['KEY NO. A-01', 'A-01']]) {
    assert.equal(extractKeyNumber(tag), key, tag);
  }
  assert.deepEqual(readKeyTag('007\n009').suggestions, ['007', '009']);
  assert.deepEqual(readKeyTag('O07').suggestions, ['O07', '007']);
  for (const text of ['CLÉ : OUI', 'AB-123-CD', 'AB 123 CD', 'AB\n123\nCD', '007 009', 'O07', '']) assert.equal(extractKeyNumber(text), null);
  assert.equal(readKeyTag('8\n5\n23\n58').failure, 'no-key');
});

test('a badge is resolved against explicit lettering and then the selected make', () => {
  for (const [text, hint, makeModel, model] of [['PEUGEOT 208', 'Renault', 'Peugeot', '208'],
    ['208', 'Peugeot', 'Peugeot', '208'], ['C3', 'Citroën', 'Citroën', 'C3'], ['A 3', 'Audi', 'Audi', 'A3'],
    ['VW GOLF', '', 'Volkswagen', 'Golf'], ['MERCEDES', '', 'Mercedes-Benz', null],
    ['CITROEN', '', 'Citroën', null], ['MEGANE', '', 'Renault', 'Mégane'], ['FOCUS', 'Ford', 'Ford', 'Focus']]) {
    assert.deepEqual(readVehicleBadge(text, hint).detected, { makeModel, model }, text);
  }
  for (const text of ['A3', 'C3', '208', 'FOCUS', 'PEUGEOT RENAULT']) {
    assert.equal(readVehicleBadge(text).detected, null, text);
    assert.ok(readVehicleBadge(text).suggestions.length > 1, text);
  }
  assert.equal(readVehicleBadge('').failure, 'no-badge-text');
  assert.equal(readVehicleBadge('A3', 'Audi', true).detected, null);
  assert.deepEqual(readVehicleBadge('VW GOLF', '', true).detected, { makeModel: 'Volkswagen', model: null });
});

const { acceptPhotoValue, resolvePhoto } = load('entryPhotoForm');
const fields = { plate: 'AB123CD', details: { keyNumber: '007', makeModel: 'Peugeot', model: '208', aisle: 'A' } };

test('a new key or failed retake needs a decision and cannot silently validate a stale key', () => {
  for (const result of [{ detected: '276' }, readKeyTag(''), readKeyTag('007\n009')]) {
    const { fields: unchanged, photo } = resolvePhoto(fields, 'key', result, 'tmp', 2);
    assert.deepEqual(unchanged, fields);
    assert.equal(photo.needsConfirmation, true);
    assert.equal(photo.uri, null);
  }
  assert.equal(acceptPhotoValue(fields, 'key', '276').details.keyNumber, '276');
  assert.equal(resolvePhoto(fields, 'key', readKeyTag('007'), 'tmp', 1).photo.status, 'success');
  assert.equal(resolvePhoto(fields, 'plate', { detected: null, failure: 'timeout' }, 'tmp', 1).photo.uri, 'tmp');
});

test('logo and badge readings preserve a known model until a conflicting proposal is accepted', () => {
  const same = resolvePhoto(fields, 'vehicle-logo', readVehicleBadge('Peugeot'), 'tmp', 1);
  assert.deepEqual(same.fields, fields);
  assert.equal(same.photo.uri, null);
  for (const text of ['RENAULT', 'PEUGEOT 308']) {
    const result = resolvePhoto(fields, 'vehicle-badge', readVehicleBadge(text), 'tmp', 1);
    assert.deepEqual(result.fields, fields);
    assert.ok(result.photo.needsConfirmation);
    const accepted = acceptPhotoValue(fields, 'vehicle-badge', result.photo.suggestions[0]);
    assert.equal(accepted.details.model, text === 'RENAULT' ? '' : '308');
  }
});

const { enhanceContrast, keyMask, photoFrame } = load('photoProcessing');
const { readVehicleLogo, LOGO_SIZE } = load('vehicleLogo');

test('camera crop stays centred and bounded on portrait and landscape frames', () => {
  for (const [width, height] of [[1200, 1600], [1600, 1200], [1200, 1200]]) {
    for (const kind of ['key', 'vehicle-badge', 'vehicle-logo']) {
      const rect = photoFrame(width, height, kind);
      assert.ok(rect.originX >= 0 && rect.originY >= 0);
      assert.ok(Math.abs(2 * rect.originX + rect.width - width) <= 1);
      assert.ok(Math.abs(2 * rect.originY + rect.height - height) <= 1);
      if (kind === 'vehicle-logo') assert.equal(rect.width, rect.height);
    }
  }
  const gray = enhanceContrast(Uint8Array.of(70, 70, 70, 255, 154, 154, 154, 255), 4);
  assert.deepEqual([...gray], [1, 255]);
});

test('the key pass suppresses grain, masks adjacent text and pads the number', () => {
  const pixels = new Uint8Array(336 * 140).fill(210);
  for (let y = 10; y < 130; y++) {
    pixels.fill(40, y * 336, y * 336 + 32);
    pixels.fill(40, y * 336 + 161, y * 336 + 175);
  }
  pixels[50 * 336 + 70] = 0;
  const mask = keyMask(pixels, 336, 140);
  assert.equal(mask.height, 168);
  assert.equal(mask.data[64 * 336 + 164], 0);
  for (const index of [64 * 336 + 12, 64 * 336 + 70, 164]) assert.equal(mask.data[index], 255);
});

test('local visual matching recognises four rings without text and rejects a blank frame', () => {
  const pixels = new Uint8Array(LOGO_SIZE ** 2);
  assert.equal(readVehicleLogo(pixels).failure, 'no-logo');
  for (let y = 0; y < LOGO_SIZE; y++) {
    for (let x = 0; x < LOGO_SIZE; x++) {
      if ([24, 45, 66, 87].some((cx) => Math.abs(Math.hypot(x - cx, y - 56) - 13) <= 1.2)) {
        pixels[y * LOGO_SIZE + x] = 255;
      }
    }
  }
  const result = readVehicleLogo(pixels);
  assert.deepEqual(result.detected ?? result.suggestions?.[0], { makeModel: 'Audi', model: null });
});

test('recognition metrics contain only counts, timings and the photo category', () => {
  const { countPhotoRead, photoMetrics } = load('photoMetrics');
  countPhotoRead('key', { status: 'error', uri: 'sensitive', failure: 'timeout' }, 1600);
  countPhotoRead('key', { status: 'unreadable', suggestions: ['007'] }, 700);
  countPhotoRead('key', { status: 'success' }, 100);
  assert.deepEqual(photoMetrics(), [
    { subject: 'le numéro de clé', reads: 3, filled: 1, assisted: 1, failures: 1, ms: 2400, meanMs: 800 },
  ]);
});

import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

const source = readFileSync(new URL('../billing.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { billingDate, calculateStatement, calculateDailyFinance, calculateLifetimeFinance, calculateLifetimeDailyFinance, parseRate } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputText).toString('base64')
);

test('splits a stay across months and charges each movement or service only once', () => {
  const visit = {
    plate: 'AB123CD',
    entryAt: '2026-10-31T21:00:00',
    exitAt: '2026-11-02T10:00:00',
    billing: { services: [
      { id: '1', kind: 'photos', performedOn: '2026-10-31' },
      { id: '2', kind: 'inspection', performedOn: '2026-11-01' },
      { id: '3', kind: 'exterior', performedOn: '2026-11-01' },
      { id: '4', kind: 'full_wash', performedOn: '2026-11-02' },
    ] },
  };
  const asOf = Date.parse('2026-11-20T12:00');
  const october = calculateStatement([visit], '2026-10', asOf);
  const november = calculateStatement([visit], '2026-11', asOf, 170);
  assert.deepEqual(october.rows.map((row) => row.quantity), [1, 1, 0, 1, 0, 0, 0]);
  assert.deepEqual(november.rows.map((row) => row.quantity), [1, 0, 1, 0, 1, 1, 1]);
  assert.equal(october.total, 1799);
  assert.equal(november.total, 6870);
  assert.equal(calculateStatement([visit], '2026-11', asOf).total, null);
});

test('uses indivisible local days across a daylight saving change', () => {
  withTimeZone('Europe/Paris', () => {
    const visit = {
      plate: 'AB123CD',
      entryAt: '2026-10-24T22:30:00Z',
      exitAt: '2026-10-25T23:00:00Z',
      billing: { services: [] },
    };
    assert.equal(billingDate(visit.entryAt), '2026-10-25');
    assert.equal(billingDate(visit.exitAt), '2026-10-26');
    const asOf = Date.parse('2026-10-27T12:00Z');
    const statement = calculateStatement([visit, { ...visit, plate: 'CD456EF', billing: undefined }], '2026-10', asOf);
    assert.equal(statement.visits.length, 2);
    assert.equal(statement.total, 3398);
  });
});

function withTimeZone(zone, check) {
  const previous = process.env.TZ;
  process.env.TZ = zone;
  try {
    return check();
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
}

test('moves a UTC month boundary with the device time zone and preserves imported civil dates', () => {
  const visit = { plate: 'AB123CD', entryAt: '2026-11-01T00:30:00Z', exitAt: '2026-11-01T07:00:00Z' };
  const asOf = Date.parse('2026-11-01T08:00:00Z');
  withTimeZone('America/Los_Angeles', () => {
    const october = calculateStatement([visit], '2026-10', asOf);
    const november = calculateDailyFinance([visit], '2026-11', asOf, 199);
    assert.equal(october.visits[0].entryDay, '2026-10-31');
    assert.equal(october.visits[0].days, 1);
    assert.equal(november.days[0].exits, 1);
    assert.equal(november.days[0].stored, 0);
    assert.equal(billingDate('2026-10-31T23:00:00Z', false), '2026-11-01');
  });
  withTimeZone('Africa/Lome', () => {
    const november = calculateDailyFinance([visit], '2026-11', asOf);
    assert.equal(november.days[0].entries, 1);
    assert.equal(november.days[0].exits, 1);
    assert.equal(november.days[0].stored, 0);
  });
});

test('stays still present contribute only through the calculation date', () => {
  const visit = { plate: 'AB123CD', entryAt: '2026-10-01T15:00:00', exitAt: null, billing: { services: [] } };
  const asOf = Date.parse('2026-11-02T00:00');
  const statement = calculateStatement([visit], '2026-11', asOf, 199);
  assert.equal(statement.total, 398);
  assert.equal(statement.receipts, 0);
});

test('applies the monthly band to all storage and keeps the movement fees at each boundary', () => {
  const asOf = Date.parse('2026-11-03T00:00');
  const closed = { entryAt: '2026-11-01T10:00:00', exitAt: '2026-11-01T10:10:00' };
  for (const [entries, rate] of [[1, 199], [100, 199], [101, 170], [200, 170], [201, 170], [250, 170]]) {
    const visits = Array.from({ length: entries }, (_, index) => ({ ...closed, plate: `AA${index}` }));
    const statement = calculateStatement(visits, '2026-11', asOf);
    assert.equal(statement.receipts, entries);
    assert.equal(statement.rows[0].rate, rate);
    assert.equal(statement.rows[0].quantity, 0);
    assert.equal(statement.rows[1].quantity, entries);
    assert.equal(statement.rows[2].quantity, entries);
    assert.equal(statement.total, entries * (800 + 700));
    const withQuote = calculateStatement(visits, '2026-11', asOf, 125);
    assert.equal(withQuote.total, entries * (800 + 700));
  }
});

test('parses negotiated rates in integer euro cents', () => {
  assert.equal(parseRate('1,7'), 170);
  assert.equal(parseRate('1.99'), 199);
  assert.equal(parseRate('1,009'), null);
  assert.equal(parseRate('0'), null);
});

test('daily revenue and occupancy reconcile with the monthly statement', () => {
  const visits = [
    { plate: 'AB123CD', entryAt: '2026-10-31T18:00:00', exitAt: '2026-11-02T09:00:00',
      billing: { services: [{ id: '1', kind: 'photos', performedOn: '2026-11-02' }] } },
    { plate: 'AA123BB', entryAt: '2026-11-02T12:00:00', exitAt: null },
  ];
  const asOf = Date.parse('2026-11-03T08:00:00');
  const result = calculateDailyFinance(visits, '2026-11', asOf);
  const { days, statement } = result;
  assert.equal(result.storageRate, 199);
  assert.deepEqual(days.map(({ entries, exits, stored, present }) => [entries, exits, stored, present]), [
    [0, 0, 1, 1], [1, 1, 1, 1], [0, 0, 1, 1],
  ]);
  assert.deepEqual(days.map((day) => day.total), [199, 2499, 199]);
  assert.equal(days.at(-1).cumulative, statement.total);
  assert.equal(calculateDailyFinance(visits.slice(0, 1), '2026-11', asOf).days.at(-1).cumulative, null);
});

test('uses the parking timezone consistently across devices for same-day entry and exit', () => {
  const visit = {
    id: 'stay-1', plate: 'AB123CD', entryAt: '2026-11-01T00:30:00Z', exitAt: '2026-11-01T22:30:00Z',
    entryTimeKnown: true, exitTimeKnown: true, billingTimeZone: 'Europe/Paris',
  };
  const asOf = Date.parse('2026-11-03T12:00:00Z');
  const expected = withTimeZone('America/Los_Angeles', () => calculateDailyFinance(
    [visit], '2026-11', asOf, null, [], [], 'Europe/Paris',
  ));
  const otherDevice = withTimeZone('Pacific/Auckland', () => calculateDailyFinance(
    [visit], '2026-11', asOf, null, [], [], 'Europe/Paris',
  ));
  assert.deepEqual(otherDevice.days, expected.days);
  assert.equal(expected.statement.visits[0].entryDay, '2026-11-01');
  assert.equal(expected.statement.visits[0].exitDay, '2026-11-01');
  assert.equal(expected.days[0].entries, 1);
  assert.equal(expected.days[0].exits, 1);
  assert.equal(expected.days[0].stored, 0);
  assert.equal(expected.statement.total, 1500);
});

test('charges the exit day only when the vehicle remains present at the end of the parking day', () => {
  const visit = {
    id: 'stay-2', plate: 'AB123CD', entryAt: '2026-11-01T22:30:00Z', exitAt: '2026-11-02T23:30:00Z',
    entryTimeKnown: true, exitTimeKnown: true, billingTimeZone: 'Europe/Paris',
  };
  const asOf = Date.parse('2026-11-04T12:00:00Z');
  const { days, statement } = calculateDailyFinance([visit], '2026-11', asOf, null, [], [], 'Europe/Paris');
  assert.equal(statement.visits[0].entryDay, '2026-11-01');
  assert.equal(statement.visits[0].exitDay, '2026-11-03');
  assert.equal(statement.storageDays, 2);
  assert.deepEqual(days.slice(0, 3).map(({ date, stored, present }) => [date, stored, present]), [
    ['2026-11-01', 1, 1], ['2026-11-02', 1, 1], ['2026-11-03', 0, 0],
  ]);
});

test('attributes entry and exit to parking-local dates after midnight and corrected exit dates', () => {
  const visit = {
    id: 'stay-3', plate: 'AB123CD', entryAt: '2026-11-01T20:30:00Z', exitAt: '2026-11-01T21:30:00Z',
    entryTimeKnown: true, exitTimeKnown: true, billingTimeZone: 'Europe/Paris',
  };
  const corrected = { ...visit, exitAt: '2026-11-01T23:30:00Z' };
  const asOf = Date.parse('2026-11-04T12:00:00Z');
  const sameDay = calculateStatement([visit], '2026-11', asOf, null, [], [], 'Europe/Paris');
  const afterMidnight = calculateStatement([corrected], '2026-11', asOf, null, [], [], 'Europe/Paris');
  assert.equal(sameDay.visits[0].exitDay, '2026-11-01');
  assert.equal(sameDay.storageDays, 0);
  assert.equal(afterMidnight.visits[0].exitDay, '2026-11-02');
  assert.equal(afterMidnight.storageDays, 1);
  assert.equal(afterMidnight.total - sameDay.total, 199);
});

test('parking-local billing dates remain stable across daylight-saving transitions', () => {
  const spring = {
    plate: 'AB123CD', entryAt: '2026-03-28T23:30:00Z', exitAt: '2026-03-29T01:30:00Z',
    billingTimeZone: 'Europe/Paris',
  };
  const autumn = {
    plate: 'CD456EF', entryAt: '2026-10-24T22:30:00Z', exitAt: '2026-10-25T01:30:00Z',
    billingTimeZone: 'Europe/Paris',
  };
  withTimeZone('America/Los_Angeles', () => {
    assert.equal(billingDate(spring.entryAt, true, spring.billingTimeZone), '2026-03-29');
    assert.equal(billingDate(spring.exitAt, true, spring.billingTimeZone), '2026-03-29');
    assert.equal(billingDate(autumn.entryAt, true, autumn.billingTimeZone), '2026-10-25');
    assert.equal(billingDate(autumn.exitAt, true, autumn.billingTimeZone), '2026-10-25');
  });
});

test('applies exceptional daily storage corrections to the current parking-local baseline', () => {
  const visits = [
    { id: 'stay-4', plate: 'AB123CD', entryAt: '2026-11-01T08:00:00Z', exitAt: null, billingTimeZone: 'Europe/Paris' },
    { id: 'stay-5', plate: 'CD456EF', entryAt: '2026-11-01T09:00:00Z', exitAt: null, billingTimeZone: 'Europe/Paris' },
  ];
  const asOf = Date.parse('2026-11-01T12:00:00Z');
  const corrected = calculateDailyFinance(visits, '2026-11', asOf, null, [{
    serviceDate: '2026-11-01', rawBilledVehicles: 2, billedVehicles: 1, reason: 'Correction validée',
  }], [], 'Europe/Paris');
  assert.equal(corrected.days[0].present, 2);
  assert.equal(corrected.days[0].stored, 1);
  assert.equal(corrected.days[0].storageRevenue, 199);
  assert.equal(corrected.statement.storageDays, 1);
});

test('provides lifetime revenue details by movement, storage days, and service type', () => {
  const visit = {
    id: 'lifetime-1', plate: 'AB123CD', entryAt: '2026-11-01T08:00:00Z', exitAt: '2026-11-02T08:00:00Z',
    billingTimeZone: 'Europe/Paris',
    billing: { services: [
      { id: 'service-1', kind: 'photos', performedOn: '2026-11-01' },
      { id: 'service-2', kind: 'full_wash', performedOn: '2026-11-02' },
    ] },
  };
  const lifetime = calculateLifetimeFinance([visit], Date.parse('2026-11-03T12:00:00Z'), [], [], {}, 'Europe/Paris');
  assert.equal(lifetime.entries, 1);
  assert.equal(lifetime.exits, 1);
  assert.equal(lifetime.storageDays, 1);
  assert.equal(lifetime.storageRevenue, 199);
  assert.equal(lifetime.entryRevenue, 800);
  assert.equal(lifetime.exitRevenue, 700);
  assert.equal(lifetime.servicesRevenue, 4300);
  assert.equal(lifetime.total, 5999);
  assert.deepEqual(lifetime.serviceBreakdown.filter((service) => service.quantity > 0).map(({ kind, quantity, revenue }) => [kind, quantity, revenue]), [
    ['photos', 1, 800], ['full_wash', 1, 3500],
  ]);
});

test('builds a daily lifetime report from the first entry with a continuous cross-month cumulative total', () => {
  const visits = [
    { id: 'lifetime-day-1', plate: 'AB123CD', entryAt: '2026-11-20T08:00:00Z', exitAt: '2026-11-21T08:00:00Z', billingTimeZone: 'Europe/Paris' },
    { id: 'lifetime-day-2', plate: 'CD456EF', entryAt: '2026-12-01T08:00:00Z', exitAt: null, billingTimeZone: 'Europe/Paris' },
  ];
  const report = calculateLifetimeDailyFinance(visits, Date.parse('2026-12-02T20:00:00Z'), [], [], {}, 'Europe/Paris');
  assert.equal(report.lifetime.fromDate, '2026-11-20');
  assert.deepEqual(report.days.slice(0, 4).map(({ date, total, cumulative }) => [date, total, cumulative]), [
    ['2026-11-20', 999, 999], ['2026-11-21', 700, 1699], ['2026-11-22', 0, 1699], ['2026-11-23', 0, 1699],
  ]);
  assert.deepEqual(report.days.slice(-2).map(({ date, storageRevenue, cumulative }) => [date, storageRevenue, cumulative]), [
    ['2026-12-01', 199, 2698], ['2026-12-02', 199, 2897],
  ]);
  assert.equal(report.days.length, 13);
});

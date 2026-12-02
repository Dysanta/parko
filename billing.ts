export const PROVIDER = 'PERFECT PARK';

export const SERVICES = {
  photos: { label: 'Photos détaillées', cents: 800 },
  inspection: { label: 'Contrôle visuel spécifique', cents: 1000 },
  exterior: { label: 'Lavage extérieur simple', cents: 1500 },
  full_wash: { label: 'Lavage intérieur et extérieur', cents: 3500 },
};

export type ServiceKind = keyof typeof SERVICES;
export type VisitService = { id: string; kind: ServiceKind; performedOn: string };
export type VisitBilling = { services: VisitService[] };
export type DailyStorageOverride = {
  serviceDate: string;
  rawBilledVehicles: number;
  billedVehicles: number;
  reason: string;
  recordedAt?: string;
  waivedVisitId?: string | null;
};
export type VisitBillingOverride = {
  visitId: string;
  waiveEntryFee: boolean;
  reason: string;
};

export const STORAGE_DAY_LABEL = 'Le stockage de chaque journée est facturé selon le nombre de véhicules présents en fin de journée.';
export const ENTRY_FEE = 800;
export const EXIT_FEE = 700;

type BillableVisit = {
  id?: string;
  plate: string;
  entryAt: string;
  exitAt: string | null;
  entryTimeKnown?: boolean;
  exitTimeKnown?: boolean;
  billingTimeZone?: string | null;
  billing?: VisitBilling;
};

// The historical spreadsheet imported date-only rows as midnight in Paris.
const importedDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Paris',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const euro = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const dayMs = 86_400_000;

export function billingDate(value: number | string, timeKnown = true, timeZone?: string | null) {
  const date = new Date(value);
  if (!timeKnown) {
    const [day, month, year] = importedDate.format(date).split('/');
    return `${year}-${month}-${day}`;
  }
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
    const valueFor = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${valueFor('year')}-${valueFor('month')}-${valueFor('day')}`;
  }
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function validBillingDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function formatEuros(cents: number) {
  return euro.format(cents / 100);
}

export function parseRate(value: string) {
  const match = /^(\d{1,6})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

function dayIndex(date: string) {
  return Date.parse(date) / dayMs;
}

export function calculateStatement(
  vehicles: BillableVisit[],
  month: string,
  asOf: number,
  negotiatedRate: number | null = null,
  storageOverrides: DailyStorageOverride[] = [],
  visitOverrides: VisitBillingOverride[] = [],
  billingTimeZone?: string | null,
) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('Choisis un mois de facturation valide.');
  }
  const first = `${month}-01`;
  const nextMonth = new Date(first);
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const start = dayIndex(first);
  const end = nextMonth.getTime() / dayMs;
  const today = billingDate(asOf, true, billingTimeZone);
  const inMonth = (date: string) => date.startsWith(`${month}-`);
  const storageWaivers = new Map(storageOverrides
    .filter((override) => override.waivedVisitId)
    .map((override) => [override.waivedVisitId as string, override.serviceDate]));

  const visits = vehicles.flatMap((visit) => {
    const entered = Date.parse(visit.entryAt);
    if (entered > asOf) return [];
    const exited = visit.exitAt ? Date.parse(visit.exitAt) : null;
    const completed = exited !== null && exited <= asOf;
    const entryDay = billingDate(entered, visit.entryTimeKnown, visit.billingTimeZone);
    const exitDay = completed ? billingDate(exited, visit.exitTimeKnown, visit.billingTimeZone) : null;
    let endOfPresence = dayIndex(today) + 1;
    if (completed && exitDay) {
      // Storage is billed only for days when the vehicle is still present at
      // the end of the local calendar day. The exit date is therefore excluded.
      endOfPresence = Math.max(dayIndex(entryDay), dayIndex(exitDay));
    }
    const storageStart = Math.max(start, dayIndex(entryDay));
    const storageEnd = Math.min(end, endOfPresence);
    const rawDays = Math.max(0, storageEnd - storageStart);
    const waivedStorageDate = visit.id ? storageWaivers.get(visit.id) ?? null : null;
    const waivedStorageIndex = waivedStorageDate ? dayIndex(waivedStorageDate) : null;
    const days = Math.max(0, rawDays - (waivedStorageIndex !== null
      && waivedStorageIndex >= storageStart && waivedStorageIndex < storageEnd ? 1 : 0));
    const received = inMonth(entryDay) ? 1 : 0;
    const released = exitDay && inMonth(exitDay) ? 1 : 0;
    const services = (visit.billing?.services ?? []).filter(
      ({ performedOn }) => inMonth(performedOn) && performedOn <= today,
    );
    const visitOverride = visitOverrides.find((override) => override.visitId === visit.id && override.waiveEntryFee);
    if (!days && !received && !released && !services.length) return [];

    return [{
      plate: visit.plate, entryDay, exitDay, days, received, released, services, storageStart, storageEnd,
      waivedEntryFee: Boolean(visitOverride),
      waivedStorageDate,
      billingTimeZone: visit.billingTimeZone ?? null,
      adjustmentReason: visitOverride?.reason ?? null,
      servicesAndMovements: (received && !visitOverride ? ENTRY_FEE : 0) + released * EXIT_FEE
        + services.reduce((sum, service) => sum + SERVICES[service.kind].cents, 0),
    }];
  });

  const total = (key: 'days' | 'received' | 'released') => visits.reduce((sum, visit) => sum + visit[key], 0);
  const receipts = total('received');
  const rawStorageDays = total('days');
  const applicableOverrides = storageOverrides.filter(({ serviceDate, billedVehicles, rawBilledVehicles }) =>
    serviceDate.startsWith(`${month}-`) && serviceDate <= today
      && Number.isSafeInteger(billedVehicles) && billedVehicles >= 0
      && Number.isSafeInteger(rawBilledVehicles) && rawBilledVehicles >= 0,
  );
  const storageAdjustment = applicableOverrides.filter((override) => !override.waivedVisitId).reduce((sum, override) => {
    const dateIndex = dayIndex(override.serviceDate);
    const currentRawCount = visits.reduce((count, visit) => count + (
      dateIndex >= visit.storageStart && dateIndex < visit.storageEnd && visit.waivedStorageDate !== override.serviceDate
        ? 1 : 0
    ), 0);
    // Use the newly calculated baseline. Stored raw counts in older overrides
    // may reflect the former rule that billed vehicles on their exit date.
    return sum + override.billedVehicles - currentRawCount;
  }, 0);
  const days = Math.max(0, rawStorageDays + storageAdjustment);
  const releases = total('released');
  const billableEntries = visits.reduce((sum, visit) => sum + (visit.received && !visit.waivedEntryFee ? 1 : 0), 0);
  const agreedRate = negotiatedRate !== null && Number.isSafeInteger(negotiatedRate) && negotiatedRate > 0
    ? negotiatedRate : null;
  const rate = receipts === 0 ? agreedRate : receipts <= 100 ? 199 : 170;
  const needsRate = days > 0 && rate === null;
  const rows = [
    { label: 'Stockage', quantity: days, unit: 'jour-véhicule', rate },
    { label: 'Réception et rangement', quantity: billableEntries, unit: 'entrée facturable', rate: ENTRY_FEE },
    { label: 'Sortie et mise à disposition', quantity: releases, unit: 'sortie', rate: EXIT_FEE },
    ...Object.entries(SERVICES).map(([kind, service]) => ({
      label: service.label,
      quantity: visits.reduce((sum, visit) => sum + visit.services.filter((item) => item.kind === kind).length, 0),
      unit: 'prestation',
      rate: service.cents,
    })),
  ];
  return {
    month, asOf, rows, receipts, releases, storageDays: days, storageRate: rate, needsRate,
    storageOverrides: applicableOverrides,
    visits: visits.map(({ servicesAndMovements, ...visit }) => ({
      ...visit,
      cents: visit.days && rate === null ? null : servicesAndMovements + visit.days * (rate ?? 0),
    })),
    total: needsRate ? null : rows.reduce((sum, row) => sum + row.quantity * (row.rate ?? 0), 0),
  };
}

export type Statement = ReturnType<typeof calculateStatement>;

export function calculateLifetimeFinance(
  vehicles: BillableVisit[],
  asOf: number,
  storageOverrides: DailyStorageOverride[] = [],
  visitOverrides: VisitBillingOverride[] = [],
  negotiatedRates: Record<string, number | null> = {},
  billingTimeZone?: string | null,
) {
  const today = billingDate(asOf, true, billingTimeZone);
  const firstDate = vehicles
    .filter((visit) => Date.parse(visit.entryAt) <= asOf)
    .map((visit) => billingDate(visit.entryAt, visit.entryTimeKnown, visit.billingTimeZone))
    .sort()[0] ?? null;
  const serviceBreakdown = Object.entries(SERVICES).map(([kind, service]) => ({
    kind: kind as ServiceKind,
    label: service.label,
    quantity: 0,
    rate: service.cents,
    revenue: 0,
  }));
  if (!firstDate) {
    return {
      fromDate: null, throughDate: today, total: 0, entries: 0, exits: 0, storageDays: 0,
      entryRevenue: 0, exitRevenue: 0, storageRevenue: 0, servicesRevenue: 0, serviceBreakdown, unpricedMonths: [],
    };
  }

  let cursor = new Date(`${firstDate.slice(0, 7)}-01T00:00:00Z`);
  const lastMonth = today.slice(0, 7);
  let total = 0;
  let entries = 0;
  let exits = 0;
  let storageDays = 0;
  let entryRevenue = 0;
  let exitRevenue = 0;
  let storageRevenue = 0;
  let servicesRevenue = 0;
  const unpricedMonths: string[] = [];

  while (cursor.toISOString().slice(0, 7) <= lastMonth) {
    const month = cursor.toISOString().slice(0, 7);
    const statement = calculateStatement(
      vehicles, month, asOf, negotiatedRates[month] ?? null, storageOverrides, visitOverrides, billingTimeZone,
    );
    const [storage, entry, exit, ...services] = statement.rows;
    entries += statement.receipts;
    exits += statement.releases;
    storageDays += statement.storageDays;
    entryRevenue += entry.quantity * (entry.rate ?? 0);
    exitRevenue += exit.quantity * (exit.rate ?? 0);
    servicesRevenue += services.reduce((sum, row) => sum + row.quantity * (row.rate ?? 0), 0);
    services.forEach((row, index) => {
      const service = serviceBreakdown[index];
      if (!service) return;
      service.quantity += row.quantity;
      service.revenue += row.quantity * (row.rate ?? 0);
    });
    if (statement.needsRate || storage.rate === null) {
      if (statement.storageDays > 0) unpricedMonths.push(month);
    } else {
      storageRevenue += storage.quantity * storage.rate;
    }
    total += statement.total ?? 0;
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  return {
    fromDate: firstDate, throughDate: today, total: unpricedMonths.length ? null : total,
    entries, exits, storageDays, entryRevenue, exitRevenue, storageRevenue, servicesRevenue, serviceBreakdown, unpricedMonths,
  };
}

export function calculateLifetimeDailyFinance(
  vehicles: BillableVisit[],
  asOf: number,
  storageOverrides: DailyStorageOverride[] = [],
  visitOverrides: VisitBillingOverride[] = [],
  negotiatedRates: Record<string, number | null> = {},
  billingTimeZone?: string | null,
) {
  const lifetime = calculateLifetimeFinance(
    vehicles, asOf, storageOverrides, visitOverrides, negotiatedRates, billingTimeZone,
  );
  if (!lifetime.fromDate) return { lifetime, days: [] as ReturnType<typeof calculateDailyFinance>['days'] };

  const lastMonth = lifetime.throughDate.slice(0, 7);
  const days: ReturnType<typeof calculateDailyFinance>['days'] = [];
  let cursor = new Date(`${lifetime.fromDate.slice(0, 7)}-01T00:00:00Z`);
  let cumulative: number | null = 0;
  while (cursor.toISOString().slice(0, 7) <= lastMonth) {
    const month = cursor.toISOString().slice(0, 7);
    const report = calculateDailyFinance(
      vehicles, month, asOf, negotiatedRates[month] ?? null, storageOverrides, visitOverrides, billingTimeZone,
    );
    for (const day of report.days) {
      if (day.date < lifetime.fromDate) continue;
      cumulative = cumulative === null || day.total === null ? null : cumulative + day.total;
      days.push({ ...day, cumulative });
    }
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return { lifetime, days };
}

export function calculateDailyFinance(
  vehicles: BillableVisit[], month: string, asOf: number, rate?: number | null,
  storageOverrides: DailyStorageOverride[] = [], visitOverrides: VisitBillingOverride[] = [],
  billingTimeZone?: string | null,
) {
  const statement = calculateStatement(vehicles, month, asOf, rate, storageOverrides, visitOverrides, billingTimeZone);
  const today = billingDate(asOf, true, billingTimeZone);
  const first = dayIndex(`${month}-01`);
  const storageRate = statement.storageRate;
  const days = [];
  let cumulative: number | null = 0;
  for (let index = first; ; index += 1) {
    const date = new Date(index * dayMs).toISOString().slice(0, 10);
    if (!date.startsWith(`${month}-`) || date > today) break;
    let entries = 0;
    let billableEntries = 0;
    let exits = 0;
    let rawStored = 0;
    let present = 0;
    let services = 0;
    for (const visit of statement.visits) {
      if (visit.entryDay === date) {
        entries += 1;
        if (!visit.waivedEntryFee) billableEntries += 1;
      }
      if (visit.exitDay === date) exits += 1;
      if (index >= visit.storageStart && index < visit.storageEnd && visit.waivedStorageDate !== date) rawStored += 1;
      if (visit.entryDay <= date && (visit.exitDay === null || visit.exitDay > date)) present += 1;
      for (const service of visit.services) {
        if (service.performedOn === date) services += SERVICES[service.kind].cents;
      }
    }
    const stored = storageOverrides.find((override) => override.serviceDate === date)?.billedVehicles ?? rawStored;
    const entryRevenue = billableEntries * ENTRY_FEE;
    const exitRevenue = exits * EXIT_FEE;
    const storageRevenue = storageRate === null && stored ? null : stored * (storageRate ?? 0);
    const total = storageRevenue === null ? null : entryRevenue + exitRevenue + storageRevenue + services;
    cumulative = cumulative === null || total === null ? null : cumulative + total;
    days.push({ date, entries, exits, stored, present, entryRevenue, exitRevenue, storageRevenue, services, total, cumulative });
  }
  return { days, storageRate, statement };
}

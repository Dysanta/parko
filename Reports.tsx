import { ActivityTextInput as TextInput } from './sessionActivity';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { billingDate, calculateDailyFinance, calculateLifetimeDailyFinance, formatEuros, parseRate, STORAGE_DAY_LABEL, validBillingDate, type DailyStorageOverride, type VisitBillingOverride } from './billing';
import { exportReportCsv, exportReportPdf } from './billingDocument';
import { readCloudReports, type CloudRegister, type ReportsSnapshot, type Vehicle } from './cloudRegister';
import { filterVehicleReport, reportDateTime, vehicleReportRow, VEHICLE_COLUMNS, VEHICLE_REPORT_FIELDS, type ReportStatus } from './reportData';
import { COLORS } from './theme';

type ReportKind = 'vehicles' | 'finance';
type ReportData = { vehicles: Vehicle[]; asOf: number; billingTimeZone?: string | null };
const financeColumns = [
  'Date', 'Entrées', 'Sorties', 'Véhicules facturés (présents fin de jour)', 'CA entrées HT', 'CA sorties HT',
  'CA stockage HT', 'CA prestations HT', 'CA total jour HT', 'CA cumulé du mois HT', 'Présents fin de jour',
];

function Button({ title, onPress, disabled = false, selected = false }: {
  title: string; onPress: () => void; disabled?: boolean; selected?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected, disabled }} disabled={disabled}
      onPress={onPress} style={[styles.button, selected && styles.selected, disabled && styles.disabled]}>
      <Text style={styles.buttonText}>{title}</Text>
    </Pressable>
  );
}

function ExportButtons({ title, subtitle, filename, columns, getRows, disabled = false }: {
  title: string; subtitle: string; filename: string; columns: readonly string[];
  getRows: (kind: 'csv' | 'pdf') => (string | number)[][]; disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(kind: 'csv' | 'pdf') {
    setBusy(true);
    setError(null);
    try {
      const rows = getRows(kind);
      if (kind === 'csv') await exportReportCsv(filename, columns, rows);
      else await exportReportPdf(title, subtitle, columns, rows);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Export impossible.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <View style={styles.actions}>
        <Button title="Exporter le CSV" disabled={disabled || busy} onPress={() => void save('csv')} selected />
        <Button title="Imprimer / PDF" disabled={disabled || busy} onPress={() => void save('pdf')} />
      </View>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </>
  );
}

function VehicleReport({ vehicles, asOf, billingTimeZone }: ReportData) {
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<ReportStatus>('all');
  const [limit, setLimit] = useState(25);
  const today = billingDate(asOf, true, billingTimeZone);
  const validPeriod = (!start || validBillingDate(start) && start <= today) && (!end || validBillingDate(end) && end <= today)
    && (!start || !end || start <= end);
  const matches = validPeriod ? filterVehicleReport(vehicles, start, end, status, search) : [];
  const inPeriod = (day: string) => (!start || day >= start) && (!end || day <= end);
  const entries = matches.filter((visit) => inPeriod(billingDate(visit.entryAt, visit.entryTimeKnown, visit.billingTimeZone))).length;
  const exits = matches.filter((visit) => visit.exitAt && inPeriod(billingDate(visit.exitAt, visit.exitTimeKnown, visit.billingTimeZone))).length;
  const statusLabels: [ReportStatus, string][] = [['all', 'Tous'], ['active', 'Présents'], ['history', 'Sortis']];
  const context = `Généré le ${reportDateTime(new Date(asOf).toISOString(), true, billingTimeZone)} · ${matches.length} séjour(s) · ${entries} entrée(s), ${exits} sortie(s)`;
  const period = start || end ? `Période de présence ${start || '—'} au ${end || '—'}` : 'Toutes les dates';

  return (
    <View style={styles.section}>
      <View style={styles.headerCard}>
        <Text accessibilityRole="header" style={styles.title}>Rapport des véhicules</Text>
        <Text style={styles.description}>Une ligne par séjour. Laisse les dates vides pour inclure tout le registre.</Text>
      </View>
      <View style={styles.actions}>
        <View style={styles.field}>
          <Text style={styles.label}>Du</Text>
          <TextInput accessibilityLabel="Début de la période" value={start} onChangeText={(value) => { setStart(value); setLimit(25); }}
            placeholder="AAAA-MM-JJ" maxLength={10} style={styles.input} />
        </View>
        <View style={styles.field}>
          <Text style={styles.label}>Au</Text>
          <TextInput accessibilityLabel="Fin de la période" value={end} onChangeText={(value) => { setEnd(value); setLimit(25); }}
            placeholder="AAAA-MM-JJ" maxLength={10} style={styles.input} />
        </View>
      </View>
      {!validPeriod && <Text style={styles.error}>Vérifie le format AAAA-MM-JJ, l’ordre et les dates futures.</Text>}
      <TextInput accessibilityLabel="Rechercher dans le rapport" placeholder="Plaque, clé, allée, modèle ou bon"
        value={search} onChangeText={(value) => { setSearch(value); setLimit(25); }} style={styles.input} />
      <View style={styles.actions}>
        {statusLabels.map(([value, label]) => (
          <Button key={value} title={label} selected={status === value} onPress={() => { setStatus(value); setLimit(25); }} />
        ))}
      </View>
      {validPeriod && (
        <>
          <Text style={styles.highlight}>{matches.length} séjour(s) · {entries} entrée(s) · {exits} sortie(s)</Text>
          <ExportButtons title="Rapport des véhicules" subtitle={`${context} · ${period}`}
            filename="parko-rapport-vehicules.csv" columns={VEHICLE_COLUMNS}
            disabled={!matches.length} getRows={() => matches.map((visit) => {
              const row = vehicleReportRow(visit, asOf);
              return VEHICLE_REPORT_FIELDS.map(({ key }) => row[key]);
            })} />
          {matches.length === 0 && <Text style={styles.description}>Aucun séjour ne correspond aux filtres.</Text>}
          {matches.slice(0, limit).map((visit) => {
            const row = vehicleReportRow(visit, asOf);
            return (
              <View key={visit.id} style={styles.card}>
                <Text style={styles.label}>{row.plate} · {row.status}</Text>
                {VEHICLE_REPORT_FIELDS.map(({ key, label }) => key !== 'plate' && row[key]
                  ? <Text key={key} style={styles.description}>{label} · {row[key]}</Text> : null)}
              </View>
            );
          })}
          {matches.length > limit && <Button title="Afficher plus de séjours" onPress={() => setLimit((value) => value + 25)} />}
        </>
      )}
    </View>
  );
}

function FinanceReport({ vehicles, asOf, billingTimeZone, storageOverrides, visitOverrides }: ReportData & {
  storageOverrides: DailyStorageOverride[]; visitOverrides: VisitBillingOverride[];
}) {
  const { width } = useWindowDimensions();
  const today = billingDate(asOf, true, billingTimeZone);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [financeView, setFinanceView] = useState<'month' | 'lifetime'>('month');
  const [negotiatedRates, setNegotiatedRates] = useState<Record<string, string>>({});
  const requestedRate = negotiatedRates[month] ?? '';
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= today.slice(0, 7);
  const finance = validMonth ? calculateDailyFinance(vehicles, month, asOf, parseRate(requestedRate), storageOverrides, visitOverrides, billingTimeZone) : null;
  const lifetimeReport = calculateLifetimeDailyFinance(
    vehicles, asOf, storageOverrides, visitOverrides,
    Object.fromEntries(Object.entries(negotiatedRates).map(([key, value]) => [key, parseRate(value)])),
    billingTimeZone,
  );
  const lifetime = lifetimeReport.lifetime;
  const money = (value: number | null) => value === null ? 'Tarif à définir' : formatEuros(value);
  const csvMoney = (value: number | null) => value === null ? '' : (value / 100).toFixed(2).replace('.', ',');
  const createRows = (days: typeof lifetimeReport.days, format: (value: number | null) => string) => days.map((day) => [
    day.date, day.entries, day.exits, day.stored, format(day.entryRevenue), format(day.exitRevenue),
    format(day.storageRevenue), format(day.services), format(day.total), format(day.cumulative), day.present,
  ]);
  const rows = createRows(finance?.days ?? [], money);
  const lifetimeRows = createRows(lifetimeReport.days, money);
  const lifetimeCsvRows = createRows(lifetimeReport.days, csvMoney);
  const renderDailyTable = (days: typeof lifetimeReport.days, tableRows: (string | number)[][], cumulativeLabel: string, accessibilityLabel: string) => (
    width >= 760 ? (
      <ScrollView horizontal accessibilityLabel={accessibilityLabel}>
        <View style={styles.table}>
          <View style={styles.tableHeader}>
            {financeColumns.map((label) => <Text key={label} style={[styles.tableCell, styles.label]}>{label}</Text>)}
          </View>
          {tableRows.map(([date, ...values]) => (
            <View key={date} style={styles.tableRow}>
              <Text style={[styles.tableCell, styles.label]}>{date}</Text>
              {values.map((value, index) => <Text key={financeColumns[index + 1]} style={styles.tableCell}>{value}</Text>)}
            </View>
          ))}
        </View>
      </ScrollView>
    ) : [...days].reverse().map((day) => (
      <View key={day.date} style={styles.card}>
        <Text style={styles.label}>{day.date} · {money(day.total)} HT</Text>
        <Text style={styles.description}>{day.entries} entrée(s) · {day.exits} sortie(s) · stockage facturé pour {day.stored} véhicule(s) présent(s) en fin de journée</Text>
        <Text style={styles.description}>Entrées {money(day.entryRevenue)} · Sorties {money(day.exitRevenue)}</Text>
        <Text style={styles.description}>Stockage {money(day.storageRevenue)} · Prestations {money(day.services)}</Text>
        <Text style={styles.label}>{cumulativeLabel} · {money(day.cumulative)} HT</Text>
      </View>
    ))
  );

  return (
    <View style={styles.section}>
      <View style={styles.headerCard}>
        <Text accessibilityRole="header" style={styles.title}>Suivi financier</Text>
        <Text style={styles.description}>{STORAGE_DAY_LABEL} Les montants sont hors taxes.</Text>
      </View>
      <View style={styles.summary}>
        <Text style={styles.highlight}>CA cumulé depuis la première entrée · {money(lifetime.total)}</Text>
        <Text style={styles.description}>
          {lifetime.fromDate ? `Du ${lifetime.fromDate} au ${lifetime.throughDate}` : 'Aucun véhicule enregistré'} · {lifetime.entries} entrée(s) · {lifetime.exits} sortie(s)
        </Text>
        <View style={styles.row}>
          <View style={styles.rowLabel}>
            <Text style={styles.label}>Stockage</Text>
            <Text style={styles.description}>{lifetime.storageDays} jours-véhicules · tarif appliqué selon le palier de chaque mois</Text>
          </View>
          <Text style={styles.rowAmount}>{lifetime.unpricedMonths.length ? 'Tarif à définir' : formatEuros(lifetime.storageRevenue)}</Text>
        </View>
        <View style={styles.row}>
          <View style={styles.rowLabel}>
            <Text style={styles.label}>Réception et rangement</Text>
            <Text style={styles.description}>{lifetime.entries} entrée(s) · 8,00 € HT / entrée</Text>
          </View>
          <Text style={styles.rowAmount}>{formatEuros(lifetime.entryRevenue)}</Text>
        </View>
        <View style={styles.row}>
          <View style={styles.rowLabel}>
            <Text style={styles.label}>Sortie et mise à disposition</Text>
            <Text style={styles.description}>{lifetime.exits} sortie(s) · 7,00 € HT / sortie</Text>
          </View>
          <Text style={styles.rowAmount}>{formatEuros(lifetime.exitRevenue)}</Text>
        </View>
        {lifetime.serviceBreakdown.filter((service) => service.quantity > 0).map((service) => (
          <View key={service.kind} style={styles.row}>
            <View style={styles.rowLabel}>
              <Text style={styles.label}>{service.label}</Text>
              <Text style={styles.description}>{service.quantity} prestation(s) · {formatEuros(service.rate)} HT / prestation</Text>
            </View>
            <Text style={styles.rowAmount}>{formatEuros(service.revenue)}</Text>
          </View>
        ))}
        {lifetime.unpricedMonths.map((unpricedMonth) => (
          <View key={unpricedMonth} style={styles.field}>
            <Text style={styles.label}>Tarif de stockage convenu pour {unpricedMonth} (mois sans entrée)</Text>
            <TextInput accessibilityLabel={`Tarif de stockage convenu pour ${unpricedMonth}`} keyboardType="decimal-pad"
              placeholder="Ex. 1,70" value={negotiatedRates[unpricedMonth] ?? ''}
              onChangeText={(value) => setNegotiatedRates((current) => ({ ...current, [unpricedMonth]: value }))}
              style={styles.input} />
          </View>
        ))}
      </View>
      <View style={styles.actions}>
        <Button title="CA du mois" selected={financeView === 'month'} onPress={() => setFinanceView('month')} />
        <Button title="Détail depuis la première entrée" selected={financeView === 'lifetime'} onPress={() => setFinanceView('lifetime')} />
      </View>
      {financeView === 'month' && (
        <>
          <Text style={styles.label}>Mois</Text>
          <TextInput accessibilityLabel="Mois du suivi financier" value={month} onChangeText={setMonth}
            placeholder="AAAA-MM" maxLength={7} style={styles.input} />
          {!validMonth && <Text style={styles.error}>Saisis un mois en cours ou passé, au format AAAA-MM.</Text>}
          {finance && (
            <>
              <View style={styles.summary}>
                <Text style={styles.highlight}>CA du mois · {money(finance.statement.total)}</Text>
                <Text style={styles.description}>
                  {finance.statement.receipts} entrées · {finance.statement.releases} sorties · {finance.statement.storageDays} jours-véhicules
                </Text>
                {finance.storageRate !== null && (
                  <Text style={styles.description}>Stockage · {formatEuros(finance.storageRate)} HT par véhicule et par jour</Text>
                )}
              </View>
              {finance.statement.visits.filter((visit) => visit.waivedEntryFee).map((visit) => (
                <Text key={`${visit.plate}-${visit.entryDay}`} style={styles.description}>
                  Entrée exonérée · {visit.plate} · {visit.entryDay} · {visit.adjustmentReason}
                </Text>
              ))}
              <ExportButtons title={`Suivi financier · ${month}`}
                subtitle={`CA du mois HT · ${money(finance.statement.total)} · arrêté au ${today}`}
                filename={`parko-suivi-financier-${month}.csv`} columns={financeColumns}
                getRows={(kind) => kind === 'csv' ? createRows(finance.days, csvMoney) : rows} disabled={!rows.length || finance.statement.needsRate} />
              {renderDailyTable(finance.days, rows, 'Cumul du mois', 'Tableau du suivi financier')}
            </>
          )}
        </>
      )}
      {financeView === 'lifetime' && (
        <>
          <View style={styles.headerCard}>
            <Text style={styles.label}>Détail quotidien du CA cumulé</Text>
            <Text style={styles.description}>
              {lifetime.fromDate ? `Du ${lifetime.fromDate} au ${lifetime.throughDate}` : 'Aucune entrée à afficher'} · cumul depuis la première entrée
            </Text>
          </View>
          <ExportButtons title="Détail du CA cumulé PARKO"
            subtitle={`Du ${lifetime.fromDate ?? '—'} au ${lifetime.throughDate} · total HT ${money(lifetime.total)}`}
            filename="parko-ca-cumule-depuis-premiere-entree.csv" columns={financeColumns}
            getRows={(kind) => kind === 'csv' ? lifetimeCsvRows : lifetimeRows}
            disabled={!lifetimeRows.length || lifetime.unpricedMonths.length > 0} />
          {lifetimeRows.length
            ? renderDailyTable(lifetimeReport.days, lifetimeRows, 'Cumul depuis la première entrée', 'Tableau du CA cumulé depuis la première entrée')
            : <Text style={styles.description}>Aucune donnée financière à afficher.</Text>}
        </>
      )}
    </View>
  );
}

export function Reports({ kind, cloud, vehicles, asOf, billingTimeZone, localError, storageOverrides = [], visitOverrides = [] }: {
  kind: ReportKind; cloud?: CloudRegister; vehicles: Vehicle[]; asOf: number; localError: string | null;
  billingTimeZone?: string | null;
  storageOverrides?: DailyStorageOverride[];
  visitOverrides?: VisitBillingOverride[];
}) {
  const [remote, setRemote] = useState<ReportsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  useEffect(() => {
    if (!cloud) return;
    const controller = new AbortController();
    void readCloudReports(cloud, controller.signal).then((snapshot) => {
      if (!controller.signal.aborted) setRemote(snapshot);
    }).catch((problem: unknown) => {
      if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : 'Chargement impossible.');
    }).finally(() => {
      if (!controller.signal.aborted) setRefreshing(false);
    });
    return () => controller.abort();
  }, [cloud, attempt]);

  const data = cloud ? remote && { vehicles: remote.vehicles, asOf: Date.parse(remote.asOf), billingTimeZone }
    : { vehicles, asOf, billingTimeZone };
  const problem = cloud ? error : localError;
  return (
    <View style={styles.section}>
      {cloud && (
        <Button title={refreshing ? 'Actualisation…' : 'Actualiser les rapports'} disabled={refreshing || (!remote && !error)} onPress={() => {
          setRefreshing(true);
          setError(null);
          setAttempt((value) => value + 1);
        }} />
      )}
      {remote && !problem && <Text style={styles.description}>Données arrêtées au {reportDateTime(remote.asOf)}</Text>}
      {problem ? <Text accessibilityRole="alert" style={styles.error}>{problem}</Text>
        : !data ? <ActivityIndicator accessibilityLabel="Chargement des rapports" color={COLORS.orangeDark} />
          : kind === 'vehicles' ? <VehicleReport {...data} /> : <FinanceReport {...data} storageOverrides={storageOverrides} visitOverrides={visitOverrides} />}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  headerCard: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 4,
  },
  title: { color: COLORS.ink, fontSize: 22, fontWeight: '800' },
  label: { color: COLORS.ink, fontWeight: '800' },
  highlight: { color: COLORS.ink, fontSize: 16, fontWeight: '800' },
  description: { color: COLORS.muted, fontSize: 13 },
  error: { color: COLORS.error, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, paddingVertical: 5 },
  rowLabel: { flex: 1, gap: 2 },
  rowAmount: { color: COLORS.ink, fontSize: 14, fontWeight: '800', textAlign: 'right' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 8 },
  field: { flex: 1, minWidth: 120, gap: 4 },
  input: {
    minHeight: 46,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: COLORS.white,
    color: COLORS.ink,
    fontSize: 14,
  },
  button: {
    minHeight: 44,
    justifyContent: 'center',
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.white,
  },
  buttonText: { color: COLORS.ink, fontWeight: '700', fontSize: 13 },
  selected: { backgroundColor: COLORS.orangeTint, borderColor: COLORS.orange },
  disabled: { opacity: 0.5 },
  summary: {
    padding: 16,
    gap: 6,
    backgroundColor: COLORS.orangeTint,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.orange,
  },
  card: {
    padding: 14,
    gap: 6,
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  table: {
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    overflow: 'hidden',
  },
  tableHeader: { flexDirection: 'row', alignItems: 'center', backgroundColor: COLORS.orangeTint },
  tableRow: { flexDirection: 'row', borderTopColor: COLORS.border, borderTopWidth: 1 },
  tableCell: { width: 108, padding: 10, color: COLORS.ink, fontSize: 12 },
});

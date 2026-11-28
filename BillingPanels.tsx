import { ActivityTextInput as TextInput, SessionActivity } from './sessionActivity';
import { useContext, useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import type { Vehicle } from './cloudRegister';
import {
  billingDate, calculateStatement, formatEuros, parseRate, SERVICES, STORAGE_DAY_LABEL,
  validBillingDate, type DailyStorageOverride, type ServiceKind, type VisitBillingOverride, type VisitService,
} from './billing';
import { exportStatement } from './billingDocument';
import { COLORS } from './theme';
import { KeyboardViewport } from './KeyboardViewport';
import { KeyboardDialog } from './KeyboardDialog';

export function Panel({ title, onClose, children, compact = false }: {
  title: string; onClose: () => void; children: ReactNode; compact?: boolean;
}) {
  return (
    <KeyboardDialog onClose={onClose}>
      <KeyboardViewport modal style={styles.overlay}>
        <View style={[styles.panel, compact && styles.compactPanel]}>
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Pressable accessibilityLabel="Fermer" accessibilityRole="button" onPress={onClose} style={styles.close}>
              <Text style={styles.title}>×</Text>
            </Pressable>
          </View>
          <ScrollView style={compact && styles.compactScroll} contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled">{children}</ScrollView>
        </View>
      </KeyboardViewport>
    </KeyboardDialog>
  );
}

export function Choice({ label, selected, disabled, destructive, onPress }: {
  label: string; selected?: boolean; disabled?: boolean; destructive?: boolean; onPress: () => void;
}) {
  const activity = useContext(SessionActivity);
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ selected, disabled }}
      disabled={disabled} onPress={() => { activity(); onPress(); }}
      style={[styles.choice, selected && styles.selected, disabled && styles.disabled]}
    >
      <Text style={[styles.choiceText, destructive && styles.error]}>{label}</Text>
    </Pressable>
  );
}

export function StatementPanel({ vehicles, asOf, unavailable, onClose, storageOverrides = [], visitOverrides = [] }: {
  vehicles: Vehicle[]; asOf: number; unavailable: string | null; onClose: () => void;
  storageOverrides?: DailyStorageOverride[];
  visitOverrides?: VisitBillingOverride[];
}) {
  const [month, setMonth] = useState(() => billingDate(asOf).slice(0, 7));
  const [customRate, setCustomRate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= billingDate(asOf).slice(0, 7);
  const report = !unavailable && validMonth
    ? calculateStatement(vehicles, month, asOf, parseRate(customRate), storageOverrides, visitOverrides)
    : null;

  async function exportPdf() {
    if (!report || report.needsRate || exporting) return;
    setExporting(true);
    setError(null);
    try {
      await exportStatement(report);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Impossible d’exporter le relevé.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <Panel title="Facturation" onClose={onClose}>
      <Text style={styles.description}>Relevé mensuel HT du parking</Text>
      {unavailable ? <Text accessibilityRole="alert" style={styles.error}>{unavailable}</Text> : (
        <>
          <Text style={styles.label}>Mois de facturation</Text>
          <TextInput
            accessibilityLabel="Mois de facturation" placeholder="AAAA-MM" maxLength={7}
            value={month} onChangeText={(value) => {
              setMonth(value);
              setCustomRate('');
              setError(null);
            }} style={styles.input}
          />
          {!validMonth && <Text style={styles.error}>Saisis un mois en cours ou passé au format AAAA-MM.</Text>}
          <Text style={styles.description}>{STORAGE_DAY_LABEL}</Text>
          {report && (
            <>
              <View style={styles.total}>
                <Text style={styles.label}>{report.total === null ? 'Total HT en attente du tarif de stockage' : `Total HT · ${formatEuros(report.total)}`}</Text>
                <Text style={styles.description}>{report.receipts} entrées effectives dans le mois · {report.visits.length} séjours concernés</Text>
              </View>
              {report.storageOverrides.map((override) => (
                <Text key={override.serviceDate} style={styles.description}>
                  Correction ponctuelle du {override.serviceDate} : {override.rawBilledVehicles} → {override.billedVehicles} véhicule(s) facturé(s). Motif : {override.reason}
                </Text>
              ))}
              {report.visits.filter((visit) => visit.waivedEntryFee).map((visit) => (
                <Text key={`${visit.plate}-${visit.entryDay}`} style={styles.description}>
                  Entrée exonérée · {visit.plate} · {visit.entryDay} · {visit.adjustmentReason}
                </Text>
              ))}
              {report.rows[0].quantity > 0 && report.receipts === 0 && (
                <>
                  <Text style={styles.label}>Stockage reporté sans entrée ce mois-ci · tarif spécifique</Text>
                  <TextInput
                    accessibilityLabel="Tarif négocié en euros HT par jour" placeholder="Ex. 1,50"
                    keyboardType="decimal-pad" value={customRate} onChangeText={setCustomRate} style={styles.input}
                  />
                </>
              )}
              {report.rows.map((row) => (
                <View key={row.label} style={styles.row}>
                  <View style={styles.rowLabel}>
                    <Text style={styles.choiceText}>{row.label}</Text>
                    <Text style={styles.description}>{row.quantity} {row.unit} · {row.rate === null ? 'Tarif à définir' : `${formatEuros(row.rate)} HT / unité`}</Text>
                  </View>
                  <Text style={styles.label}>{row.rate === null && row.quantity ? 'À calculer' : formatEuros(row.quantity * (row.rate ?? 0))}</Text>
                </View>
              ))}
              <Choice label={exporting ? 'Export en cours…' : 'Exporter le relevé HT en PDF'} onPress={() => void exportPdf()} disabled={exporting || report.needsRate} selected />
              {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            </>
          )}
        </>
      )}
    </Panel>
  );
}

export type BillingAction = { service: VisitService; remove: boolean };

export function VisitBillingPanel({ visit, asOf, unavailable, canRemove, onChange, onClose }: {
  visit: Vehicle; asOf: number; unavailable: string | null; canRemove: boolean;
  onChange: (action: BillingAction) => Promise<void>; onClose: () => void;
}) {
  const [service, setService] = useState<ServiceKind>();
  const [removalId, setRemovalId] = useState<string | null>(null);
  const [day, setDay] = useState(() => billingDate(visit.exitAt ?? asOf, visit.exitAt ? visit.exitTimeKnown : true));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const attempt = useRef<VisitService | null>(null);

  async function save(action: BillingAction) {
    if (working.current || unavailable) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await onChange(action);
      if (action.remove) setRemovalId(null);
      if (!action.remove) {
        attempt.current = null;
        setService(undefined);
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Impossible d’enregistrer la prestation.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  function add() {
    if (!service || working.current) return;
    const lastDay = billingDate(visit.exitAt ?? asOf, visit.exitAt ? visit.exitTimeKnown : true);
    if (!validBillingDate(day) || day < billingDate(visit.entryAt, visit.entryTimeKnown) || day > lastDay || day > billingDate(asOf)) {
      setError('Saisis une date de réalisation comprise dans le séjour au format AAAA-MM-JJ.');
      return;
    }
    if (attempt.current?.kind !== service || attempt.current.performedOn !== day) {
      attempt.current = { id: randomUUID(), kind: service, performedOn: day };
    }
    void save({ service: attempt.current, remove: false });
  }

  return (
    <Panel title={`Prestations · ${visit.plate}`} onClose={() => { if (!working.current) onClose(); }}>
      {unavailable ? <Text accessibilityRole="alert" style={styles.error}>{unavailable}</Text> : (
        <>
          {!!visit.billing?.services.length && <Text style={styles.label}>Prestations réalisées</Text>}
          {(visit.billing?.services ?? []).map((item) => (
            <View key={item.id}>
              <View style={styles.row}>
                <View style={styles.rowLabel}>
                  <Text style={styles.choiceText}>{SERVICES[item.kind].label}</Text>
                  <Text style={styles.description}>{item.performedOn} · {formatEuros(SERVICES[item.kind].cents)} HT</Text>
                </View>
                {canRemove && removalId !== item.id && <Choice label="Retirer" destructive disabled={busy}
                  onPress={() => { setError(null); setRemovalId(item.id); }} />}
              </View>
              {canRemove && removalId === item.id && <>
                <Text style={styles.description}>La prestation sera retirée de la fiche et du calcul de facturation.</Text>
                <Choice label="Confirmer le retrait" destructive disabled={busy}
                  onPress={() => void save({ service: item, remove: true })} />
                <Choice label="Garder" disabled={busy} onPress={() => { setError(null); setRemovalId(null); }} />
              </>}
            </View>
          ))}
          <Text style={styles.label}>Ajouter une prestation</Text>
          {(Object.keys(SERVICES) as ServiceKind[]).map((kind) => (
            <Choice
              key={kind} label={`${SERVICES[kind].label} · ${formatEuros(SERVICES[kind].cents)} HT`}
              selected={kind === service} disabled={busy} onPress={() => setService(kind)}
              />
          ))}
          <TextInput
            accessibilityLabel="Date de réalisation" placeholder="AAAA-MM-JJ" maxLength={10}
            value={day} onChangeText={setDay} editable={!busy} style={styles.input}
          />
          <Choice label="Enregistrer la prestation" disabled={busy || !service} selected onPress={add} />
          {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
        </>
      )}
    </Panel>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: COLORS.overlay, justifyContent: 'flex-end', alignItems: 'center' },
  panel: { width: '100%', maxWidth: 640, height: '85%', flexShrink: 1, minHeight: 0, borderTopLeftRadius: 24, borderTopRightRadius: 24, backgroundColor: COLORS.background },
  compactPanel: { height: 'auto', maxHeight: '85%' },
  compactScroll: { flexGrow: 0, flexShrink: 1 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 10 },
  close: { paddingHorizontal: 12, paddingVertical: 8 },
  content: { paddingHorizontal: 20, paddingBottom: 36, gap: 9 },
  title: { color: COLORS.ink, fontSize: 22, fontWeight: '800', flexShrink: 1 },
  label: { color: COLORS.ink, fontWeight: '800', marginTop: 5 },
  description: { color: COLORS.muted, flexShrink: 1 },
  choice: { backgroundColor: COLORS.white, borderColor: COLORS.border, borderWidth: 1, borderRadius: 10, padding: 12 },
  choiceText: { color: COLORS.ink, fontWeight: '700' },
  selected: { backgroundColor: COLORS.orangeTint, borderColor: COLORS.orange },
  disabled: { opacity: 0.55 },
  input: { color: COLORS.ink, backgroundColor: COLORS.white, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: COLORS.border },
  total: { backgroundColor: COLORS.orangeTint, padding: 12, gap: 5, borderRadius: 10 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 6 },
  rowLabel: { flex: 1, gap: 4 },
  error: { color: COLORS.error },
});

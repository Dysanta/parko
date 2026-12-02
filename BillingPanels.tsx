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
              <Text style={styles.closeLabel}>×</Text>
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
      style={({ pressed }) => [
        styles.choice,
        selected && styles.selected,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
      ]}
    >
      <Text style={[styles.choiceText, destructive && styles.error]}>{label}</Text>
    </Pressable>
  );
}

export function StatementPanel({ vehicles, asOf, billingTimeZone, unavailable, onClose, storageOverrides = [], visitOverrides = [] }: {
  vehicles: Vehicle[]; asOf: number; unavailable: string | null; onClose: () => void;
  billingTimeZone?: string | null;
  storageOverrides?: DailyStorageOverride[];
  visitOverrides?: VisitBillingOverride[];
}) {
  const [month, setMonth] = useState(() => billingDate(asOf, true, billingTimeZone).slice(0, 7));
  const [customRate, setCustomRate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= billingDate(asOf, true, billingTimeZone).slice(0, 7);
  const report = !unavailable && validMonth
    ? calculateStatement(vehicles, month, asOf, parseRate(customRate), storageOverrides, visitOverrides, billingTimeZone)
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
                <Text style={styles.totalTitle}>{report.total === null ? 'Total HT en attente du tarif de stockage' : `Total HT · ${formatEuros(report.total)}`}</Text>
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
                  <Text style={styles.rowAmount}>{row.rate === null && row.quantity ? 'À calculer' : formatEuros(row.quantity * (row.rate ?? 0))}</Text>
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
  const [day, setDay] = useState(() => billingDate(visit.exitAt ?? asOf, visit.exitAt ? visit.exitTimeKnown : true, visit.billingTimeZone));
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
    const lastDay = billingDate(visit.exitAt ?? asOf, visit.exitAt ? visit.exitTimeKnown : true, visit.billingTimeZone);
    if (!validBillingDate(day) || day < billingDate(visit.entryAt, visit.entryTimeKnown, visit.billingTimeZone)
      || day > lastDay || day > billingDate(asOf, true, visit.billingTimeZone)) {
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
            <View key={item.id} style={styles.serviceCard}>
              <View style={styles.row}>
                <View style={styles.rowLabel}>
                  <Text style={styles.choiceText}>{SERVICES[item.kind].label}</Text>
                  <Text style={styles.description}>{item.performedOn} · {formatEuros(SERVICES[item.kind].cents)} HT</Text>
                </View>
                {canRemove && removalId !== item.id && <Choice label="Retirer" destructive disabled={busy}
                  onPress={() => { setError(null); setRemovalId(item.id); }} />}
              </View>
              {canRemove && removalId === item.id && <View style={styles.confirmBox}>
                <Text style={styles.description}>La prestation sera retirée de la fiche et du calcul de facturation.</Text>
                <Choice label="Confirmer le retrait" destructive disabled={busy}
                  onPress={() => void save({ service: item, remove: true })} />
                <Choice label="Garder" disabled={busy} onPress={() => { setError(null); setRemovalId(null); }} />
              </View>}
            </View>
          ))}
          <Text style={styles.label}>Ajouter une prestation</Text>
          {(Object.keys(SERVICES) as ServiceKind[]).map((kind) => (
            <Choice
              key={kind} label={`${SERVICES[kind].label} · ${formatEuros(SERVICES[kind].cents)} HT`}
              selected={kind === service} disabled={busy} onPress={() => setService(kind)}
            />
          ))}
          <Text style={styles.label}>Date de réalisation</Text>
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
  panel: {
    width: '100%',
    maxWidth: 680,
    height: '86%',
    flexShrink: 1,
    minHeight: 0,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderTopWidth: 3,
    borderTopColor: COLORS.orange,
    backgroundColor: COLORS.background,
  },
  compactPanel: { height: 'auto', maxHeight: '86%' },
  compactScroll: { flexGrow: 0, flexShrink: 1 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
  },
  close: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 12,
    backgroundColor: COLORS.neutral,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  closeLabel: { color: COLORS.ink, fontSize: 22, fontWeight: '800', lineHeight: 24 },
  content: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 36, gap: 10 },
  title: { color: COLORS.ink, fontSize: 20, fontWeight: '800', flexShrink: 1 },
  label: { color: COLORS.ink, fontSize: 12, fontWeight: '800', marginTop: 4 },
  description: { color: COLORS.muted, fontSize: 13, lineHeight: 18, flexShrink: 1 },
  choice: {
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  choiceText: { color: COLORS.ink, fontSize: 13, fontWeight: '700' },
  selected: { backgroundColor: COLORS.orangeTint, borderColor: COLORS.orange },
  disabled: { opacity: 0.55 },
  pressed: { opacity: 0.8 },
  input: {
    minHeight: 46,
    color: COLORS.ink,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderWidth: 1,
    borderColor: COLORS.border,
    fontSize: 14,
  },
  total: {
    backgroundColor: COLORS.orangeTint,
    borderColor: COLORS.orange,
    borderWidth: 1,
    padding: 14,
    gap: 4,
    borderRadius: 14,
  },
  totalTitle: { color: COLORS.ink, fontSize: 16, fontWeight: '800' },
  serviceCard: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 6,
  },
  confirmBox: { gap: 8, paddingBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingVertical: 6 },
  rowLabel: { flex: 1, gap: 3 },
  rowAmount: { color: COLORS.ink, fontSize: 14, fontWeight: '800' },
  error: { color: COLORS.error, fontWeight: '700' },
});

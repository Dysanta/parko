import { randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import { exportEntryDocument } from './billingDocument';
import type { CloudRegister, Vehicle } from './cloudRegister';
import { entryDocumentPageSize, formatEntryDocumentNumber, issueEntryDocument, listEntryDocuments,
  readEntryAssignments, type EntryDocument, type EntryDocumentKind } from './entryDocuments';
import { ActivityTextInput } from './sessionActivity';
import { COLORS } from './theme';

export function EntryDocumentPanel({ vehicles, cloud, canIssue, onClose }: {
  vehicles: Vehicle[]; cloud?: CloudRegister; canIssue: boolean; onClose: () => void;
}) {
  const [kind, setKind] = useState<EntryDocumentKind>('individual');
  const [tab, setTab] = useState<'create' | 'archive'>('create');
  const [selection, setSelection] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(entryDocumentPageSize);
  const [number, setNumber] = useState('');
  const [archive, setArchive] = useState<EntryDocument[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [assignments, setAssignments] = useState<Map<string, number>>();
  const [reload, setReload] = useState(0);
  const [readError, setReadError] = useState('');
  const [opened, setOpened] = useState<{ document: EntryDocument; copy: boolean }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const requestId = useRef<string | null>(null);
  const activeVisits = vehicles.filter((visit) => !visit.exitAt);
  const activeIds = activeVisits.map((visit) => visit.id).join(',');
  const plateSearch = search.toUpperCase().replace(/[\s\p{Pd}]/gu, '');
  const matches = activeVisits.filter((visit) => visit.plate.includes(plateSearch));
  const selected = selection.filter((id) => activeVisits.some((visit) => visit.id === id) && !assignments?.has(id));
  const staleSelection = selection.length !== selected.length;
  const canSave = canIssue && !!assignments && !staleSelection &&
    (kind === 'individual' ? selected.length === 1 : selected.length >= 2);

  useEffect(() => {
    if (tab !== 'create') return;
    let current = true;
    void readEntryAssignments(activeIds ? activeIds.split(',') : [], cloud).then((data) => {
      if (!current) return;
      setAssignments(data);
      setReadError('');
    }).catch((problem: unknown) => {
      if (!current) return;
      setAssignments(undefined);
      setReadError(problem instanceof Error ? problem.message : 'Impossible de vérifier les bons existants.');
    });
    return () => { current = false; };
  }, [activeIds, cloud, reload, tab]);

  async function run(operation: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Impossible de traiter le bon d’entrée.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function loadArchive(before?: number) {
    const page = await listEntryDocuments(cloud, before);
    setArchive((previous) => before === undefined ? page.slice(0, entryDocumentPageSize)
      : [...previous, ...page.slice(0, entryDocumentPageSize)]);
    setHasMore(page.length > entryDocumentPageSize);
  }

  async function openCopy(numberToOpen: number) {
    const [document] = await listEntryDocuments(cloud, undefined, numberToOpen);
    if (!document) throw new Error('Aucun bon d’entrée ne correspond à ce numéro.');
    setOpened({ document, copy: true });
  }

  function choose(visitId: string) {
    requestId.current = null;
    setError('');
    setSelection((previous) => previous.includes(visitId) ? previous.filter((id) => id !== visitId)
      : kind === 'individual' ? [visitId] : [...previous, visitId]);
  }

  function issue() {
    if (!canSave) return;
    void run(async () => {
      requestId.current ??= randomUUID();
      try {
        const document = await issueEntryDocument(requestId.current, kind, selected, cloud);
        setSelection([]);
        requestId.current = null;
        setOpened({ document, copy: false });
      } finally {
        setReload((value) => value + 1);
      }
    });
  }

  return (
    <Panel title="Bons d’entrée" onClose={() => { if (!working.current) onClose(); }}>
      {opened ? <View style={styles.docCard}>
        <Text style={styles.title}>Bon d’entrée n° {formatEntryDocumentNumber(opened.document.number)}</Text>
        <Text style={styles.detail}>{opened.document.kind === 'batch' ? 'Lot' : 'Individuel'} · {opened.document.rows.length} véhicule(s)</Text>
        <Text style={styles.detail}>{new Date(opened.document.issuedAt).toLocaleString('fr-FR')}</Text>
        {opened.document.rows.map((row) => <Text key={row.visitId} style={styles.rowText}>
          {row.plate} · Clé {row.keyNumber || '—'} · Allée {row.aisle || '—'}
        </Text>)}
        <Choice label={opened.copy ? 'Imprimer ou partager une copie' : 'Imprimer ou partager le bon'}
          selected disabled={busy} onPress={() => void run(async () => {
            await exportEntryDocument(opened.document, opened.copy);
            setOpened({ ...opened, copy: true });
          })} />
        <Choice label="Retour aux bons d’entrée" disabled={busy} onPress={() => {
          setOpened(undefined);
          setError('');
        }} />
      </View> : <>
        <View style={styles.modes}>
          <Choice label="Créer un bon" selected={tab === 'create'} disabled={busy} onPress={() => {
            setTab('create');
            setError('');
          }} />
          <Choice label="Retrouver un bon" selected={tab === 'archive'} disabled={busy} onPress={() => {
            setTab('archive');
            void run(() => loadArchive());
          }} />
        </View>
        {tab === 'create' ? <>
          <View style={styles.modes}>
            <Choice label="Individuel" selected={kind === 'individual'} disabled={busy} onPress={() => {
              if (kind === 'individual') return;
              setKind('individual');
              setSelection([]);
              requestId.current = null;
            }} />
            <Choice label="Lot" selected={kind === 'batch'} disabled={busy} onPress={() => {
              if (kind === 'batch') return;
              setKind('batch');
              setSelection([]);
              requestId.current = null;
            }} />
          </View>
          <ActivityTextInput accessibilityLabel="Rechercher une immatriculation" placeholder="Immatriculation"
            placeholderTextColor={COLORS.muted} autoCapitalize="characters" autoCorrect={false}
            value={search} editable={!busy} onChangeText={(value) => {
              setSearch(value);
              setVisibleCount(entryDocumentPageSize);
            }} style={styles.input} />
          {readError ? <>
            <Text accessibilityRole="alert" style={styles.error}>{readError}</Text>
            <Choice label="Réessayer" disabled={busy} onPress={() => setReload((value) => value + 1)} />
          </> : !assignments ? <Text style={styles.detail}>Vérification des bons existants…</Text>
            : matches.length === 0 ? <Text style={styles.detail}>Aucun véhicule présent ne correspond.</Text>
              : matches.slice(0, visibleCount).map((visit) => {
                const assigned = assignments.get(visit.id);
                return assigned === undefined
                  ? <Choice key={visit.id} label={`${visit.plate} · Clé ${visit.keyNumber || '—'}`}
                    disabled={busy || !canIssue || (kind === 'batch' && selected.length >= 200 && !selected.includes(visit.id))}
                    selected={selected.includes(visit.id)} onPress={() => choose(visit.id)} />
                  : <Choice key={visit.id} label={`${visit.plate} · Voir le bon ${formatEntryDocumentNumber(assigned)}`}
                    disabled={busy} onPress={() => void run(() => openCopy(assigned))} />;
              })}
          {assignments && matches.length > visibleCount && <Choice label="Afficher davantage de véhicules"
            disabled={busy} onPress={() => setVisibleCount((count) => count + entryDocumentPageSize)} />}
          <Text style={styles.detail}>{selected.length} véhicule(s) sélectionné(s){kind === 'batch' ? ' · 2 à 200 véhicules par lot' : ''}</Text>
          {staleSelection && <Choice label="Retirer les véhicules devenus indisponibles" disabled={busy} onPress={() => {
            requestId.current = null;
            setSelection(selected);
          }} />}
          <Choice label="Générer le bon d’entrée" selected disabled={busy || !canSave} onPress={issue} />
        </> : <>
          <ActivityTextInput accessibilityLabel="Numéro du bon d’entrée" placeholder="Ex. BE-000001"
            placeholderTextColor={COLORS.muted} autoCapitalize="characters" autoCorrect={false}
            value={number} editable={!busy} onChangeText={setNumber} style={styles.input} />
          <Choice label="Rechercher le bon" disabled={busy || !/^(?:BE-?)?\d{1,12}$/i.test(number.trim()) || !Number(number.trim().replace(/^BE-?/i, ''))}
            onPress={() => void run(() => openCopy(Number(number.trim().replace(/^BE-?/i, ''))))} />
          {!busy && !error && archive.length === 0 && <Text style={styles.detail}>Aucun bon enregistré.</Text>}
          {archive.map((document) => <Choice key={document.number} disabled={busy}
            label={`${formatEntryDocumentNumber(document.number)} · ${document.rows.length} véhicule(s) · ${document.rows[0]?.plate ?? '—'}`}
            onPress={() => { setOpened({ document, copy: true }); setError(''); }} />)}
          {hasMore && <Choice label="Afficher les bons précédents" disabled={busy}
            onPress={() => void run(() => loadArchive(archive[archive.length - 1].number))} />}
        </>}
      </>}
      {error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </Panel>
  );
}

const styles = StyleSheet.create({
  modes: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  docCard: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 8,
  },
  title: { color: COLORS.ink, fontSize: 18, fontWeight: '800' },
  detail: { color: COLORS.muted, fontSize: 13 },
  rowText: { color: COLORS.ink, fontSize: 13, fontWeight: '700' },
  error: { color: COLORS.error, fontWeight: '700' },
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
});

import { ActivityTextInput as TextInput } from './sessionActivity';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import { billingDate, validBillingDate } from './billing';
import { exportLoadingRelease } from './billingDocument';
import type { CloudRegister, Vehicle } from './cloudRegister';
import { cancelReleaseDocument, deleteReleaseDocument, issueReleaseDocument, listLoadingDocuments, listReleaseDocuments, readReleaseDocument, saveLoadingDocument, type SavedLoadingDocument } from './loadingDocuments';
import { confirmationDateInput, formatReleaseNumber, indexVisitsByPlate, matchLoadingNote, parseConfirmationDateInput, releaseConfirmationDate, sameLoadingNote, type LoadingNote, type ReleaseDocument } from './loadingNote';
import { normalizeReference, validLoadingNote } from './vehicleDetails';
import { COLORS } from './theme';

type LoadingDraft = LoadingNote & { announcedCount: string };

const fields = [
  { key: 'reference', label: 'Bon de chargement n°', max: 64 },
  { key: 'lot', label: 'N° de lot', max: 64 },
  { key: 'transport', label: 'Ensemble constitué', max: 200 },
  { key: 'announcedCount', label: 'Nombre de véhicules à transporter', max: 3 },
  { key: 'pickupLocation', label: 'Lieu d’enlèvement', max: 350 },
  { key: 'pickupDate', label: 'Date d’enlèvement', max: 10 },
] as const;

export function LoadingNotePanel({ vehicles, cloud, lookup, canConfirm, canManage, onClose, onConfirm, onUpdateConfirmationDate, onCreate }: {
  vehicles: Vehicle[]; cloud?: CloudRegister; lookup: boolean; canConfirm: boolean; canManage: boolean; onClose: () => void;
  onConfirm: (document: ReleaseDocument) => Promise<string | undefined>;
  onUpdateConfirmationDate: (document: ReleaseDocument, confirmedAt: string) => Promise<string>;
  onCreate: () => void;
}) {
  const [note, setNote] = useState<LoadingDraft | null>(null);
  const [document, setDocument] = useState<ReleaseDocument | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [manual, setManual] = useState(false);
  const [letterImport, setLetterImport] = useState(false);
  const [search, setSearch] = useState('');
  const [numberInput, setNumberInput] = useState('');
  const [editingConfirmationDate, setEditingConfirmationDate] = useState(false);
  const [confirmationDateValue, setConfirmationDateValue] = useState('');
  const [savedLoadingRevision, setSavedLoadingRevision] = useState(0);
  const [savedLoadingEditReference, setSavedLoadingEditReference] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<'cancel' | 'delete' | null>(null);
  const [deletedNumber, setDeletedNumber] = useState<number | null>(null);
  const working = useRef(false);
  const visits = useMemo(() => new Map(vehicles.map((visit) => [visit.id, visit])), [vehicles]);
  const plates = useMemo(() => indexVisitsByPlate(vehicles), [vehicles]);
  const reference = normalizeReference(note?.reference ?? '');
  const matches = useMemo(() => note && !document ? matchLoadingNote({ ...note, reference }, plates) : [],
    [note, document, reference, plates]);
  const eligible = manual && !document ? vehicles.filter((visit) =>
    ((!visit.exitAt && !visit.loadingNote) || (!!reference && visit.loadingNote === reference)) &&
    visit.plate.includes(normalizeReference(search).replace(/[\s.-]+/g, '')),
  ) : [];
  const readyDocument = document?.pickupLocation && !document.cancelledAt ? document : null;
  const confirmedAt = document && releaseConfirmationDate(document, visits);
  const confirmationDisabled = busy || !canConfirm || !!confirmedAt || !!document?.cancelledAt || !!pendingAction;
  const number = Number(numberInput.trim());
  const validNumber = /^\d{1,10}$/.test(numberInput.trim()) && number > 0 && number <= 2147483647;

  async function run(operation: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Le bon n’a pas pu être traité.');
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  async function load() {
    const selected = await getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (selected.canceled) return;
    const asset = selected.assets[0];
    setNote(null);
    setDocument(null);
    setSavedLoadingEditReference(null);
    setPendingAction(null);
    setDeletedNumber(null);
    setConflict(false);
    setManual(false);
    setLetterImport(false);
    setSearch('');
    if (asset.size && asset.size > 5_000_000) throw new Error('Choisis un bon PDF de moins de 5 Mo.');
    const reader = await import('./loadingNotePdf');
    const bytes = Platform.OS === 'web' && asset.file
      ? new Uint8Array(await asset.file.arrayBuffer())
      : await new File(asset.uri).bytes();
    const imported = await reader.readLoadingNotePdf(bytes);
    const existing = await readReleaseDocument(imported.reference, cloud);
    setNote({ ...imported, announcedCount: String(imported.vehicles.length) });
    setSavedLoadingEditReference(null);
    if (existing && !sameLoadingNote(imported, existing)) {
      setConflict(true);
      throw new Error('Un document différent existe déjà pour ce numéro de chargement.');
    }
    setDocument(existing ?? null);
  }

  async function loadLetter() {
    const selected = await getDocumentAsync({ type: 'application/pdf', copyToCacheDirectory: true });
    if (selected.canceled) return;
    const asset = selected.assets[0];
    setNote(null);
    setDocument(null);
    setSavedLoadingEditReference(null);
    setPendingAction(null);
    setDeletedNumber(null);
    setConflict(false);
    setManual(false);
    setLetterImport(true);
    setSearch('');
    if (asset.size && asset.size > 5_000_000) throw new Error('Choisis une lettre de voiture PDF de moins de 5 Mo.');
    const reader = await import('./loadingLetterPdf');
    const bytes = Platform.OS === 'web' && asset.file
      ? new Uint8Array(await asset.file.arrayBuffer())
      : await new File(asset.uri).bytes();
    const imported = await reader.readLoadingLetterPdf(bytes);
    const existing = await readReleaseDocument(imported.reference, cloud);
    setNote({ ...imported, announcedCount: String(imported.vehicles.length) });
    if (existing && !sameLoadingNote(imported, existing)) {
      setConflict(true);
      throw new Error('Un bon différent existe déjà pour cette référence de lettre de voiture.');
    }
    setDocument(existing ?? null);
  }

  function showDocument(saved: ReleaseDocument, fallbackLocation = '') {
    setPendingAction(null);
    setDeletedNumber(null);
    setEditingConfirmationDate(false);
    setNote({
      reference: saved.reference, lot: saved.lot, transport: saved.transport,
      pickupDate: saved.pickupDate, pickupLocation: saved.pickupLocation ?? fallbackLocation,
      vehicles: saved.rows.map(({ plate, makeModel }) => ({ plate, makeModel })),
      announcedCount: String(saved.rows.length),
    });
    setSavedLoadingEditReference(null);
    setDocument(saved);
  }

  async function findDocument() {
    if (!validNumber) return;
    const saved = await readReleaseDocument(number, cloud);
    if (!saved) throw new Error('Aucun bon de sortie ne correspond à ce numéro.');
    showDocument(saved);
  }

  function confirm() {
    if (!document || confirmationDisabled) return;
    void run(async () => {
      const date = await onConfirm(document);
      if (date) setDocument({ ...document, confirmedAt: date });
      setEditingConfirmationDate(false);
    });
  }

  function editConfirmationDate() {
    if (!confirmedAt) return;
    setConfirmationDateValue(confirmationDateInput(confirmedAt));
    setEditingConfirmationDate(true);
    setError(null);
  }

  function saveConfirmationDate() {
    if (!document) return;
    void run(async () => {
      const date = parseConfirmationDateInput(confirmationDateValue);
      const savedDate = await onUpdateConfirmationDate(document, date);
      setDocument({ ...document, confirmedAt: savedDate });
      setEditingConfirmationDate(false);
    });
  }

  function startManual() {
    setNote({
      reference: '', lot: '', transport: '', pickupLocation: '',
      pickupDate: billingDate(Date.now()), announcedCount: '0', vehicles: [],
    });
    setDocument(null);
    setPendingAction(null);
    setDeletedNumber(null);
    setConflict(false);
    setError(null);
    setSearch('');
    setSavedLoadingEditReference(null);
    setManual(true);
    setLetterImport(false);
  }

  function removeVehicleFromDraft(plate: string) {
    setNote((current) => {
      if (!current) return current;
      const vehicles = current.vehicles.filter((vehicle) => vehicle.plate !== plate);
      return { ...current, vehicles, announcedCount: String(vehicles.length) };
    });
    setError(null);
  }

  function prepareLoadingNote(requirePickupLocation: boolean) {
    if (!note || conflict) return;
    const frenchDate = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(note.pickupDate.trim());
    const pickupDate = frenchDate ? `${frenchDate[3]}-${frenchDate[2]}-${frenchDate[1]}` : note.pickupDate.trim();
    const loading: LoadingNote = {
      reference, pickupDate, lot: note.lot.trim(), transport: note.transport.trim(),
      pickupLocation: note.pickupLocation.trim(),
      vehicles: note.vehicles.map((vehicle) => ({ ...vehicle, makeModel: vehicle.makeModel.trim() })),
    };
    if (!validLoadingNote(reference) || !loading.lot || !loading.transport ||
      (requirePickupLocation && !loading.pickupLocation) || !validBillingDate(pickupDate)) {
      throw new Error(requirePickupLocation
        ? 'Renseigne le bon, le lot, l’ensemble constitué, le lieu et une date d’enlèvement valide.'
        : 'Renseigne le numéro du bon, le lot, l’ensemble constitué et une date d’enlèvement valide.');
    }
    const count = loading.vehicles.length;
    if (count < 1 || count > 200) {
      throw new Error('Sélectionne entre 1 et 200 véhicules pour enregistrer le bon.');
    }
    if (!manual && (!/^\d{1,3}$/.test(note.announcedCount) || Number(note.announcedCount) !== count)) {
      throw new Error('Le nombre de véhicules à transporter doit correspondre au nombre de véhicules du bon.');
    }
    if (loading.vehicles.some((vehicle) => !vehicle.makeModel)) {
      throw new Error('Renseigne la marque ou le modèle de chaque véhicule.');
    }
    return loading;
  }

  async function saveLoading() {
    const loading = prepareLoadingNote(false);
    if (!loading) return;
    await saveLoadingDocument(loading, cloud);
    setSavedLoadingRevision((value) => value + 1);
    setNote(null);
    setDocument(null);
    setSavedLoadingEditReference(null);
    setManual(false);
    setSearch('');
  }

  async function createExitDocument() {
    const loading = prepareLoadingNote(true);
    if (!loading) return;
    const previous = document ?? await readReleaseDocument(reference, cloud);
    if (previous && !sameLoadingNote(loading, previous)) {
      throw new Error('Un document différent existe déjà pour ce numéro de chargement.');
    }
    const unmatched = matches.find((match) => !match.row);
    if (!previous && unmatched) {
      throw new Error(`${unmatched.vehicle.plate} · ${unmatched.error}`);
    }
    if (!previous) await saveLoadingDocument(loading, cloud);
    if (!previous) setSavedLoadingRevision((value) => value + 1);
    const saved = previous?.pickupLocation ? previous : await issueReleaseDocument(loading, cloud);
    showDocument(saved, loading.pickupLocation);
    setSavedLoadingEditReference(null);
    setSavedLoadingRevision((value) => value + 1);
  }

  return (
    <Panel title={lookup ? 'Bon de sortie' : 'Bon de chargement'} onClose={() => { if (!working.current) onClose(); }}>
      {deletedNumber !== null && (
        <Text style={styles.detail} accessibilityLiveRegion="polite">Bon n° {formatReleaseNumber(deletedNumber)} supprimé.</Text>
      )}
      {lookup ? (
        document ? (
          <Choice label="Retour aux bons" disabled={busy} onPress={() => {
            setDocument(null);
            setNote(null);
            setNumberInput('');
            setError(null);
            setPendingAction(null);
          }} />
        ) : <>
          <Choice label="Créer un bon de sortie" disabled={busy || !canConfirm} onPress={onCreate} selected />
          <TextInput accessibilityLabel="Numéro du bon de sortie" placeholder="Ex. 000001" value={numberInput}
            keyboardType="number-pad" maxLength={10} editable={!busy} style={styles.input}
            onChangeText={(value) => { setNumberInput(value); setError(null); }}
            onSubmitEditing={() => void run(findDocument)} />
          <Choice label="Rechercher le bon" disabled={busy || !validNumber} onPress={() => void run(findDocument)} />
          {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
          <SavedReleases cloud={cloud} visits={visits} disabled={busy} onOpen={(saved) => {
            setError(null);
            showDocument(saved);
          }} />
        </>
      ) : (
        <>
          <Choice label={busy ? 'Traitement en cours…' : 'Importer le bon de chargement PDF'}
            onPress={() => void run(load)} disabled={busy} selected />
          <Choice label={busy ? 'Traitement en cours…' : 'Importer une lettre de voiture PDF'}
            onPress={() => void run(loadLetter)} disabled={busy} />
          <Choice label="Saisir un bon manuellement" onPress={startManual} disabled={busy} />
          <SavedLoadingDocuments cloud={cloud} visits={visits} disabled={busy} refresh={savedLoadingRevision}
            onOpen={(saved) => void run(async () => {
              const savedRelease = saved.exitDocumentNumber === null ? undefined
                : await readReleaseDocument(saved.exitDocumentNumber, cloud);
              if (saved.exitDocumentNumber !== null && !savedRelease) {
                throw new Error('Ce bon de chargement est déjà associé à un bon de sortie. Il ne peut plus être modifié.');
              }
              setNote({ ...saved.document, announcedCount: String(saved.document.vehicles.length) });
              setDocument(savedRelease ?? null);
              setSavedLoadingEditReference(saved.exitDocumentNumber === null ? saved.document.reference : null);
              setManual(saved.exitDocumentNumber === null);
              setLetterImport(false);
              setSearch('');
              setPendingAction(null);
            })} />
        </>
      )}
      {document && (
        <View style={styles.row}>
          {document.cancelledAt ? (
            <>
              <Text style={styles.heading}>Bon de sortie n° {formatReleaseNumber(document.number)} · Annulé</Text>
              {document.cancellationReason ? <Text style={styles.detail}>{document.cancellationReason}</Text> : null}
            </>
          ) : <>
            <ReleaseCheckbox
            label={`Bon de sortie n° ${formatReleaseNumber(document.number)}`}
            accessibilityLabel={`Valider l’enlèvement du bon de sortie n° ${formatReleaseNumber(document.number)}`}
            checked={!!confirmedAt} disabled={confirmationDisabled} onPress={confirm} />
          {confirmedAt ? <>
            <Text style={styles.detail}>Enlèvement validé le {new Date(confirmedAt).toLocaleString('fr-FR')}</Text>
            {canManage && !editingConfirmationDate && (
              <Choice label="Modifier la date de l’enlèvement validé" disabled={busy} onPress={editConfirmationDate} />
            )}
            {canManage && editingConfirmationDate && <>
              <Text style={styles.detail}>
                Cette correction mettra à jour la sortie des véhicules, les rapports et le calcul du stockage. Elle sera inscrite au journal d’audit.
              </Text>
              <TextInput accessibilityLabel="Nouvelle date et heure d’enlèvement validé"
                value={confirmationDateValue} editable={!busy} maxLength={19}
                placeholder="AAAA-MM-JJ HH:MM:SS" onChangeText={setConfirmationDateValue} style={styles.input} />
              <Choice label="Enregistrer la nouvelle date" selected disabled={busy} onPress={saveConfirmationDate} />
              <Choice label="Annuler la modification" disabled={busy} onPress={() => setEditingConfirmationDate(false)} />
            </>}
          </> : <Text style={styles.detail}>
            Coche la case à l’enlèvement des {document.rows.length} véhicule(s) du bon.
          </Text>}
          </>}
          {canManage && !confirmedAt && !document.confirmedAt && (pendingAction ? <>
            <Text style={styles.detail}>{pendingAction === 'delete'
              ? `Supprimer définitivement le bon n° ${formatReleaseNumber(document.number)} ? Les véhicules resteront dans le registre et les réservations seront libérées.`
              : 'Les véhicules resteront présents et pourront être ajoutés à un nouveau bon.'}</Text>
            <Choice destructive label={pendingAction === 'delete' ? 'Confirmer la suppression du bon' : 'Confirmer l’annulation du bon'}
              disabled={busy} onPress={() => void run(async () => {
                if (pendingAction === 'cancel') {
                  showDocument(await cancelReleaseDocument(document, cloud));
                  return;
                }
                await deleteReleaseDocument(document.number, cloud);
                setDeletedNumber(document.number);
                setDocument(null);
                setNote(null);
                setNumberInput('');
                setPendingAction(null);
              })} />
            <Choice label="Garder le bon" disabled={busy} onPress={() => {
              setPendingAction(null);
              setError(null);
            }} />
          </> : <>
            {!document.cancelledAt && <Choice label="Annuler ce bon" disabled={busy} onPress={() => setPendingAction('cancel')} />}
            <Choice label="Supprimer ce bon" destructive disabled={busy} onPress={() => setPendingAction('delete')} />
          </>)}
        </View>
      )}
      {note && (
        <>
          {savedLoadingEditReference && (
            <Text style={styles.detail}>
              Modification d’un bon enregistré. Son numéro reste inchangé ; ses informations et véhicules peuvent être ajustés tant qu’aucun bon de sortie n’est créé.
            </Text>
          )}
          {fields.filter(({ key }) => !manual || !!document || key !== 'announcedCount').map(({ key, label: fieldLabel, max }) => {
            const label = letterImport && key === 'reference' ? 'Référence de la lettre de voiture' : fieldLabel;
            return (
            <View key={key} style={styles.field}>
              <Text style={styles.heading}>{label}</Text>
              <TextInput accessibilityLabel={label} value={key === 'pickupLocation' ? document?.pickupLocation ?? note[key] : note[key]}
                editable={!busy && !conflict && (key === 'reference' && savedLoadingEditReference !== null ? false
                  : !document || (key === 'pickupLocation' && !document.pickupLocation && !document.cancelledAt))}
                maxLength={max} keyboardType={key === 'announcedCount' ? 'number-pad' : 'default'}
                placeholder={key === 'pickupDate' ? 'AAAA-MM-JJ ou JJ/MM/AAAA' : undefined}
                onChangeText={(value) => setNote({ ...note, [key]: value })} style={styles.input} />
            </View>
          );})}
          {manual && !document && (
            <>
              <Text style={styles.heading}>Coche les véhicules à transporter</Text>
              <TextInput accessibilityLabel="Rechercher une plaque" value={search} onChangeText={setSearch}
                placeholder="Immatriculation" style={styles.input} />
              {eligible.map((visit) => {
                const selected = note.vehicles.some((vehicle) => vehicle.plate === visit.plate);
                return (
                  <View key={visit.id} style={styles.row}>
                    <ReleaseCheckbox label={`${visit.plate} · ${visit.makeModel ?? 'Modèle à renseigner'}`}
                      checked={selected} disabled={busy || (!selected && note.vehicles.length >= 200)}
                      onPress={() => setNote({
                        ...note,
                        vehicles: selected ? note.vehicles.filter((vehicle) => vehicle.plate !== visit.plate)
                          : [...note.vehicles, { plate: visit.plate, makeModel: visit.makeModel ?? '' }],
                      })} />
                  </View>
                );
              })}
              {eligible.length === 0 && <Text style={styles.detail}>Aucun véhicule ne correspond.</Text>}
            </>
          )}
          <Text style={styles.heading}>{note.vehicles.length} véhicule(s) sur {letterImport ? 'la lettre' : 'le bon'}</Text>
          {!document && !manual && Number(note.announcedCount) !== note.vehicles.length && (
            <Text style={styles.error}>Le nombre à transporter diffère du nombre de véhicules du bon.</Text>
          )}
          {!document && matches.some(({ removable }) => removable) && (
            <Text style={styles.detail}>
              Retirer un véhicule l’enlève uniquement du bon en préparation. Sa fiche reste dans le registre et le nombre à transporter est ajusté.
            </Text>
          )}
          {document ? document.rows.map((row) => (
            <View key={row.plate} style={styles.row}>
              <Text style={styles.heading}>{row.plate} · {row.makeModel}</Text>
              <Text style={styles.detail}>Allée {row.aisle} · Clé {row.keyNumber}</Text>
            </View>
          )) : matches.map(({ vehicle, row, error: issue, removable }) => (
            <View key={vehicle.plate} style={styles.row}>
              <Text style={styles.heading}>{vehicle.plate} · {vehicle.makeModel}</Text>
              {manual && (
                <TextInput accessibilityLabel={`Marque / modèle ${vehicle.plate}`} value={vehicle.makeModel}
                  editable={!busy} maxLength={100} placeholder="Marque / modèle" style={styles.input}
                  onChangeText={(makeModel) => setNote({ ...note,
                    vehicles: note.vehicles.map((item) => item.plate === vehicle.plate ? { ...item, makeModel } : item),
                  })} />
              )}
              {row ? <Text style={styles.detail}>Allée {row.aisle} · Clé {row.keyNumber}</Text> : <>
                <Text style={styles.error}>{issue}</Text>
                {removable && <Choice label={`Retirer ${vehicle.plate} du bon`} disabled={busy}
                  onPress={() => removeVehicleFromDraft(vehicle.plate)} />}
              </>}
            </View>
          ))}
          {readyDocument ? (
            <Choice label={`Imprimer / PDF · N° ${formatReleaseNumber(readyDocument.number)}`}
              disabled={busy} selected onPress={() => void run(() => exportLoadingRelease(readyDocument))} />
          ) : !document?.cancelledAt && (
            <>
              {!document && !letterImport && <Choice label={savedLoadingEditReference ? 'Enregistrer les modifications' : 'Enregistrer le bon de chargement'} disabled={busy || !canConfirm || conflict}
                onPress={() => void run(saveLoading)} />}
              <Choice label={document ? 'Compléter le lieu d’enlèvement' : letterImport ? 'Créer le bon de sortie depuis la lettre' : 'Créer le bon de sortie'}
                disabled={busy || !canConfirm || conflict || (!document && !note.vehicles.length)}
                selected onPress={() => void run(createExitDocument)} />
            </>
          )}
        </>
      )}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    </Panel>
  );
}

function SavedReleases({ cloud, visits, disabled, onOpen }: {
  cloud?: CloudRegister; visits: ReadonlyMap<string, Vehicle>; disabled: boolean;
  onOpen: (document: ReleaseDocument) => void;
}) {
  const [tab, setTab] = useState<'pending' | 'confirmed'>('pending');
  const [documents, setDocuments] = useState<ReleaseDocument[]>([]);
  const [cursor, setCursor] = useState<number>();
  const [next, setNext] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    void listReleaseDocuments(cloud, cursor).then((page) => {
      if (!active) return;
      setDocuments((current) => cursor === undefined ? page.documents : [...current, ...page.documents]);
      setNext(page.next);
    }).catch((problem: unknown) => {
      if (active) setError(problem instanceof Error ? problem.message : 'Impossible de charger les bons.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [cloud, cursor, attempt]);

  return (
    <>
      <Text style={styles.heading}>Bons de sortie</Text>
      <View style={styles.releaseTabs}>
        <Choice label="Bons enregistrés"
          selected={tab === 'pending'} disabled={disabled} onPress={() => setTab('pending')} />
        <Choice label="Enlèvement validé"
          selected={tab === 'confirmed'} disabled={disabled} onPress={() => setTab('confirmed')} />
      </View>
      {documents.filter((saved) => (!!releaseConfirmationDate(saved, visits)) === (tab === 'confirmed')).map((saved) => {
        const status = saved.cancelledAt ? 'Annulé' : releaseConfirmationDate(saved, visits) ? 'Enlèvement validé' : 'À enlever';
        return <Choice key={saved.number}
          label={`N° ${formatReleaseNumber(saved.number)} · ${saved.reference}\n${saved.rows.length} véhicule(s) · ${status}`}
          disabled={disabled} onPress={() => onOpen(saved)} />;
      })}
      {loading ? <Text style={styles.detail}>Chargement des bons…</Text> : null}
      {error ? (
        <>
          <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
          <Choice label="Réessayer" disabled={disabled || loading} onPress={() => {
            setError(undefined);
            setLoading(true);
            setAttempt((value) => value + 1);
          }} />
        </>
      ) : !loading && <>
        {documents.filter((saved) => (!!releaseConfirmationDate(saved, visits)) === (tab === 'confirmed')).length === 0
          ? <Text style={styles.detail}>{tab === 'confirmed' ? 'Aucun enlèvement validé dans cette page.' : cloud ? 'Aucun bon enregistré pour ce parking.'
            : 'Aucun bon enregistré sur cet appareil.'}</Text> : null}
        {next !== undefined && <Choice label="Afficher les bons précédents" disabled={disabled}
          onPress={() => { setLoading(true); setCursor(next); }} />}
      </>}
    </>
  );
}

function SavedLoadingDocuments({ cloud, visits, disabled, refresh, onOpen }: {
  cloud?: CloudRegister; visits: ReadonlyMap<string, Vehicle>; disabled: boolean; refresh: number;
  onOpen: (document: SavedLoadingDocument) => void;
}) {
  const [documents, setDocuments] = useState<SavedLoadingDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    void listLoadingDocuments(cloud).then((saved) => {
      if (active) setDocuments(saved);
    }).catch((problem: unknown) => {
      if (active) setError(problem instanceof Error ? problem.message : 'Impossible de charger les bons de chargement.');
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [cloud, refresh, attempt]);

  const completedByReference = useMemo(() => {
    const completed = new Map<string, Set<string>>();
    for (const visit of visits.values()) {
      if (!visit.exitAt || !visit.loadingNote) continue;
      const plates = completed.get(visit.loadingNote) ?? new Set<string>();
      plates.add(visit.plate);
      completed.set(visit.loadingNote, plates);
    }
    return completed;
  }, [visits]);
  const pendingDocuments = useMemo(() => documents.filter((saved) => saved.exitDocumentNumber === null ||
    !saved.document.vehicles.every(({ plate }) => completedByReference.get(saved.document.reference)?.has(plate)))
    .sort((left, right) => Date.parse(right.updatedAt ?? `${right.document.pickupDate}T00:00:00.000Z`) -
      Date.parse(left.updatedAt ?? `${left.document.pickupDate}T00:00:00.000Z`) ||
      right.document.reference.localeCompare(left.document.reference)), [documents, completedByReference]);

  return (
    <>
      <Text style={styles.heading}>Bons de chargement enregistrés</Text>
      {pendingDocuments.map((saved) => (
        <Choice key={saved.document.reference}
          label={`${saved.document.reference} · ${saved.document.lot}\n${saved.document.vehicles.length} véhicule(s) · ${saved.exitDocumentNumber === null
            ? 'Bon de sortie à créer' : `Bon de sortie n° ${formatReleaseNumber(saved.exitDocumentNumber)} généré`}`}
          disabled={disabled} onPress={() => onOpen(saved)} />
      ))}
      {loading ? <Text style={styles.detail}>Chargement des bons de chargement…</Text> : null}
      {error ? (
        <>
          <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
          <Choice label="Réessayer" disabled={disabled || loading} onPress={() => {
            setError(undefined);
            setAttempt((value) => value + 1);
          }} />
        </>
      ) : !loading && pendingDocuments.length === 0 ? (
        <Text style={styles.detail}>Aucun bon de chargement en attente d’enlèvement.</Text>
      ) : null}
    </>
  );
}

function ReleaseCheckbox({ label, accessibilityLabel, checked, disabled, onPress }: {
  label: string; accessibilityLabel?: string; checked: boolean; disabled: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityLabel={accessibilityLabel ?? label}
      aria-checked={checked} aria-disabled={disabled} disabled={disabled} style={styles.confirm} onPress={onPress}
      onKeyDown={Platform.OS === 'web' ? (event) => {
        if (disabled || !('key' in event) || event.key !== ' ') return;
        event.preventDefault();
        if (!('repeat' in event) || !event.repeat) onPress();
      } : undefined}>
      <View style={[styles.checkbox, checked && styles.checked]}>
        {checked ? <Text style={styles.checkmark}>✓</Text> : null}
      </View>
      <Text style={styles.heading}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  heading: { color: COLORS.ink, fontWeight: '800', fontSize: 13 },
  releaseTabs: { gap: 8, marginVertical: 8 },
  detail: { color: COLORS.muted, fontSize: 12, lineHeight: 17 },
  field: { gap: 6 },
  input: {
    minHeight: 46,
    color: COLORS.ink,
    backgroundColor: COLORS.white,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    fontSize: 14,
  },
  row: {
    padding: 14,
    gap: 8,
    backgroundColor: COLORS.white,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  confirm: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 },
  checkbox: { alignItems: 'center', justifyContent: 'center', width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: COLORS.ink },
  checked: { backgroundColor: COLORS.orange, borderColor: COLORS.orange },
  checkmark: { color: COLORS.ink, fontWeight: '800' },
  error: { color: COLORS.error, fontWeight: '700' },
});

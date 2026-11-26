import { ActivityTextInput as TextInput } from './sessionActivity';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import { billingDate, validBillingDate } from './billing';
import { exportExitReport } from './billingDocument';
import type { Vehicle } from './cloudRegister';
import { AISLES, detailsForm, normalizeReference, type DetailsForm } from './vehicleDetails';
import { COLORS } from './theme';
import type { EntryPhotoKind } from './entryOcr';
import { loadVehicleCatalog, VEHICLE_CATALOG_VERSION, type VehicleMake } from './vehicleCatalog';

export function VehicleDetailsFields({ value, onChange, disabled, includeNote, keyInput, keyActions }: {
  value: DetailsForm; onChange: (value: DetailsForm) => void; disabled: boolean; includeNote?: boolean;
  keyInput?: Ref<ComponentRef<typeof TextInput>>; keyActions?: ReactNode;
}) {
  return (
    <View style={styles.fields}>
      <Text style={styles.label}>N° de clé</Text>
      <TextInput
        ref={keyInput} accessibilityLabel="N° de clé" value={value.keyNumber} editable={!disabled} autoCapitalize="characters"
        autoCorrect={false} maxLength={32} onChangeText={(keyNumber) => onChange({ ...value, keyNumber })}
        placeholder="Ex. 007" style={styles.input}
      />
      {keyActions}
      <Text style={styles.label}>Allée / zone</Text>
      <View style={styles.aisles}>
        {AISLES.map((aisle) => (
          <Pressable
            key={aisle} accessibilityRole="button" accessibilityLabel={`Allée ${aisle}`}
            accessibilityState={{ selected: value.aisle === aisle, disabled }}
            disabled={disabled} onPress={() => onChange({ ...value, aisle })}
            style={[styles.aisle, value.aisle === aisle && styles.selected]}
          >
            <Text style={styles.label}>{aisle}</Text>
          </Pressable>
        ))}
      </View>
      <VehicleMakeModelField value={value.makeModel} disabled={disabled}
        onChange={(makeModel) => onChange({ ...value, makeModel })} />
      {includeNote && (
        <LoadingNoteInput value={value.loadingNote} editable={!disabled}
          onChange={(loadingNote) => onChange({ ...value, loadingNote })} />
      )}
    </View>
  );
}

function searchKey(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
}

function VehicleMakeModelField({ value, disabled, onChange }: {
  value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const [manual, setManual] = useState(() => !!value);
  const [catalog, setCatalog] = useState<VehicleMake[]>([]);
  const [catalogStatus, setCatalogStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [make, setMake] = useState<VehicleMake | null>(null);
  const [open, setOpen] = useState<'make' | 'model' | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let active = true;
    void loadVehicleCatalog().then((items) => {
      if (!active) return;
      setCatalog(items);
      setCatalogStatus('ready');
    }).catch(() => {
      if (active) setCatalogStatus('unavailable');
    });
    return () => { active = false; };
  }, []);

  const filteredMakes = useMemo(() => {
    const key = searchKey(query.trim());
    return catalog.filter((item) => !key || searchKey(item.name).includes(key)).slice(0, 30);
  }, [catalog, query]);
  const filteredModels = useMemo(() => {
    const key = searchKey(query.trim());
    return (make?.models ?? []).filter((item) => !key || searchKey(item).includes(key)).slice(0, 30);
  }, [make, query]);

  function showPicker(kind: 'make' | 'model') {
    setQuery('');
    setOpen(kind);
  }

  return (
    <View style={styles.fields}>
      <Text style={styles.label}>Marque et modèle (facultatif)</Text>
      {manual ? <>
        <TextInput accessibilityLabel="Marque et modèle" value={value} editable={!disabled} maxLength={100}
          onChangeText={onChange} placeholder="Ex. Toyota Corolla" style={styles.input} />
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => {
          setManual(false);
          setMake(null);
          onChange('');
        }} style={styles.catalogAction}>
          <Text style={styles.catalogActionText}>Choisir une marque et un modèle</Text>
        </Pressable>
      </> : <>
        <Pressable accessibilityRole="button" accessibilityLabel="Choisir une marque" disabled={disabled}
          onPress={() => showPicker('make')} style={styles.catalogSelect}>
          <Text style={make ? styles.catalogSelectedText : styles.catalogPlaceholder}>{make?.name ?? 'Choisir une marque'}</Text>
          <Text style={styles.catalogChevron}>⌄</Text>
        </Pressable>
        {make && <Pressable accessibilityRole="button" accessibilityLabel="Choisir un modèle" disabled={disabled}
          onPress={() => showPicker('model')} style={styles.catalogSelect}>
          <Text style={value ? styles.catalogSelectedText : styles.catalogPlaceholder}>
            {value ? value.slice(make.name.length).trim() : 'Choisir un modèle'}
          </Text>
          <Text style={styles.catalogChevron}>⌄</Text>
        </Pressable>}
        {open && <View style={styles.catalogMenu}>
          <TextInput accessibilityLabel={open === 'make' ? 'Rechercher une marque' : 'Rechercher un modèle'}
            autoCapitalize="none" autoCorrect={false} value={query} onChangeText={setQuery}
            placeholder={open === 'make' ? 'Rechercher une marque…' : 'Rechercher un modèle…'} style={styles.catalogSearch} />
          <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={styles.catalogResults}>
            {(open === 'make' ? filteredMakes.map((item) => item.name) : filteredModels).map((item) => (
              <Pressable key={item} accessibilityRole="button" onPress={() => {
                if (open === 'make') {
                  const selected = catalog.find((candidate) => candidate.name === item) ?? null;
                  setMake(selected);
                  onChange('');
                } else if (make) {
                  onChange(`${make.name} ${item}`);
                }
                setOpen(null);
                setQuery('');
              }} style={styles.catalogOption}>
                <Text style={styles.catalogOptionText}>{item}</Text>
              </Pressable>
            ))}
            {open === 'make' && !filteredMakes.length && <Text style={styles.catalogHint}>Aucune marque correspondante.</Text>}
            {open === 'model' && !filteredModels.length && <Text style={styles.catalogHint}>Aucun modèle correspondant.</Text>}
          </ScrollView>
          <Pressable accessibilityRole="button" onPress={() => { setOpen(null); setQuery(''); }} style={styles.catalogAction}>
            <Text style={styles.catalogActionText}>Fermer la liste</Text>
          </Pressable>
        </View>}
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => {
          setOpen(null);
          setManual(true);
          setMake(null);
          setQuery('');
          onChange('');
        }} style={styles.catalogAction}>
          <Text style={styles.catalogActionText}>Autre marque ou modèle — saisir manuellement</Text>
        </Pressable>
        {catalogStatus === 'loading' && <Text style={styles.catalogHint}>Chargement du catalogue…</Text>}
        {catalogStatus === 'unavailable' && <Text style={styles.catalogHint}>
          Catalogue indisponible. Réessaie avec Internet ou saisis les informations manuellement.
        </Text>}
        {catalogStatus === 'ready' && <Pressable accessibilityRole="link" onPress={() => {
          void Linking.openURL('https://vehiclesdb.com').catch(() => {});
        }}>
          <Text style={styles.catalogCredit}>
            Données : VehiclesDB {VEHICLE_CATALOG_VERSION} · vehiclesdb.com · utilisable hors connexion après chargement
          </Text>
        </Pressable>}
      </>}
    </View>
  );
}

function LoadingNoteInput({ value, editable, onChange }: {
  value: string; editable: boolean; onChange: (value: string) => void;
}) {
  return (
    <>
      <Text style={styles.label}>N° de bon de chargement</Text>
      <TextInput
        accessibilityLabel="N° de bon de chargement" value={value} editable={editable}
        onChangeText={onChange} autoCorrect={false} autoCapitalize="characters" maxLength={64}
        placeholder="Ex. BOTP001" style={styles.input}
      />
    </>
  );
}

export function EditVehiclePanel({ visit, onSave, onRemove, onClose }: {
  visit: Vehicle; onSave: (details: DetailsForm) => Promise<void>;
  onRemove?: (action: 'entry' | EntryPhotoKind) => Promise<void>; onClose: () => void;
}) {
  const [value, setValue] = useState(() => detailsForm(visit));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removal, setRemoval] = useState<'entry' | EntryPhotoKind | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const working = useRef(false);

  async function run(operation: () => Promise<void>, failure: string) {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : failure);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return (
    <Panel title={`Fiche · ${visit.plate}`} onClose={() => { if (!working.current) onClose(); }}>
      <VehicleDetailsFields value={value} onChange={setValue} disabled={busy || !!removal} includeNote />
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Choice label="Enregistrer la fiche" disabled={busy || !!removal} selected onPress={() => void run(async () => {
        await onSave(value);
        onClose();
      }, 'Enregistrement impossible.')} />
      {photoRemoved && <Text accessibilityLiveRegion="polite">Photo supprimée.</Text>}
      {onRemove && (removal ? <>
        <Text style={styles.label}>{removal === 'entry'
          ? `Supprimer définitivement l’entrée de ${visit.plate} ? Elle sera retirée du registre et des rapports.`
          : `Supprimer définitivement la photo ${removal === 'key' ? 'du numéro de clé' : 'de la plaque'} de ${visit.plate} ?`}</Text>
        <Choice label="Confirmer la suppression" destructive disabled={busy} onPress={() => void run(async () => {
          await onRemove(removal);
          if (removal === 'entry') onClose();
          else {
            setRemoval(null);
            setPhotoRemoved(true);
          }
        }, 'Suppression impossible.')} />
        <Choice label="Annuler la suppression" disabled={busy} onPress={() => {
          setRemoval(null);
          setError('');
        }} />
      </> : <>
        {(visit.photoUri || visit.expectsPhoto) && (
          <Choice label="Supprimer la photo de la plaque" destructive disabled={busy} onPress={() => {
            setError('');
            setRemoval('plate');
          }} />
        )}
        {(visit.keyPhotoUri || visit.expectsKeyPhoto) && (
          <Choice label="Supprimer la photo du numéro de clé" destructive disabled={busy} onPress={() => {
            setError('');
            setRemoval('key');
          }} />
        )}
        <Choice label="Supprimer l’entrée" destructive disabled={busy} onPress={() => {
          setError('');
          setRemoval('entry');
        }} />
      </>)}
    </Panel>
  );
}

function vehicleLine(visit: Vehicle) {
  return `${visit.plate} · ${visit.makeModel || 'Marque à compléter'} · Allée ${visit.aisle || '—'} · Clé ${visit.keyNumber || '—'}`;
}

export function ExitReportPanel({ vehicles, asOf, onClose }: {
  vehicles: Vehicle[]; asOf: number; onClose: () => void;
}) {
  const [date, setDate] = useState(() => billingDate(asOf));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const rows = validBillingDate(date)
    ? vehicles.filter((visit) => visit.exitAt && billingDate(visit.exitAt, visit.exitTimeKnown) === date)
      .sort((a, b) => (a.loadingNote ?? '').localeCompare(b.loadingNote ?? '', 'fr') || a.plate.localeCompare(b.plate))
    : [];

  async function print() {
    setBusy(true);
    setError('');
    try {
      await exportExitReport(date, rows);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Impossible de générer le rapport.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel title="Rapport des sorties" onClose={onClose}>
      <Text style={styles.label}>Date de sortie</Text>
      <TextInput
        accessibilityLabel="Date de sortie" placeholder="AAAA-MM-JJ" maxLength={10}
        value={date} onChangeText={setDate} style={styles.input}
      />
      {!validBillingDate(date) && <Text style={styles.error}>Saisis une date au format AAAA-MM-JJ.</Text>}
      <Text>{rows.length} véhicule(s) sorti(s)</Text>
      {rows.map((visit, index) => (
        <View key={visit.id} style={styles.fields}>
          {(index === 0 || (rows[index - 1].loadingNote ?? '') !== (visit.loadingNote ?? '')) && (
            <Text style={styles.label}>{visit.loadingNote || 'Sans bon de chargement'}</Text>
          )}
          <Text>{vehicleLine(visit)}</Text>
        </View>
      ))}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Choice label="Imprimer / exporter en PDF" onPress={() => void print()} disabled={busy || !rows.length} selected />
    </Panel>
  );
}

const styles = StyleSheet.create({
  fields: { gap: 6 },
  label: { color: COLORS.ink, fontWeight: '700' },
  input: { backgroundColor: COLORS.white, color: COLORS.ink, borderColor: COLORS.border, borderWidth: 1, borderRadius: 10, padding: 11 },
  catalogSelect: { minHeight: 44, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: COLORS.white, borderColor: COLORS.border, borderWidth: 1, borderRadius: 10 },
  catalogSelectedText: { color: COLORS.ink },
  catalogPlaceholder: { color: COLORS.muted },
  catalogChevron: { color: COLORS.orangeDark, fontSize: 18, fontWeight: '700' },
  catalogMenu: { gap: 6, padding: 8, backgroundColor: COLORS.neutral, borderColor: COLORS.border, borderWidth: 1, borderRadius: 10 },
  catalogSearch: { backgroundColor: COLORS.white, color: COLORS.ink, borderColor: COLORS.border, borderWidth: 1, borderRadius: 8, padding: 10 },
  catalogResults: { maxHeight: 190 },
  catalogOption: { minHeight: 38, justifyContent: 'center', paddingHorizontal: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: COLORS.border },
  catalogOptionText: { color: COLORS.ink },
  catalogHint: { color: COLORS.muted, fontSize: 12 },
  catalogCredit: { color: COLORS.muted, fontSize: 11 },
  catalogAction: { minHeight: 36, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 3 },
  catalogActionText: { color: COLORS.orangeDark, fontWeight: '700', fontSize: 13 },
  aisles: { flexDirection: 'row', flexWrap: 'wrap', gap: 5 },
  aisle: { alignItems: 'center', justifyContent: 'center', width: 38, minHeight: 38, backgroundColor: COLORS.white, borderRadius: 8, borderWidth: 1, borderColor: COLORS.border },
  selected: { backgroundColor: COLORS.orangeTint, borderColor: COLORS.orange },
  error: { color: COLORS.error },
});

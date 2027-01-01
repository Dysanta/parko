import { ActivityTextInput as TextInput } from './sessionActivity';
import { useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import { billingDate, validBillingDate } from './billing';
import { exportExitReport } from './billingDocument';
import type { Vehicle } from './cloudRegister';
import { AISLES, detailsForm, VEHICLE_MAKES, type DetailsForm } from './vehicleDetails';
import { COLORS } from './theme';
import type { StoredEntryPhotoKind } from './entryOcr';
import { VEHICLE_CATALOG } from './vehicleCatalog';
import { EntryDateTimeControl } from './EntryDateTimeControl';

export function VehicleDetailsFields({ value, onChange, disabled, includeNote, includeModel, includeKey = true,
  includeAisle = true, includeMakeModel = true, keyInput, keyActions, makeModelActions }: {
  value: DetailsForm; onChange: (value: DetailsForm) => void; disabled: boolean; includeNote?: boolean; includeModel?: boolean;
  includeKey?: boolean; includeAisle?: boolean; includeMakeModel?: boolean;
  keyInput?: Ref<ComponentRef<typeof TextInput>>; keyActions?: ReactNode; makeModelActions?: ReactNode;
}) {
  const [makeMenuOpen, setMakeMenuOpen] = useState(false);
  const [makeQuery, setMakeQuery] = useState('');
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const catalog = VEHICLE_CATALOG;
  const normalizeCatalogName = (name: string) => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .trim().toLocaleLowerCase('fr').replace(/[^\p{L}\p{N}]/gu, '');
  const availableMakes = Array.from(new Set([...VEHICLE_MAKES, ...catalog.map((make) => make.name)]))
    .sort((a, b) => a.localeCompare(b));
  const normalizedQuery = makeQuery.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr');
  const filteredMakes = availableMakes.filter((make) =>
    make.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr').includes(normalizedQuery),
  );
  const exactMakeExists = availableMakes.some((make) => normalizeCatalogName(make) === normalizeCatalogName(makeQuery));
  const selectedMake = catalog.find((make) => normalizeCatalogName(make.name) === normalizeCatalogName(value.makeModel));
  const normalizedModelQuery = normalizeCatalogName(modelQuery);
  const filteredModels = (selectedMake?.models ?? []).filter((model) => normalizeCatalogName(model).includes(normalizedModelQuery));
  const exactModelExists = (selectedMake?.models ?? []).some((model) => normalizeCatalogName(model) === normalizedModelQuery);

  function selectMake(make: string) {
    onChange({ ...value, makeModel: make, model: normalizeCatalogName(make) === normalizeCatalogName(value.makeModel) ? value.model : '' });
    setMakeQuery('');
    setMakeMenuOpen(false);
    setModelQuery('');
    setModelMenuOpen(false);
  }

  return (
    <View style={styles.fields}>
      {includeKey && <>
        <Text style={styles.label}>N° de clé</Text>
        <TextInput
          ref={keyInput} accessibilityLabel="N° de clé" value={value.keyNumber} editable={!disabled} autoCapitalize="characters"
          autoCorrect={false} maxLength={32} onChangeText={(keyNumber) => onChange({ ...value, keyNumber })}
          placeholder="Ex. 007" placeholderTextColor={COLORS.muted} style={styles.input}
        />
        {keyActions}
      </>}
      {includeAisle && <>
        <Text style={styles.label}>Allée / zone</Text>
        <View style={styles.aisles}>
          {AISLES.map((aisle) => (
            <Pressable
              key={aisle} accessibilityRole="button" accessibilityLabel={`Allée ${aisle}`}
              accessibilityState={{ selected: value.aisle === aisle, disabled }}
              disabled={disabled} onPress={() => onChange({ ...value, aisle })}
              style={[styles.aisle, value.aisle === aisle && styles.selected, disabled && styles.disabled]}
            >
              <Text style={styles.aisleText}>{aisle}</Text>
            </Pressable>
          ))}
        </View>
      </>}
      {includeMakeModel && <>
        <Text style={styles.label}>Marque (facultatif)</Text>
        <Pressable
          accessibilityRole="button" accessibilityLabel={value.makeModel ? `Marque : ${value.makeModel}` : 'Choisir une marque'}
          accessibilityState={{ selected: !!value.makeModel, disabled }}
          disabled={disabled}
          onPress={() => {
            setMakeQuery('');
            setMakeMenuOpen((open) => !open);
          }}
          style={styles.catalogSelect}
        >
          <Text style={value.makeModel ? styles.catalogSelectedText : styles.catalogPlaceholder}>
            {value.makeModel || 'Choisir une marque'}
          </Text>
          <Text style={styles.catalogChevron}>{makeMenuOpen ? '⌃' : '⌄'}</Text>
        </Pressable>
        {makeMenuOpen && (
          <View style={styles.catalogMenu}>
            <TextInput
              accessibilityLabel="Rechercher une marque"
              autoCapitalize="words"
              autoCorrect={false}
              editable={!disabled}
              onChangeText={setMakeQuery}
              placeholder="Rechercher une marque"
              placeholderTextColor={COLORS.muted}
              style={styles.catalogSearch}
              value={makeQuery}
            />
            <ScrollView style={styles.catalogResults} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              {filteredMakes.map((make) => (
                <Pressable
                  key={make}
                  accessibilityRole="button"
                  accessibilityState={{ selected: value.makeModel === make, disabled }}
                  disabled={disabled}
                  onPress={() => selectMake(make)}
                  style={[styles.catalogOption, value.makeModel === make && styles.selected]}
                >
                  <Text style={styles.catalogOptionText}>{make}</Text>
                </Pressable>
              ))}
              {normalizedQuery.length > 0 && !exactMakeExists && (
                <Pressable
                  accessibilityRole="button"
                  disabled={disabled}
                  onPress={() => selectMake(makeQuery.trim())}
                  style={styles.catalogOption}
                >
                  <Text style={styles.catalogOptionText}>Utiliser « {makeQuery.trim()} »</Text>
                </Pressable>
              )}
              {filteredMakes.length === 0 && normalizedQuery.length === 0 && (
                <Text style={styles.catalogHint}>Aucune marque disponible.</Text>
              )}
            </ScrollView>
            {value.makeModel !== '' && (
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => selectMake('')} style={styles.catalogAction}>
                <Text style={styles.catalogActionText}>Effacer la marque</Text>
              </Pressable>
            )}
          </View>
        )}
      </>}
      {includeMakeModel && includeModel && value.makeModel.trim() ? <>
        <Text style={styles.label}>Modèle (facultatif)</Text>
        <Pressable
            accessibilityRole="button"
            accessibilityLabel={value.model ? `Modèle : ${value.model}` : 'Choisir un modèle (facultatif)'}
            accessibilityState={{ selected: !!value.model, disabled }}
            disabled={disabled}
            onPress={() => {
              setModelQuery('');
              setModelMenuOpen((open) => !open);
            }}
            style={[styles.catalogSelect, disabled && styles.disabled]}
          >
            <Text style={value.model ? styles.catalogSelectedText : styles.catalogPlaceholder}>
              {value.model || (selectedMake ? 'Choisir ou saisir un modèle (facultatif)' : 'Saisir un modèle (facultatif)')}
            </Text>
            <Text style={styles.catalogChevron}>{modelMenuOpen ? '⌃' : '⌄'}</Text>
          </Pressable>
        {modelMenuOpen && <View style={styles.catalogMenu}>
            <TextInput
              accessibilityLabel={`Rechercher ou saisir un modèle${selectedMake ? ` ${selectedMake.name}` : ''}`}
              autoCapitalize="words"
              autoCorrect={false}
              editable={!disabled}
              onChangeText={setModelQuery}
              placeholder="Rechercher un modèle"
              placeholderTextColor={COLORS.muted}
              style={styles.catalogSearch}
              value={modelQuery}
            />
            <ScrollView style={styles.catalogResults} keyboardShouldPersistTaps="handled" nestedScrollEnabled>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: value.model === '', disabled }}
                disabled={disabled}
                onPress={() => {
                  onChange({ ...value, model: '' });
                  setModelMenuOpen(false);
                }}
                style={[styles.catalogOption, value.model === '' && styles.selected]}
              >
                <Text style={styles.catalogOptionText}>Sans modèle</Text>
              </Pressable>
              {filteredModels.map((model) => (
                <Pressable
                  key={model}
                  accessibilityRole="button"
                  accessibilityState={{ selected: value.model === model, disabled }}
                  disabled={disabled}
                  onPress={() => {
                    onChange({ ...value, model });
                    setModelMenuOpen(false);
                  }}
                  style={[styles.catalogOption, value.model === model && styles.selected]}
                >
                  <Text style={styles.catalogOptionText}>{model}</Text>
                </Pressable>
              ))}
              {modelQuery.trim() && !exactModelExists && (
                <Pressable accessibilityRole="button" disabled={disabled}
                  onPress={() => {
                    onChange({ ...value, model: modelQuery.trim() });
                    setModelMenuOpen(false);
                    setModelQuery('');
                  }} style={styles.catalogOption}>
                  <Text style={styles.catalogOptionText}>Ajouter « {modelQuery.trim()} »</Text>
                </Pressable>
              )}
              {filteredModels.length === 0 && (
                !modelQuery.trim() && <Text style={styles.catalogHint}>Aucun modèle dans le catalogue pour cette marque.</Text>
              )}
            </ScrollView>
          </View>}
        <Text
          accessibilityRole="link"
          onPress={() => { void Linking.openURL('https://vehiclesdb.com'); }}
          style={styles.catalogCredit}
        >
          Données des modèles : VehiclesDB (CC BY 4.0)
        </Text>
      </> : null}
      {includeModel && makeModelActions}
      {includeNote && (
        <LoadingNoteInput value={value.loadingNote} editable={!disabled}
          onChange={(loadingNote) => onChange({ ...value, loadingNote })} />
      )}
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
        placeholder="Ex. BOTP001" placeholderTextColor={COLORS.muted} style={styles.input}
      />
    </>
  );
}

export function EditVehiclePanel({ visit, onSave, onRemove, onClose, canManage }: {
  visit: Vehicle; onSave: (details: DetailsForm) => Promise<void>;
  onRemove?: (action: 'entry' | StoredEntryPhotoKind) => Promise<void>; onClose: () => void; canManage: boolean;
}) {
  const [value, setValue] = useState(() => detailsForm(visit));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removal, setRemoval] = useState<'entry' | StoredEntryPhotoKind | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const working = useRef(false);
  const entryDate = value.entryAt ?? visit.entryAt;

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
      {canManage && <>
        <Text style={styles.label}>Plaque d’immatriculation</Text>
        <TextInput accessibilityLabel="Plaque d’immatriculation" value={value.plate ?? visit.plate} editable={!busy}
          autoCapitalize="characters" autoCorrect={false} maxLength={32}
          onChangeText={(plate) => setValue({ ...value, plate })} style={[styles.input, styles.plateInput]} />
        <Text style={styles.label}>Date et heure d’entrée</Text>
        <EntryDateTimeControl value={entryDate} disabled={busy}
          onChange={(entryAt) => setValue({ ...value, entryAt })} />
      </>}
      <VehicleDetailsFields value={value} onChange={setValue} disabled={busy || !!removal} includeNote includeModel />
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Choice label="Enregistrer la fiche" disabled={busy || !!removal} selected onPress={() => void run(async () => {
        await onSave(value);
        onClose();
      }, 'Enregistrement impossible.')} />
      {photoRemoved && <Text accessibilityLiveRegion="polite" style={styles.statusNote}>Photo supprimée.</Text>}
      {onRemove && (removal ? <View style={styles.dangerBox}>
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
      </View> : <>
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
      <Text style={styles.summaryCount}>{rows.length} véhicule(s) sorti(s)</Text>
      {rows.map((visit, index) => (
        <View key={visit.id} style={styles.exitCard}>
          {(index === 0 || (rows[index - 1].loadingNote ?? '') !== (visit.loadingNote ?? '')) && (
            <Text style={styles.groupTitle}>{visit.loadingNote || 'Sans bon de chargement'}</Text>
          )}
          <Text style={styles.vehicleRowText}>{vehicleLine(visit)}</Text>
        </View>
      ))}
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <Choice label="Imprimer / exporter en PDF" onPress={() => void print()} disabled={busy || !rows.length} selected />
    </Panel>
  );
}

const styles = StyleSheet.create({
  fields: { gap: 8 },
  label: { color: COLORS.ink, fontSize: 12, fontWeight: '800', marginTop: 4 },
  input: {
    minHeight: 46,
    backgroundColor: COLORS.white,
    color: COLORS.ink,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
  },
  plateInput: { fontSize: 16, fontWeight: '800', letterSpacing: 0.8 },
  catalogSelect: {
    minHeight: 46,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
  },
  catalogSelectedText: { color: COLORS.ink, fontSize: 14, fontWeight: '700' },
  catalogPlaceholder: { color: COLORS.muted, fontSize: 14 },
  catalogChevron: { color: COLORS.orangeDark, fontSize: 18, fontWeight: '800' },
  catalogMenu: {
    gap: 8,
    padding: 10,
    backgroundColor: COLORS.neutral,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
  },
  catalogSearch: {
    minHeight: 44,
    backgroundColor: COLORS.white,
    color: COLORS.ink,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  catalogResults: { maxHeight: 200 },
  catalogOption: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderRadius: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COLORS.border,
  },
  catalogOptionText: { color: COLORS.ink, fontSize: 13, fontWeight: '600' },
  catalogHint: { color: COLORS.muted, fontSize: 12, paddingVertical: 6 },
  catalogCredit: { color: COLORS.muted, fontSize: 11, textDecorationLine: 'underline', paddingVertical: 3 },
  catalogAction: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 6 },
  catalogActionText: { color: COLORS.orangeDark, fontWeight: '800', fontSize: 13 },
  aisles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  aisle: {
    flex: 1,
    minWidth: 56,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    backgroundColor: COLORS.white,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  aisleText: { color: COLORS.ink, fontSize: 15, fontWeight: '900' },
  selected: { backgroundColor: COLORS.orangeTint, borderColor: COLORS.orange },
  disabled: { opacity: 0.55 },
  statusNote: { color: COLORS.muted, fontSize: 12, fontWeight: '700' },
  dangerBox: {
    gap: 8,
    padding: 12,
    borderRadius: 14,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  summaryCount: { color: COLORS.ink, fontSize: 13, fontWeight: '800' },
  exitCard: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  groupTitle: { color: COLORS.orangeDark, fontSize: 12, fontWeight: '800' },
  vehicleRowText: { color: COLORS.ink, fontSize: 13, fontWeight: '600' },
  error: { color: COLORS.error, fontWeight: '700' },
});

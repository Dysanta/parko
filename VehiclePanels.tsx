import { ActivityTextInput as TextInput } from './sessionActivity';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type Ref } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import { billingDate, validBillingDate } from './billing';
import { exportExitReport } from './billingDocument';
import type { Vehicle } from './cloudRegister';
import { AISLES, detailsForm, normalizeReference, VEHICLE_MAKES, type DetailsForm } from './vehicleDetails';
import { COLORS } from './theme';
import type { EntryPhotoKind } from './entryOcr';

export function VehicleDetailsFields({ value, onChange, disabled, includeNote, keyInput, keyActions }: {
  value: DetailsForm; onChange: (value: DetailsForm) => void; disabled: boolean; includeNote?: boolean;
  keyInput?: Ref<ComponentRef<typeof TextInput>>; keyActions?: ReactNode;
}) {
  const [makeMenuOpen, setMakeMenuOpen] = useState(false);
  const [makeQuery, setMakeQuery] = useState('');
  const normalizedQuery = makeQuery.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr');
  const filteredMakes = VEHICLE_MAKES.filter((make) =>
    make.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr').includes(normalizedQuery),
  );
  const exactMakeExists = VEHICLE_MAKES.some((make) =>
    make.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr') === normalizedQuery,
  );

  function selectMake(make: string) {
    onChange({ ...value, makeModel: make });
    setMakeQuery('');
    setMakeMenuOpen(false);
  }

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
            style={styles.catalogSearch}
            value={makeQuery}
          />
          <ScrollView style={styles.catalogResults} keyboardShouldPersistTaps="handled">
            {filteredMakes.map((make) => (
              <Pressable
                key={make}
                accessibilityRole="button"
                accessibilityState={{ selected: value.makeModel === make, disabled }}
                disabled={disabled}
                onPress={() => selectMake(make)}
                style={styles.catalogOption}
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
        placeholder="Ex. BOTP001" style={styles.input}
      />
    </>
  );
}

export function EditVehiclePanel({ visit, onSave, onRemove, onClose, canManage }: {
  visit: Vehicle; onSave: (details: DetailsForm) => Promise<void>;
  onRemove?: (action: 'entry' | EntryPhotoKind) => Promise<void>; onClose: () => void; canManage: boolean;
}) {
  const [value, setValue] = useState(() => detailsForm(visit));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [removal, setRemoval] = useState<'entry' | EntryPhotoKind | null>(null);
  const [photoRemoved, setPhotoRemoved] = useState(false);
  const working = useRef(false);
  const entryDate = value.entryAt ?? visit.entryAt;
  const entryDateInput = (() => {
    const date = new Date(entryDate);
    if (Number.isNaN(date.getTime())) return entryDate.slice(0, 16).replace('T', ' ');
    const pad = (part: number) => String(part).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  })();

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
          onChangeText={(plate) => setValue({ ...value, plate })} style={styles.input} />
        <Text style={styles.label}>Date et heure d’entrée (AAAA-MM-JJ HH:MM)</Text>
        <TextInput accessibilityLabel="Date et heure d’entrée" value={entryDateInput}
          editable={!busy} onChangeText={(entryAt) => setValue({ ...value, entryAt })} placeholder="2026-11-27 14:30" style={styles.input} />
      </>}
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

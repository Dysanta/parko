import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import { SERVICES, type ServiceKind } from './billing';
import type { CloudRegister } from './cloudRegister';
import { formatReleaseNumber } from './loadingNote';
import { COLORS } from './theme';

const deletionLabels = {
  entree_supprimee: 'Entrée supprimée',
  bon_supprime: 'Bon de sortie supprimé',
  photo_supprimee: 'Photo supprimée',
  reference_photo_retiree: 'Référence de photo retirée',
  prestation_retiree: 'Prestation retirée',
};

type AuditRow = {
  id: number;
  action: keyof typeof deletionLabels;
  reference: string;
  actor_id: string | null;
  actor_email: string | null;
  recorded_at: string;
  details: {
    plate?: string | null;
    model?: string | null;
    loadingReference?: string;
    lot?: string | null;
    plates?: (string | null)[] | null;
    serviceKind?: ServiceKind;
    performedOn?: string;
    objectPath?: string;
    photoKind?: 'plate' | 'key';
  } | null;
};

const pageSize = 25;

export function DeletionAuditPanel({ cloud, onClose }: { cloud: CloudRegister; onClose: () => void }) {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [before, setBefore] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError(null);
      try {
        let query = cloud.client.from('parking_audit')
          .select('id,action,reference,actor_id,actor_email,recorded_at,details')
          .eq('parking_id', cloud.parkingId).in('action', Object.keys(deletionLabels))
          .order('id', { ascending: false }).limit(pageSize + 1);
        if (before !== undefined) query = query.lt('id', before);
        const result = await query.abortSignal(controller.signal).returns<AuditRow[]>();
        if (result.error?.code === '42703') throw new Error('Applique la migration Supabase 013 pour ouvrir le journal.');
        if (result.error) throw new Error(result.error.message);
        if (controller.signal.aborted) return;
        const page = result.data.slice(0, pageSize);
        setRows((previous) => before === undefined ? page : [...previous, ...page]);
        setHasMore(result.data.length > pageSize);
      } catch (problem) {
        if (!controller.signal.aborted) {
          setError(problem instanceof Error ? problem.message : 'Impossible de lire le journal des suppressions.');
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [cloud, before, attempt]);

  return (
    <Panel title="Journal des suppressions" onClose={onClose}>
      {rows.map((row) => {
        const details = row.details;
        const reference = row.action === 'bon_supprime' ? `N° ${formatReleaseNumber(Number(row.reference))}` : row.reference;
        const subject = [details?.plate, details?.model, details?.serviceKind && SERVICES[details.serviceKind]?.label]
          .filter(Boolean).join(' · ');
        const loadingNote = [details?.loadingReference && `Chargement ${details.loadingReference}`,
          details?.lot && `Lot ${details.lot}`].filter(Boolean).join(' · ');
        return (
          <View key={row.id} style={styles.row}>
            <Text style={styles.title}>{details?.photoKind === 'key'
              ? row.action === 'photo_supprimee' ? 'Photo du numéro de clé supprimée' : 'Référence de photo de clé retirée'
              : deletionLabels[row.action]}</Text>
            <Text selectable style={styles.text}>{subject || reference}</Text>
            {subject ? <Text selectable style={styles.detail}>Réf. {reference}</Text> : null}
            {loadingNote ? <Text style={styles.detail}>{loadingNote}</Text> : null}
            {details?.plates?.length ? <Text style={styles.detail}>{details.plates.filter(Boolean).join(', ')}</Text> : null}
            {details?.performedOn ? <Text style={styles.detail}>Prestation du {details.performedOn}</Text> : null}
            <Text style={styles.detail}>{new Date(row.recorded_at).toLocaleString('fr-FR')}</Text>
            <Text selectable style={styles.detail}>Par {row.actor_email || row.actor_id || 'une opération technique sans compte PARKO'}</Text>
          </View>
        );
      })}
      {loading && <ActivityIndicator color={COLORS.ink} accessibilityLabel="Chargement du journal" />}
      {error ? <>
        <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
        <Choice label="Réessayer" onPress={() => setAttempt((value) => value + 1)} disabled={loading} />
      </> : !loading && rows.length === 0 && <Text style={styles.detail}>Aucune suppression enregistrée.</Text>}
      {hasMore && !error && <Choice label="Afficher les suppressions précédentes" disabled={loading}
        onPress={() => setBefore(rows[rows.length - 1].id)} />}
    </Panel>
  );
}

const styles = StyleSheet.create({
  row: { gap: 4, padding: 12, borderWidth: 1, borderColor: COLORS.border, borderRadius: 10 },
  title: { color: COLORS.ink, fontSize: 16, fontWeight: '800' },
  text: { color: COLORS.ink, fontWeight: '600' },
  detail: { color: COLORS.muted, fontSize: 13 },
  error: { color: COLORS.error },
});

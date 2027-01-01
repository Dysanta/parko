import type { User } from '@supabase/supabase-js';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import type { CloudRegister, ParkingAccess } from './cloudRegister';
import { ActivityTextInput as TextInput } from './sessionActivity';
import { COLORS } from './theme';
import { photoMetrics } from './photoMetrics';

export type ParkingProfile = {
  displayName: string;
  email?: string;
  role: ParkingAccess['role'];
};

export function readParkingProfile(user: Pick<User, 'email' | 'user_metadata'>, role: ParkingProfile['role']): ParkingProfile {
  const name = ['display_name', 'displayName', 'name', 'full_name', 'fullName']
    .map((key) => user.user_metadata?.[key])
    .find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
  return { displayName: name?.trim() || user.email || 'Compte PARKO', email: user.email, role };
}

export function ProfileButton({ profile, onPress }: { profile: ParkingProfile; onPress: () => void }) {
  const initials = profile.displayName.split(/\s+/).slice(0, 2)
    .map((name) => Array.from(name)[0]).join('').toLocaleUpperCase('fr');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Profil de ${profile.displayName}`}
      onPress={onPress} style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <View style={styles.avatar}>
        <Text style={styles.initials}>{initials}</Text>
      </View>
      <Text numberOfLines={1} style={styles.shortName}>{profile.displayName}</Text>
    </Pressable>
  );
}

export function ProfilePanel({ profile, cloud, onClose, onSignOut, onOpenAudit }: {
  profile: ParkingProfile;
  cloud?: CloudRegister;
  onClose: () => void;
  onSignOut: () => void;
  onOpenAudit?: () => void;
}) {
  const [changingPassword, setChangingPassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [showPhotoMetrics, setShowPhotoMetrics] = useState(false);

  async function savePassword() {
    if (!cloud || passwordBusy) return;
    setPasswordError('');
    setPasswordSuccess('');
    if (!currentPassword) return setPasswordError('Saisis ton mot de passe actuel.');
    if (newPassword.length < 8) return setPasswordError('Le nouveau mot de passe doit contenir au moins 8 caractères.');
    if (newPassword !== confirmPassword) return setPasswordError('Les deux mots de passe ne correspondent pas.');
    setPasswordBusy(true);
    try {
      const { error } = await cloud.client.auth.updateUser({ password: newPassword, current_password: currentPassword });
      if (error) throw error;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordSuccess('Mot de passe modifié.');
      setChangingPassword(false);
    } catch (problem) {
      setPasswordError(problem instanceof Error ? problem.message : 'Le mot de passe n’a pas pu être modifié.');
    } finally {
      setPasswordBusy(false);
    }
  }

  return (
    <Panel title="Mon profil" onClose={onClose} compact>
      <View style={styles.card}>
        <Text style={styles.name}>{profile.displayName}</Text>
        {profile.email && profile.email !== profile.displayName && <Text selectable style={styles.detail}>{profile.email}</Text>}
        <View style={styles.roleBadge}>
          <Text style={styles.roleText}>{profile.role === 'responsable' ? 'Responsable du parking' : 'Agent du parking'}</Text>
        </View>
      </View>
      {onOpenAudit && <Choice label="Journal des suppressions" onPress={onOpenAudit} />}
      {!changingPassword && <Choice label={showPhotoMetrics ? 'Masquer les statistiques photo' : 'Statistiques de lecture des photos'}
        onPress={() => setShowPhotoMetrics(!showPhotoMetrics)} />}
      {!changingPassword && showPhotoMetrics && <View style={styles.card}>
        <Text style={styles.detail}>Depuis l’ouverture sur cet appareil · {photoMetrics().length ? 'Les préremplissages restent à vérifier.' : 'Aucune lecture.'}</Text>
        {photoMetrics().map((row) => <Text key={row.subject} style={styles.detail}>
          {row.subject} · {row.filled}/{row.reads} préremplis · {row.assisted} à confirmer · {row.failures} échecs · {row.meanMs} ms en moyenne
        </Text>)}
      </View>}
      {cloud && !changingPassword && <Choice label="Changer le mot de passe" onPress={() => {
        setPasswordError('');
        setPasswordSuccess('');
        setChangingPassword(true);
      }} />}
      {changingPassword && cloud && <View style={styles.passwordForm}>
        <Text style={styles.detail}>Confirme ton mot de passe actuel puis choisis-en un nouveau.</Text>
        <TextInput accessibilityLabel="Mot de passe actuel" autoComplete="current-password" editable={!passwordBusy}
          placeholder="Mot de passe actuel" secureTextEntry style={styles.passwordInput} value={currentPassword}
          onChangeText={setCurrentPassword} />
        <TextInput accessibilityLabel="Nouveau mot de passe" autoComplete="new-password" editable={!passwordBusy}
          placeholder="Nouveau mot de passe · 8 caractères minimum" secureTextEntry style={styles.passwordInput}
          value={newPassword} onChangeText={setNewPassword} />
        <TextInput accessibilityLabel="Confirmer le nouveau mot de passe" autoComplete="new-password" editable={!passwordBusy}
          placeholder="Confirmer le nouveau mot de passe" secureTextEntry style={styles.passwordInput}
          value={confirmPassword} onChangeText={setConfirmPassword} />
        {passwordError ? <Text accessibilityRole="alert" style={styles.passwordError}>{passwordError}</Text> : null}
        <Choice label={passwordBusy ? 'Modification…' : 'Enregistrer le nouveau mot de passe'} disabled={passwordBusy}
          selected onPress={() => void savePassword()} />
        <Choice label="Annuler" disabled={passwordBusy} onPress={() => {
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
          setChangingPassword(false);
        }} />
      </View>}
      {passwordSuccess ? <Text accessibilityLiveRegion="polite" style={styles.passwordSuccess}>{passwordSuccess}</Text> : null}
      <Choice label="Se déconnecter" onPress={onSignOut} />
    </Panel>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
    minWidth: 44,
    minHeight: 44,
    maxWidth: 240,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  pressed: { opacity: 0.8 },
  avatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.orangeTint,
    borderWidth: 1,
    borderColor: COLORS.orange,
    alignItems: 'center',
    justifyContent: 'center',
  },
  initials: { color: COLORS.orangeDark, fontWeight: '800', fontSize: 12 },
  shortName: { color: COLORS.ink, fontSize: 12, fontWeight: '700', flexShrink: 1 },
  card: {
    backgroundColor: COLORS.white,
    borderColor: COLORS.border,
    borderWidth: 1,
    borderRadius: 14,
    padding: 14,
    gap: 6,
  },
  name: { color: COLORS.ink, fontSize: 18, fontWeight: '800' },
  detail: { color: COLORS.muted, fontSize: 14 },
  passwordForm: { gap: 8 },
  passwordInput: { minHeight: 46, borderWidth: 1, borderColor: COLORS.border, borderRadius: 12,
    backgroundColor: COLORS.white, color: COLORS.ink, paddingHorizontal: 12, fontSize: 14 },
  passwordError: { color: COLORS.error, fontSize: 13, fontWeight: '700' },
  passwordSuccess: { color: COLORS.success, fontSize: 13, fontWeight: '700' },
  roleBadge: {
    alignSelf: 'flex-start',
    marginTop: 4,
    backgroundColor: COLORS.orangeTint,
    borderColor: COLORS.orange,
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  roleText: { color: COLORS.orangeDark, fontSize: 12, fontWeight: '800' },
});

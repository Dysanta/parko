import type { User } from '@supabase/supabase-js';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Choice, Panel } from './BillingPanels';
import type { ParkingAccess } from './cloudRegister';
import { COLORS } from './theme';

export type ParkingProfile = {
  displayName: string;
  email?: string;
  role: ParkingAccess['role'];
};

export function readParkingProfile(user: Pick<User, 'email' | 'user_metadata'>, role: ParkingProfile['role']): ParkingProfile {
  const name = ['name', 'displayName', 'display_name', 'fullName', 'full_name']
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

export function ProfilePanel({ profile, onClose, onSignOut, onOpenAudit }: {
  profile: ParkingProfile;
  onClose: () => void;
  onSignOut: () => void;
  onOpenAudit?: () => void;
}) {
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

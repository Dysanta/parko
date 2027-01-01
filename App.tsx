import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Session } from '@supabase/supabase-js';
import { nativeApplicationVersion, nativeBuildVersion } from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import * as ExpoLinking from 'expo-linking';
import * as ImagePicker from 'expo-image-picker';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  cloudConfig,
  deleteCloudEntry,
  entryPhotoPath,
  readCloudAccess,
  readCloudBilling,
  readCloudRegister,
  readCloudStorageOverrides,
  readCloudVisitBillingOverrides,
  registerCloudEntry,
  removeCloudEntryPhoto,
  saveCloudService,
  saveCloudVisitDetails,
  type CloudRegister,
  type ParkingAccess,
  type PhotoCache,
  type Vehicle,
} from './cloudRegister';
import { billingDate, type DailyStorageOverride, type VisitBillingOverride } from './billing';
import { Choice, StatementPanel, VisitBillingPanel, type BillingAction } from './BillingPanels';
import { EditVehiclePanel, ExitReportPanel, VehicleDetailsFields } from './VehiclePanels';
import { DEFAULT_CAPACITY, detailsForm, normalizeReference, validKey, validLoadingNote, validParkingPosition, type DetailsForm } from './vehicleDetails';
import { Reports } from './Reports';
import { UNKNOWN_ENTRY_AGENT } from './entryAgentNames';
import { LoadingNotePanel } from './LoadingNotePanel';
import { applyLocalRelease, assertLocalVisitNotReserved, changeReleaseConfirmationDate, confirmCloudRelease, findLoadingDocumentsForFilter, readReleaseDocument, withLocalRelease, withLocalReleaseWrite } from './loadingDocuments';
import { loadLocalRegister, RECOVERY_KEY, STORAGE_KEY, withLocalRegisterWrite } from './localRegister';
import { formatReleaseNumber, type ReleaseDocument } from './loadingNote';
import { COLORS } from './theme';
import { KeyboardViewport } from './KeyboardViewport';
import { KeyboardDialog } from './KeyboardDialog';
import { ParkingMfa } from './ParkingMfa';
import { ProfileButton, ProfilePanel, readParkingProfile, type ParkingProfile } from './ParkingProfile';
import { DeletionAuditPanel } from './DeletionAuditPanel';
import { registerMode } from './registerEnvironment';
import { CAMERA_DRAFT_KEY, captureWebCameraPhoto, discardTemporaryPhoto, EntryPhotoReadError, preparePhoto, readEntryPhoto, recoverCameraDraft } from './registerCamera';
import type { EntryPhoto, EntryPhotoFailure, EntryPhotoKind, EntryPhotos, StoredEntryPhotoKind, VehicleRecognition } from './entryOcr';
import { ActivityTextInput as TextInput, SessionActivity, useIdleSession } from './sessionActivity';
import { checkSecureAuthStorage } from './secureAuthStorage';
import { EntryDocumentPanel } from './EntryDocumentPanel';

type VehicleFilter = 'active' | 'history';
const WORKSPACE_TABS = [
  { id: 'parking', label: 'Parking' },
  { id: 'vehicles', label: 'Rapport véhicules' },
  { id: 'finance', label: 'Suivi financier' },
] as const;

const parkLogo = require('./Logo_ParkLine.png');
const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
const version = (isExpoGo ? null : nativeApplicationVersion) ?? Constants.expoConfig?.version;
const buildVersion = isExpoGo ? null : nativeBuildVersion;

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Une erreur inconnue est survenue.';
}

function normalizePlate(value: string) {
  return value.normalize('NFKC').toUpperCase().replace(/[\s.\p{Pd}]+/gu, '');
}

function isVisitIncomplete(visit: Vehicle) {
  return !visit.keyNumber || !visit.aisle || !visit.makeModel || (visit.exitAt !== null && !visit.loadingNote);
}

function showAlert(title: string, message: string) {
  if (Platform.OS === 'web') {
    window.alert(`${title}\n\n${message}`);
    return;
  }
  Alert.alert(title, message);
}

function formatDateTime(value: string, timeKnown = true) {
  const date = new Date(value);
  if (!timeKnown) {
    const [, month, day] = billingDate(value, false).split('-');
    return new Date(Date.UTC(2000, Number(month) - 1, Number(day))).toLocaleDateString('fr-FR', {
      day: '2-digit', month: 'short', timeZone: 'UTC',
    });
  }
  const day = date.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' });
  return `${day} · ${date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
}

function formatEntryDateInput(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatEntryTimeInput(date: Date) {
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function parseEntryDateTime(dateText: string, timeText: string) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText.trim());
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeText.trim());
  if (!dateMatch || !timeMatch) return null;

  const [, yearText, monthText, dayText] = dateMatch;
  const [, hourText, minuteText] = timeMatch;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const date = new Date(year, month - 1, day, hour, minute);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || hour > 23 || minute > 59) {
    return null;
  }
  return date;
}

function formatDuration(startAt: string, endAt: string) {
  const totalMinutes = Math.max(
    0,
    Math.floor((new Date(endAt).getTime() - new Date(startAt).getTime()) / 60_000),
  );
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  return `${days} j · ${hours} h · ${minutes} min`;
}

export default function App() {
  if (cloudConfig === 'invalid') {
    return (
      <SafeAreaView style={styles.safeArea}>
        <Text accessibilityRole="alert" style={styles.storageError}>
          La configuration du registre partagé est incomplète ou invalide.
        </Text>
      </SafeAreaView>
    );
  }
  return cloudConfig ? <CloudSignIn cloud={cloudConfig} /> : <ParkingScreen />;
}

function CloudSignIn({ cloud }: { cloud: CloudRegister }) {
  type PasswordMode = 'login' | 'request' | 'sent' | 'reset' | 'complete';
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordMode, setPasswordMode] = useState<PasswordMode>('login');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const recoveryLink = ExpoLinking.useLinkingURL();
  const handledRecoveryLink = useRef<string | null>(null);
  const { auth } = cloud.client;
  const expireSession = useCallback(() => {
    setSession(null);
    setError('Session fermée sur cet appareil après une heure d’inactivité. Reconnecte-toi pour continuer.');
    void auth.signOut({ scope: 'local' }).then(({ error: revokeError }) => {
      if (revokeError) {
        setError(`Session fermée sur cet appareil après une heure d’inactivité. Le serveur n’a pas confirmé la révocation : ${getErrorMessage(revokeError)}`);
      }
    }).catch(() => {
      setError('La session a expiré, mais le jeton sécurisé n’a pas pu être supprimé. Ferme l’application puis reconnecte-toi.');
    });
  }, [auth]);
  const idle = useIdleSession(session, cloud.parkingId, expireSession);

  useEffect(() => {
    const { data: { subscription } } = auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      if (event === 'PASSWORD_RECOVERY') setPasswordMode('reset');
    });
    const appStateSubscription = Platform.OS === 'web' ? null : AppState.addEventListener(
      'change',
      (state) => {
        if (state === 'active') void auth.startAutoRefresh();
        else void auth.stopAutoRefresh();
      },
    );
    if (Platform.OS !== 'web' && AppState.currentState === 'active') void auth.startAutoRefresh();
    return () => {
      subscription.unsubscribe();
      appStateSubscription?.remove();
      if (Platform.OS !== 'web') void auth.stopAutoRefresh();
    };
  }, [auth]);

  useEffect(() => {
    if (!recoveryLink || handledRecoveryLink.current === recoveryLink) return;
    let parsed: URL;
    try {
      parsed = new URL(recoveryLink);
    } catch {
      return;
    }
    const query = parsed.searchParams;
    const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
    const type = fragment.get('type') ?? query.get('type');
    const recoveryError = fragment.get('error_description') ?? query.get('error_description') ??
      fragment.get('error_code') ?? query.get('error_code');
    if (type !== 'recovery' && !recoveryError) return;
    handledRecoveryLink.current = recoveryLink;
    setPasswordMode('reset');
    setError(null);
    if (recoveryError) {
      setError('Ce lien de réinitialisation a expiré ou n’est plus valide. Demande un nouveau courriel.');
      return;
    }
    const accessToken = fragment.get('access_token') ?? query.get('access_token');
    const refreshToken = fragment.get('refresh_token') ?? query.get('refresh_token');
    if (!accessToken || !refreshToken) {
      setError('Le lien de réinitialisation est incomplet ou expiré. Demande un nouveau courriel.');
      return;
    }
    void auth.setSession({ access_token: accessToken, refresh_token: refreshToken }).then(({ error: sessionError }) => {
      if (sessionError) throw sessionError;
      router.replace('/');
    }).catch((problem: unknown) => {
      setError(getErrorMessage(problem));
    });
  }, [auth, recoveryLink]);

  async function signIn() {
    if (busy || !email.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      if (Platform.OS !== 'web') await checkSecureAuthStorage();
      const result = await auth.signInWithPassword({ email: email.trim(), password });
      if (result.error) throw result.error;
      setPassword('');
    } catch (problem) {
      setError(getErrorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  async function sendPasswordRecovery() {
    if (busy || !email.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (Platform.OS !== 'web') await checkSecureAuthStorage();
      const redirectTo = Platform.OS === 'web'
        ? new URL('/', window.location.origin).toString()
        : ExpoLinking.createURL('/');
      const { error: recoveryError } = await auth.resetPasswordForEmail(email.trim(), { redirectTo });
      if (recoveryError) throw recoveryError;
      setPasswordMode('sent');
    } catch (problem) {
      setError(getErrorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  async function saveNewPassword() {
    if (busy) return;
    if (newPassword.length < 8) {
      setError('Le nouveau mot de passe doit contenir au moins 8 caractères.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { error: updateError } = await auth.updateUser({ password: newPassword });
      if (updateError) throw updateError;
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMode('complete');
    } catch (problem) {
      setError(getErrorMessage(problem));
    } finally {
      setBusy(false);
    }
  }

  async function returnToSignIn() {
    if (session) {
      const { error: signOutError } = await auth.signOut({ scope: 'local' });
      if (signOutError) {
        setError(getErrorMessage(signOutError));
        return;
      }
    }
    setPasswordMode('login');
    setError(null);
    setPassword('');
  }

  const submitDisabled = busy || (passwordMode === 'login' && (!email.trim() || !password)) ||
    (passwordMode === 'request' && !email.trim()) ||
    (passwordMode === 'reset' && (!newPassword || !confirmPassword));

  async function signOut() {
    try {
      const result = await auth.signOut({ scope: 'local' });
      if (result.error) {
        setSession(null);
        showAlert('Déconnexion locale effectuée', `Le jeton de cet appareil a été supprimé, mais le serveur n’a pas confirmé la révocation : ${getErrorMessage(result.error)}`);
      }
    } catch (problem) {
      showAlert('Jeton local non supprimé', `La session sécurisée n’a pas pu être effacée de cet appareil : ${getErrorMessage(problem)}`);
    }
  }

  if (session && idle.ready && passwordMode === 'login') {
    return <SessionActivity.Provider value={idle.recordActivity}>
      <AuthenticatedParking key={session.user.id} user={session.user} cloud={cloud} onSignOut={() => void signOut()} />
    </SessionActivity.Provider>;
  }
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <KeyboardViewport style={styles.screen}>
        <ScrollView contentContainerStyle={styles.signIn} keyboardShouldPersistTaps="handled">
          <View style={styles.authCard}>
            <ParkBrand large />
            {session === undefined || (session && !idle.ready) ? <ActivityIndicator color={COLORS.ink} /> : (
              <>
                <Text style={styles.modalTitle}>{passwordMode === 'login' ? 'Connexion agent'
                  : passwordMode === 'request' ? 'Mot de passe oublié'
                    : passwordMode === 'reset' ? 'Nouveau mot de passe'
                      : passwordMode === 'complete' ? 'Mot de passe modifié' : 'Vérifie ta boîte e-mail'}</Text>
                <Text style={styles.modalSubtitle}>{passwordMode === 'login' ? 'Accès sécurisé à l’espace Parko'
                  : passwordMode === 'request' ? 'Nous enverrons un lien sécurisé à l’adresse associée au compte.'
                    : passwordMode === 'reset' ? 'Choisis un nouveau mot de passe pour ton compte Parko.'
                      : passwordMode === 'complete' ? 'Ton nouveau mot de passe est enregistré.'
                        : `Si un compte correspond à ${email.trim()}, un lien de réinitialisation lui a été envoyé.`}</Text>
                {passwordMode === 'login' && Platform.OS === 'web' && (
                  <Text style={styles.modalSubtitle}>
                    Pour protéger ce navigateur, la session n’est pas mémorisée. Une reconnexion sera nécessaire après rechargement.
                  </Text>
                )}
                {(passwordMode === 'login' || passwordMode === 'request') && <>
                  <Text style={styles.inputLabel}>ADRESSE E-MAIL</Text>
                  <TextInput accessibilityLabel="Adresse e-mail" autoCapitalize="none" autoComplete="email"
                    keyboardType="email-address" onChangeText={setEmail} placeholder="Adresse e-mail"
                    placeholderTextColor={COLORS.muted} style={styles.plateResult} value={email} />
                </>}
                {passwordMode === 'login' && <>
                  <Text style={styles.inputLabel}>MOT DE PASSE</Text>
                  <TextInput accessibilityLabel="Mot de passe" autoComplete="current-password"
                    onChangeText={setPassword} onSubmitEditing={() => void signIn()} placeholder="Mot de passe"
                    placeholderTextColor={COLORS.muted} secureTextEntry style={styles.plateResult} value={password} />
                </>}
                {passwordMode === 'reset' && <>
                  <Text style={styles.inputLabel}>NOUVEAU MOT DE PASSE</Text>
                  <TextInput accessibilityLabel="Nouveau mot de passe" autoComplete="new-password"
                    onChangeText={setNewPassword} onSubmitEditing={() => void saveNewPassword()}
                    placeholder="8 caractères minimum" placeholderTextColor={COLORS.muted}
                    secureTextEntry style={styles.plateResult} value={newPassword} />
                  <Text style={styles.inputLabel}>CONFIRMER LE MOT DE PASSE</Text>
                  <TextInput accessibilityLabel="Confirmer le mot de passe" autoComplete="new-password"
                    onChangeText={setConfirmPassword} onSubmitEditing={() => void saveNewPassword()}
                    placeholder="Saisir à nouveau le mot de passe" placeholderTextColor={COLORS.muted}
                    secureTextEntry style={styles.plateResult} value={confirmPassword} />
                </>}
                {error && <Text accessibilityRole="alert" style={styles.storageError}>{error}</Text>}
                {passwordMode !== 'sent' && passwordMode !== 'complete' && <Pressable accessibilityRole="button"
                  disabled={submitDisabled}
                  onPress={() => void (passwordMode === 'login' ? signIn()
                    : passwordMode === 'request' ? sendPasswordRecovery() : saveNewPassword())}
                  style={({ pressed }) => [styles.submitButton, (pressed || submitDisabled) && styles.pressed]}>
                  <Text style={styles.submitButtonText}>{busy ? 'Traitement…' : passwordMode === 'login' ? 'Se connecter'
                    : passwordMode === 'request' ? 'Envoyer le lien'
                      : 'Enregistrer le nouveau mot de passe'}</Text>
                </Pressable>}
                {passwordMode === 'login' && <Pressable accessibilityRole="button" disabled={busy}
                  onPress={() => { setError(null); setPasswordMode('request'); }} style={styles.authLinkButton}>
                  <Text style={styles.authLinkText}>Mot de passe oublié ?</Text>
                </Pressable>}
                {(passwordMode === 'request' || passwordMode === 'sent' || passwordMode === 'complete') &&
                  <Pressable accessibilityRole="button" disabled={busy} onPress={() => void returnToSignIn()}
                    style={styles.authLinkButton}>
                    <Text style={styles.authLinkText}>{passwordMode === 'complete' ? 'Retour à la connexion' : 'Annuler'}</Text>
                  </Pressable>}
              </>
            )}
          </View>
        </ScrollView>
      </KeyboardViewport>
    </SafeAreaView>
  );
}

function AuthenticatedParking({ cloud, user, onSignOut }: {
  cloud: CloudRegister; user: Session['user']; onSignOut: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<{ access: ParkingAccess; needsMfa: boolean }>();
  const [error, setError] = useState('');

  function refresh() {
    setStatus(undefined);
    setError('');
    setRevision((value) => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const access = await readCloudAccess(cloud, controller.signal);
      const { data, error: issue } = await cloud.client.auth.mfa.getAuthenticatorAssuranceLevel();
      if (issue) throw issue;
      if (!controller.signal.aborted) setStatus({
        access,
        needsMfa: data.currentLevel !== 'aal2' && (access.mfaRequired || data.nextLevel === 'aal2'),
      });
    })().catch((issue: unknown) => {
      if (!controller.signal.aborted) setError(getErrorMessage(issue));
    });
    return () => controller.abort();
  }, [cloud, revision]);

  if (status && !status.needsMfa) {
    return <ParkingScreen cloud={cloud} profile={readParkingProfile(user, status.access.role)} onSignOut={onSignOut} />;
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <KeyboardViewport style={styles.screen}>
        <ScrollView contentContainerStyle={styles.signIn} keyboardShouldPersistTaps="handled">
          <View style={styles.authCard}>
            <ParkBrand large />
            {status?.needsMfa ? <ParkingMfa auth={cloud.client.auth} onVerified={refresh} /> : error ? (
              <>
                <Text accessibilityRole="alert" style={styles.storageError}>{error}</Text>
                <Choice label="Réessayer" onPress={refresh} />
              </>
            ) : <ActivityIndicator accessibilityLabel="Vérification des droits" color={COLORS.ink} />}
            <Choice label="Se déconnecter" onPress={onSignOut} />
          </View>
        </ScrollView>
      </KeyboardViewport>
    </SafeAreaView>
  );
}

function ParkingScreen({ cloud, profile, onSignOut }: {
  cloud?: CloudRegister; profile?: ParkingProfile; onSignOut?: () => void;
}) {
  const { width } = useWindowDimensions();
  const isWide = width >= 900;
  const canManage = !cloud || profile?.role === 'responsable';
  const [showProfile, setShowProfile] = useState(false);
  const [showDeletionAudit, setShowDeletionAudit] = useState(false);
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const selectedTab = tab === 'vehicles' || (canManage && tab === 'finance') ? tab : 'parking';
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [filter, setFilter] = useState<VehicleFilter>('active');
  const [aisleFilter, setAisleFilter] = useState<string | null>(null);
  const [plateSearchInput, setPlateSearchInput] = useState('');
  const [keySearchInput, setKeySearchInput] = useState('');
  const [bonFilterSearch, setBonFilterSearch] = useState('');
  const [bonFilter, setBonFilter] = useState<{ visitIds: string[]; references: string[]; label: string } | null>(null);
  const [isFilteringByBon, setIsFilteringByBon] = useState(false);
  const [bonFilterError, setBonFilterError] = useState('');
  const [capacity, setCapacity] = useState(DEFAULT_CAPACITY);
  const [entryDetails, setEntryDetails] = useState(() => detailsForm());
  const [detailVisitId, setDetailVisitId] = useState<string | null>(null);
  const [showExitReport, setShowExitReport] = useState(false);
  const [showEntryDocuments, setShowEntryDocuments] = useState(false);
  const [documentPanel, setDocumentPanel] = useState<'loading' | 'release' | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [billingError, setBillingError] = useState<string | null>(null);
  const [storageOverrides, setStorageOverrides] = useState<DailyStorageOverride[]>([]);
  const [visitBillingOverrides, setVisitBillingOverrides] = useState<VisitBillingOverride[]>([]);
  const [showStatement, setShowStatement] = useState(false);
  const [billingVisitId, setBillingVisitId] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [hasRecoveryBackup, setHasRecoveryBackup] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isAddingVehicle, setIsAddingVehicle] = useState(false);
  const [entryStep, setEntryStep] = useState(0);
  const [plate, setPlate] = useState('');
  const [manualEntryDate, setManualEntryDate] = useState(false);
  const [entryDateText, setEntryDateText] = useState('');
  const [entryTimeText, setEntryTimeText] = useState('');
  const [entryPhotos, setEntryPhotos] = useState<EntryPhotos>({});
  const [takingKind, setTakingKind] = useState<EntryPhotoKind | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isRecoveringCamera, setIsRecoveringCamera] = useState(Platform.OS === 'android');
  const [now, setNow] = useState(Date.now);
  const [billingTimeZone, setBillingTimeZone] = useState<string | null>(null);
  const serverClockOffset = useRef(0);
  const storedVehiclesRef = useRef<Vehicle[] | null>(null);
  const registerLoad = useRef<Promise<Awaited<ReturnType<typeof loadLocalRegister>>> | null>(null);
  const photoCache = useRef<PhotoCache>(new Map());
  const pendingWrite = useRef(Promise.resolve());
  const savingEntry = useRef(false);
  const entryRequest = useRef<{ fingerprint: string; id: string; entryAt: string } | null>(null);
  const takingPhoto = useRef(false);
  const plateInput = useRef<ComponentRef<typeof TextInput>>(null);
  const keyInput = useRef<ComponentRef<typeof TextInput>>(null);
  const cameraRecovery = useRef<ReturnType<typeof recoverCameraDraft> | null>(null);

  function currentTime() {
    return Date.now() + serverClockOffset.current;
  }

  useEffect(() => {
    if (cloud) return;
    let isMounted = true;

    async function loadVehicles() {
      try {
        registerLoad.current ??= withLocalRegisterWrite(loadLocalRegister);
        const { vehicles: loadedVehicles, recovered } = await registerLoad.current;

        if (!isMounted) return;
        storedVehiclesRef.current = loadedVehicles;
        setVehicles(loadedVehicles);
        setLoadError(null);
        setHasRecoveryBackup(recovered);
      } catch (error) {
        if (isMounted) setLoadError(getErrorMessage(error));
      } finally {
        if (isMounted) setIsLoading(false);
      }
    }

    void loadVehicles();
    return () => {
      isMounted = false;
    };
  }, [cloud, loadAttempt]);

  useEffect(() => {
    if (!cloud) return;
    const cloudRegister = cloud;
    const controller = new AbortController();
    const cache = photoCache.current;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function refresh() {
      try {
        const [loaded, billing, overrides, visitOverrides] = await Promise.all([
          readCloudRegister(cloudRegister, cache, controller.signal),
          readCloudBilling(cloudRegister, controller.signal)
            .then((data) => ({ data, error: null }))
            .catch((problem: unknown) => ({ data: null, error: getErrorMessage(problem) })),
          readCloudStorageOverrides(cloudRegister, controller.signal)
            .then((data) => ({ data, error: null }))
            .catch((problem: unknown) => ({ data: null, error: getErrorMessage(problem) })),
          readCloudVisitBillingOverrides(cloudRegister, controller.signal)
            .then((data) => ({ data, error: null }))
            .catch((problem: unknown) => ({ data: null, error: getErrorMessage(problem) })),
        ]);
        if (controller.signal.aborted) return;
        setVehicles(loaded.vehicles.map((vehicle) => ({ ...vehicle, billing: billing.data?.get(vehicle.id) })));
        setCapacity(loaded.dedicatedCapacity);
        serverClockOffset.current = Date.parse(loaded.serverNow) - Date.now();
        setBillingTimeZone(loaded.billingTimeZone);
        setNow(Date.parse(loaded.serverNow));
        setStorageOverrides(overrides.data ?? []);
        setVisitBillingOverrides(visitOverrides.data ?? []);
        setBillingError(billing.error ?? overrides.error ?? visitOverrides.error);
        setLoadError(null);
      } catch (problem) {
        if (controller.signal.aborted) return;
        setVehicles([]);
        setLoadError(getErrorMessage(problem));
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
          timer = setTimeout(() => void refresh(), 15_000);
        }
      }
    }

    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [cloud, loadAttempt]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    let isMounted = true;
    cameraRecovery.current ??= recoverCameraDraft();
    void cameraRecovery.current
      .then(async (draft) => {
        if (!isMounted || !draft) return;
        const readResult = await readPhotoResult(draft.photoUri, draft.kind);
        const detected = readResult.detected;
        if (!isMounted) return;
        const previous = draft.photos[draft.kind]?.uri;
        if (previous !== draft.photoUri) discardTemporaryPhoto(previous ?? null);
        setPlate(draft.kind === 'plate' && typeof detected === 'string' && detected ? detected : draft.previousPlate || '');
        setEntryDetails(draft.kind === 'key' && typeof detected === 'string' && detected
          ? { ...draft.details, keyNumber: detected }
          : (draft.kind === 'vehicle' || draft.kind === 'vehicle-badge') && detected && typeof detected !== 'string'
            ? { ...draft.details, makeModel: detected.makeModel, model: detected.model ?? '' }
            : draft.details);
        setEntryPhotos({ ...draft.photos, [draft.kind]: {
          uri: draft.photoUri, attempts: draft.attempts,
          status: photoResultStatus(readResult),
          ...(readResult.failure && { failure: readResult.failure }),
        } });
        setEntryStep(draft.kind === 'plate' ? 0 : draft.kind === 'key' ? 1
          : draft.kind === 'vehicle' || draft.kind === 'vehicle-badge' ? 3 : 0);
        setIsAddingVehicle(true);
      })
      .catch((error: unknown) => {
        if (isMounted) showAlert('Récupération de la photo impossible', getErrorMessage(error));
      })
      .finally(() => {
        if (isMounted) setIsRecoveringCamera(false);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(currentTime()), 60_000);
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') setNow(currentTime());
    });
    return () => {
      clearInterval(timer);
      subscription.remove();
    };
  }, []);

  const activeVehicles = useMemo(
    () => vehicles.filter((vehicle) => vehicle.exitAt === null),
    [vehicles],
  );
  const historyVehicles = useMemo(
    () => vehicles.filter((vehicle) => vehicle.exitAt !== null),
    [vehicles],
  );
  const plateSearch = normalizePlate(plateSearchInput);
  const keySearch = normalizeReference(keySearchInput);
  const bonVisitIds = bonFilter ? new Set(bonFilter.visitIds) : null;
  const bonReferences = bonFilter ? new Set(bonFilter.references) : null;
  const vehiclesForFilter = bonFilter ? vehicles.filter((vehicle) =>
    bonVisitIds?.has(vehicle.id) || bonReferences?.has(normalizeReference(vehicle.loadingNote ?? '')),
  ) : filter === 'active' ? activeVehicles : historyVehicles;
  const visibleVehicles = vehiclesForFilter.filter((vehicle) =>
    (bonFilter || filter !== 'active' || !aisleFilter || vehicle.aisle === aisleFilter) &&
    ((!plateSearch && !keySearch) || (!!plateSearch && vehicle.plate.includes(plateSearch)) ||
      (!!keySearch && normalizeReference(vehicle.keyNumber ?? '').includes(keySearch))),
  );
  const canEdit = !isLoading && !isRecoveringCamera && loadError === null;
  const billingVisit = vehicles.find((vehicle) => vehicle.id === billingVisitId);
  const detailVisit = vehicles.find((vehicle) => vehicle.id === detailVisitId);
  const billingUnavailable = loadError ?? billingError ?? (isLoading ? 'Chargement du registre…' : null);
  const isEntryBusy = isSaving || takingKind !== null;
  const canUseCloudRecognition = !!cloud;
  const normalizedPlate = normalizePlate(plate);
  const isValidPlate = /^[\p{L}\p{N}]{1,32}$/u.test(normalizedPlate);
  const isValidKey = validKey(normalizeReference(entryDetails.keyNumber));
  const isValidAisle = entryDetails.aisle === 'A' || entryDetails.aisle === 'B' || entryDetails.aisle === 'C';
  const validEntryDetails = validParkingPosition(entryDetails.keyNumber, entryDetails.aisle);
  const entryStepTitles = ['Plaque d’immatriculation', 'Numéro de clé', 'Allée / zone', 'Marque et modèle', 'Vérification'];
  const canContinueEntry = entryStep === 0 ? isValidPlate : entryStep === 1 ? isValidKey : entryStep === 2 ? isValidAisle : true;
  const today = billingDate(now, true, billingTimeZone);
  const todayEntries = vehicles.filter((vehicle) => billingDate(vehicle.entryAt, vehicle.entryTimeKnown, vehicle.billingTimeZone) === today).length;
  const todayExits = historyVehicles.filter((vehicle) => vehicle.exitAt
    && billingDate(vehicle.exitAt, vehicle.exitTimeKnown, vehicle.billingTimeZone) === today).length;
  const incomplete = vehicles.filter(isVisitIncomplete).length;
  const freeSpots = Math.max(0, capacity - activeVehicles.length);
  const availableSpotsPct = capacity > 0 ? Math.round((freeSpots / capacity) * 100) : 0;

  function closeAddModal() {
    discardTemporaryPhoto(entryPhotos.plate?.uri ?? null);
    discardTemporaryPhoto(entryPhotos.key?.uri ?? null);
    discardTemporaryPhoto(entryPhotos.vehicle?.uri ?? null);
    discardTemporaryPhoto(entryPhotos['vehicle-badge']?.uri ?? null);
    entryRequest.current = null;
    setIsAddingVehicle(false);
    setEntryStep(0);
    setPlate('');
    setManualEntryDate(false);
    setEntryDateText('');
    setEntryTimeText('');
    setEntryDetails(detailsForm());
    setEntryPhotos({});
  }

  function openAddModal() {
    setEntryStep(0);
    setIsAddingVehicle(true);
  }

  async function applyBonFilter() {
    const query = bonFilterSearch.trim();
    if (!query || isFilteringByBon) return;
    setIsFilteringByBon(true);
    setBonFilterError('');
    try {
      const loadingDocuments = await findLoadingDocumentsForFilter(query, cloud);
      const releaseDocuments = (await Promise.all(loadingDocuments
        .filter((item) => item.exitDocumentNumber !== null)
        .map((item) => readReleaseDocument(item.exitDocumentNumber!, cloud))))
        .filter((document): document is ReleaseDocument => !!document);
      const loadingReferences = loadingDocuments.map((item) => normalizeReference(item.document.reference));
      const loadingPlates = new Set(loadingDocuments.flatMap((item) => item.document.vehicles.map((vehicle) => vehicle.plate)));
      const visitIds = [...new Set([
        ...releaseDocuments.flatMap((document) => document.rows.map((row) => row.visitId)),
        ...vehicles.filter((vehicle) => !vehicle.exitAt && loadingPlates.has(vehicle.plate)).map((vehicle) => vehicle.id),
      ])];
      const labels = loadingDocuments.map((item) => item.exitDocumentNumber
        ? `${item.document.reference} · bon de sortie n° ${formatReleaseNumber(item.exitDocumentNumber)}`
        : `${item.document.reference} · bon de sortie à créer`);
      const references = loadingReferences;
      setBonFilter({ visitIds, references, label: labels.join(' / ') || query });
      setPlateSearchInput('');
      setKeySearchInput('');
    } catch (error) {
      setBonFilterError(getErrorMessage(error));
    } finally {
      setIsFilteringByBon(false);
    }
  }

  function clearBonFilter() {
    setBonFilter(null);
    setBonFilterSearch('');
    setBonFilterError('');
  }

  function toggleManualEntryDate() {
    if (manualEntryDate) {
      setManualEntryDate(false);
      setEntryDateText('');
      setEntryTimeText('');
      return;
    }
    const current = new Date(currentTime());
    setEntryDateText(formatEntryDateInput(current));
    setEntryTimeText(formatEntryTimeInput(current));
    setManualEntryDate(true);
  }

  function requestCloseAddModal() {
    if (!savingEntry.current && !takingPhoto.current) closeAddModal();
  }

  function retryLoad() {
    registerLoad.current = null;
    setIsLoading(true);
    setLoadAttempt((attempt) => attempt + 1);
  }

  async function exportRegister() {
    if (isExporting) return;
    setIsExporting(true);
    try {
      const keys = (await AsyncStorage.getAllKeys()).filter((key) => key.startsWith(RECOVERY_KEY));
      const backups = await AsyncStorage.multiGet(keys);
      const data = JSON.stringify({
        vehicles: storedVehiclesRef.current?.map((vehicle) => ({ ...vehicle, photoUri: null, keyPhotoUri: null })),
        recovery: backups.map(([, raw]) => raw),
        unreadableRegister: storedVehiclesRef.current === null
          ? await AsyncStorage.getItem(STORAGE_KEY)
          : undefined,
      }, null, 2);

      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'parko-registre.json';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      } else {
        await Share.share({ title: 'Registre Parko', message: data });
      }
    } catch (error) {
      showAlert('Export impossible', getErrorMessage(error));
    } finally {
      setIsExporting(false);
    }
  }

  function updateVehicles(update: (current: Vehicle[]) => Vehicle[] | Promise<Vehicle[]>) {
    const write = pendingWrite.current.then(() => withLocalRegisterWrite(async () => {
      if (storedVehiclesRef.current === null) throw new Error('Le registre est en lecture seule.');
      const { vehicles: current } = await loadLocalRegister();
      const updated = await update(current);
      if (updated !== current) await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      storedVehiclesRef.current = updated;
      setVehicles(updated);
    }));
    pendingWrite.current = write.catch(() => {});
    return write;
  }

  async function readPhotoResult(photoUri: string, kind: EntryPhotoKind): Promise<{
    detected: string | VehicleRecognition | null; failure?: EntryPhotoFailure;
  }> {
    try {
      return { detected: await readEntryPhoto(photoUri, kind) };
    } catch (error) {
      const failure = error instanceof EntryPhotoReadError
        ? error.reason
        : kind !== 'key' || Platform.OS === 'web' ? 'service' : 'invalid';
      return { detected: null, failure };
    }
  }

  function photoResultStatus(result: { detected: string | VehicleRecognition | null; failure?: EntryPhotoFailure }): EntryPhoto['status'] {
    if (!result.failure) return result.detected ? 'success' : 'unreadable';
    return ['no-plate', 'low-confidence', 'ambiguous', 'no-vehicle', 'no-badge-text'].includes(result.failure) ? 'unreadable' : 'error';
  }

  function applyDetectedPhotoValue(kind: EntryPhotoKind, detected: string | VehicleRecognition | null) {
    if (!detected) return;
    if (kind === 'plate' && typeof detected === 'string') setPlate(detected);
    else if (kind === 'key' && typeof detected === 'string') {
      setEntryDetails((form) => ({ ...form, keyNumber: detected }));
    } else if ((kind === 'vehicle' || kind === 'vehicle-badge') && typeof detected !== 'string') {
      setEntryDetails((form) => ({ ...form, makeModel: detected.makeModel, model: detected.model ?? '' }));
    }
  }

  async function retryEntryPhoto(kind: EntryPhotoKind) {
    const photo = entryPhotos[kind];
    if (!photo || takingPhoto.current || savingEntry.current) return;
    takingPhoto.current = true;
    setTakingKind(kind);
    setEntryPhotos((current) => ({ ...current, [kind]: { ...photo, status: 'reading', failure: undefined } }));
    try {
      const result = await readPhotoResult(photo.uri, kind);
      applyDetectedPhotoValue(kind, result.detected);
      setEntryPhotos((current) => ({ ...current, [kind]: {
        ...photo, status: photoResultStatus(result), failure: result.failure,
      } }));
    } finally {
      takingPhoto.current = false;
      setTakingKind(null);
    }
  }

  async function takeEntryPhoto(kind: EntryPhotoKind) {
    if (takingPhoto.current || savingEntry.current) return;
    const previous = entryPhotos[kind];
    const attempts = previous?.status === 'unreadable' ? previous.attempts + 1 : 1;
    takingPhoto.current = true;
    setTakingKind(kind);
    let hasAndroidDraft = false;
    try {
      if (Platform.OS !== 'web') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          showAlert(
            'Accès à la caméra requis',
            'Autorise l’accès à la caméra dans les réglages ou utilise la saisie manuelle.',
          );
          return;
        }
        if (Platform.OS === 'android') {
          await AsyncStorage.setItem(CAMERA_DRAFT_KEY, JSON.stringify({ plate, details: entryDetails, kind, attempts, photos: entryPhotos }));
          hasAndroidDraft = true;
        }
      }

      let preparedPhotoUri: string | null = null;
      if (Platform.OS === 'web') {
        preparedPhotoUri = await captureWebCameraPhoto(kind);
      } else {
        const result = await ImagePicker.launchCameraAsync({
          mediaTypes: ['images'],
          // Keep the camera's full frame so a fixed crop cannot shrink or cut off the plate.
          allowsEditing: false,
          quality: kind === 'plate' ? 0.8 : 0.95,
        });
        if (!result.canceled) {
          const asset = result.assets[0];
          if (!asset) throw new Error('La photo prise n’a pas pu être lue.');
          preparedPhotoUri = await preparePhoto(asset);
        }
      }

      if (preparedPhotoUri) {
        if (previous?.uri !== preparedPhotoUri) discardTemporaryPhoto(previous?.uri ?? null);
        const photo: EntryPhoto = { uri: preparedPhotoUri, attempts, status: 'manual' };
        setEntryPhotos((current) => ({ ...current, [kind]: { ...photo, status: 'reading' } }));
        const result = await readPhotoResult(preparedPhotoUri, kind);
        applyDetectedPhotoValue(kind, result.detected);
        photo.status = photoResultStatus(result);
        photo.failure = result.failure;
        setEntryPhotos((current) => ({ ...current, [kind]: photo }));
      }
    } catch (error) {
      showAlert('Photo indisponible', getErrorMessage(error));
    } finally {
      if (hasAndroidDraft) {
        try {
          await AsyncStorage.removeItem(CAMERA_DRAFT_KEY);
        } catch (error) {
          showAlert('Nettoyage du brouillon impossible', getErrorMessage(error));
        }
      }
      takingPhoto.current = false;
      setTakingKind(null);
    }
  }

  function removeEntryPhoto(kind: EntryPhotoKind) {
    discardTemporaryPhoto(entryPhotos[kind]?.uri ?? null);
    setEntryPhotos((current) => ({ ...current, [kind]: undefined }));
  }

  async function saveVehicleEntry() {
    if (!canEdit || savingEntry.current || takingPhoto.current) return;
    if (!isValidPlate) {
      showAlert('Plaque invalide', 'Saisissez un numéro de plaque avec des lettres ou des chiffres.');
      return;
    }
    if (!validEntryDetails) {
      showAlert('Fiche incomplète', 'Renseigne un numéro de clé et sélectionne une allée.');
      return;
    }

    const recordedAt = new Date(currentTime());
    const entryAt = !cloud && manualEntryDate ? parseEntryDateTime(entryDateText, entryTimeText) : recordedAt;
    if (!entryAt) {
      showAlert('Date invalide', 'Saisissez une date au format AAAA-MM-JJ et une heure au format HH:MM.');
      return;
    }
    if (entryAt.getTime() > recordedAt.getTime()) {
      showAlert('Date invalide', 'La date et l’heure d’entrée ne peuvent pas être dans le futur.');
      return;
    }
    const vehicle: Vehicle = {
      id: `${recordedAt.getTime()}-${normalizedPlate}`,
      plate: normalizedPlate,
      entryAt: entryAt.toISOString(),
      entryAgentName: profile?.displayName ?? 'Utilisateur local',
      photoUri: entryPhotos.plate?.uri ?? null,
      keyPhotoUri: entryPhotos.key?.uri ?? null,
      exitAt: null,
      keyNumber: normalizeReference(entryDetails.keyNumber),
      aisle: entryDetails.aisle,
      makeModel: [entryDetails.makeModel.trim(), entryDetails.model.trim()].filter(Boolean).join(' · ') || null,
    };

    savingEntry.current = true;
    setIsSaving(true);
    const storedPhotos: File[] = [];
    try {
      if (cloud) {
        const fingerprint = JSON.stringify([normalizedPlate, vehicle.entryAt, vehicle.photoUri, vehicle.keyPhotoUri, vehicle.keyNumber, vehicle.aisle, vehicle.makeModel]);
        const previous = entryRequest.current;
        if (previous?.fingerprint === fingerprint) {
          vehicle.id = previous.id;
          vehicle.entryAt = previous.entryAt;
        } else {
          vehicle.id = randomUUID();
          entryRequest.current = { fingerprint, id: vehicle.id, entryAt: vehicle.entryAt };
        }
        await registerCloudEntry(cloud, vehicle);
        setLoadAttempt((attempt) => attempt + 1);
        setFilter('active');
        closeAddModal();
        return;
      }
      await updateVehicles(async (current) => {
        if (current.some((item) => item.exitAt === null && normalizePlate(item.plate) === normalizedPlate)) {
          throw new Error('Cette plaque est déjà enregistrée dans le parking.');
        }
        if (Platform.OS !== 'web') {
          for (const field of ['photoUri', 'keyPhotoUri'] as const) {
            const uri = vehicle[field];
            if (!uri) continue;
            const source = new File(uri);
            const extension = /^\.[a-z0-9]+$/i.test(source.extension) ? source.extension : '.jpg';
            const filename = `plate-${recordedAt.getTime()}-${randomUUID().replace(/-/g, '')}${extension}`;
            const stored = new File(Paths.document, filename);
            storedPhotos.push(stored);
            await source.copy(stored);
            vehicle[field] = stored.uri;
          }
        }
        return [vehicle, ...current];
      });
      setFilter('active');
      closeAddModal();
    } catch (error) {
      try {
        for (const stored of storedPhotos) if (stored.exists) stored.delete();
      } catch {
        // Preserve the original write error if a temporary copy cannot be removed.
      }
      showAlert('Enregistrement impossible', getErrorMessage(error));
    } finally {
      savingEntry.current = false;
      setIsSaving(false);
    }
  }

  async function confirmRelease(document: ReleaseDocument) {
    if (!canEdit) throw new Error('Actualise le registre avant de valider l’enlèvement.');
    if (!cloud) {
      const deviceTime = Date.now();
      await withLocalRelease(document.number, (saved, documents) => updateVehicles((current) =>
        applyLocalRelease(saved, current, deviceTime, documents)));
      setNow(currentTime());
      return;
    }
    const confirmedAt = await confirmCloudRelease(document.number, cloud);
    setNow(currentTime());
    setLoadAttempt((attempt) => attempt + 1);
    return confirmedAt;
  }

  async function updateReleaseConfirmationDate(document: ReleaseDocument, confirmedAt: string) {
    if (!canManage) throw new Error('Seul un responsable peut corriger la date d’un enlèvement.');
    if (!canEdit) throw new Error('Actualise le registre avant de corriger la date d’un enlèvement.');
    const savedDate = await changeReleaseConfirmationDate(document.number, confirmedAt, cloud);
    setNow(currentTime());
    setLoadAttempt((attempt) => attempt + 1);
    return savedDate;
  }

  async function saveVehicleDetails(id: string, form: DetailsForm) {
    if (!canEdit) throw new Error('Actualise le registre avant de modifier la fiche.');
    const keyNumber = normalizeReference(form.keyNumber);
    const loadingNote = normalizeReference(form.loadingNote) || null;
    if (!validParkingPosition(keyNumber, form.aisle)) {
      throw new Error('Renseigne un numéro de clé et sélectionne une allée.');
    }
    if (loadingNote && !validLoadingNote(loadingNote)) throw new Error('Le numéro de bon est invalide.');
    const dateText = (form.entryAt ?? '').trim();
    const entryAt = dateText ? new Date(dateText.includes('T') ? dateText : dateText.replace(' ', 'T')).toISOString() : undefined;
    if (canManage && (!entryAt || Number.isNaN(Date.parse(entryAt)))) throw new Error('La date d’entrée est invalide.');
    const plate = normalizePlate(form.plate ?? '');
    if (canManage && !/^[\p{L}\p{N}]{1,32}$/u.test(plate)) throw new Error('La plaque est invalide.');
    const makeModel = [form.makeModel.trim(), form.model.trim()].filter(Boolean).join(' · ') || null;
    const details = { keyNumber, aisle: form.aisle, makeModel, loadingNote, ...(canManage && { plate, entryAt }) };
    if (cloud) {
      await saveCloudVisitDetails(cloud, id, details);
      setLoadAttempt((attempt) => attempt + 1);
      return;
    }
    await withLocalReleaseWrite(() => updateVehicles(async (current) => {
      const before = current.find((item) => item.id === id);
      if (!before) throw new Error('Le véhicule est introuvable.');
      if (entryAt && before.exitAt && Date.parse(entryAt) > Date.parse(before.exitAt)) {
        throw new Error('La date d’entrée doit précéder la sortie enregistrée.');
      }
      if (before.keyNumber !== keyNumber || before.aisle !== details.aisle ||
        (before.loadingNote ?? null) !== loadingNote) {
        await assertLocalVisitNotReserved(id);
      }
      if (canManage && current.some((item) => item.id !== id && item.exitAt === null && normalizePlate(item.plate) === plate)) {
        throw new Error('Cette plaque est déjà enregistrée dans le parking.');
      }
      return current.map((item) => item.id === id ? { ...item, ...details, ...(entryAt && { entryAt }) } : item);
    }));
  }

  async function changeVisitBilling(id: string, action: BillingAction) {
    if (billingUnavailable) throw new Error(billingUnavailable);
    if (action.remove && (!canManage || !canEdit)) {
      throw new Error('Seul un responsable peut retirer une prestation du registre à jour.');
    }

    function update(visit: Vehicle): Vehicle {
      const { service, remove } = action;
      if (!remove && (service.performedOn < billingDate(visit.entryAt, visit.entryTimeKnown, visit.billingTimeZone)
        || service.performedOn > billingDate(visit.exitAt ?? now, visit.exitAt ? visit.exitTimeKnown : true, visit.billingTimeZone))) {
        throw new Error('La date de réalisation doit être comprise dans le séjour.');
      }
      const remaining = (visit.billing?.services ?? []).filter((item) => item.id !== service.id);
      return { ...visit, billing: { services: remove ? remaining : [...remaining, service] } };
    }

    if (cloud) {
      await saveCloudService(cloud, id, action.service, action.remove,
        vehicles.find((visit) => visit.id === id)?.billingTimeZone);
      setVehicles((current) => current.map((visit) => {
        if (visit.id !== id) return visit;
        try {
          return update(visit);
        } catch {
          return visit;
        }
      }));
      setLoadAttempt((attempt) => attempt + 1);
      return;
    }
    await updateVehicles((current) => current.map((visit) => visit.id === id ? update(visit) : visit));
  }

  async function removeEntryData(id: string, action: 'entry' | StoredEntryPhotoKind) {
    if (!canManage || !canEdit) throw new Error('Seul un responsable peut effectuer cette suppression.');
    if (cloud) {
      if (action !== 'entry') {
        await removeCloudEntryPhoto(cloud, id, action);
        photoCache.current.delete(entryPhotoPath(cloud.parkingId, id, action));
        const cleared = action === 'key' ? { keyPhotoUri: null, expectsKeyPhoto: false }
          : { photoUri: null, expectsPhoto: false };
        setVehicles((current) => current.map((visit) => visit.id === id
          ? { ...visit, ...cleared } : visit));
      } else {
        await deleteCloudEntry(cloud, id);
        setVehicles((current) => current.filter((visit) => visit.id !== id));
      }
      setLoadAttempt((attempt) => attempt + 1);
      return;
    }
    await withLocalReleaseWrite(() => updateVehicles(async (current) => {
      const visit = current.find((item) => item.id === id);
      if (!visit) return current;
      if (visit.exitAt !== null) throw new Error('Le véhicule a déjà quitté le parking.');
      if (action === 'entry') {
        await assertLocalVisitNotReserved(id, 'de supprimer cette entrée');
        if (visit.billing?.services.length) throw new Error('Retire d’abord les prestations liées à cette entrée.');
        if (visit.photoUri || visit.keyPhotoUri) throw new Error('Retire d’abord les photos liées à cette entrée.');
        return current.filter((item) => item.id !== id);
      }
      const field = action === 'key' ? 'keyPhotoUri' : 'photoUri';
      const uri = visit[field];
      const filename = uri?.split('/').pop();
      if (Platform.OS !== 'web' && filename && /^plate-\d+-[a-z0-9]*\.[a-z0-9]+$/i.test(filename)) {
        const photo = new File(Paths.document, filename);
        if (photo.uri === uri && photo.exists) photo.delete();
      }
      return current.map((item) => item.id === id ? { ...item, [field]: null } : item);
    }));
  }

  const visibleTabs = WORKSPACE_TABS.filter(({ id }) => canManage || id !== 'finance');

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <KeyboardViewport style={styles.screen} hideAccessibility={Platform.OS === 'android' &&
        Boolean(isAddingVehicle || showProfile || showDeletionAudit || showStatement || billingVisit || detailVisit ||
          showExitReport || showEntryDocuments || documentPanel)}>
        <View style={styles.header}>
          <ParkBrand />
          {profile && <ProfileButton profile={profile} onPress={() => setShowProfile(true)} />}
        </View>

        {registerMode !== 'release' && <Text style={styles.testMode}>Environnement de test local</Text>}

        <View style={[styles.bodyRow, isWide && styles.bodyRowWide]}>
          <View accessibilityRole="tablist" style={[styles.workspaceTabs, isWide && styles.sideTabs]}>
            {visibleTabs.map(({ id, label }) => (
              <Pressable key={id} accessibilityRole="tab" accessibilityState={{ selected: id === selectedTab }}
                onPress={() => {
                  setNow(currentTime());
                  router.setParams({ tab: id });
                }} style={[styles.workspaceTab, isWide && styles.sideTab, id === selectedTab && styles.workspaceTabSelected]}>
                <Text style={styles.workspaceTabLabel}>{label}</Text>
              </Pressable>
            ))}
          </View>

          <ScrollView
            style={[styles.flexOne, isWide && styles.workspaceScroll]}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {selectedTab !== 'parking' ? (
              <Reports kind={selectedTab} cloud={cloud} vehicles={vehicles} asOf={now}
                billingTimeZone={billingTimeZone} storageOverrides={storageOverrides}
                visitOverrides={visitBillingOverrides}
                localError={loadError ?? (isLoading ? 'Chargement du registre…' : null)} />
            ) : (
              <>
                <View style={styles.topMetaRow}>
                  <Text style={styles.dateLabel}>
                    {new Date(now).toLocaleDateString('fr-FR', {
                      weekday: 'long',
                      day: 'numeric',
                      month: 'long',
                      timeZone: billingTimeZone ?? undefined,
                    })}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    disabled={!canEdit}
                    onPress={openAddModal}
                    style={({ pressed }) => [styles.primaryEntryBtn, (pressed || !canEdit) && styles.pressed]}
                  >
                    <Text style={styles.addButtonPlus}>+</Text>
                    <Text style={styles.addButtonText}>Nouvelle entrée</Text>
                  </Pressable>
                </View>

                <View style={styles.vehicleActions}>
                  {canManage && <Pressable accessibilityRole="button" onPress={() => {
                    setNow(currentTime());
                    setShowStatement(true);
                  }} style={[styles.exitButton, styles.actionButton]}>
                    <Text style={styles.exitButtonText}>Facturation</Text>
                  </Pressable>}
                  <Pressable accessibilityRole="button" disabled={!canEdit}
                    onPress={() => setDocumentPanel('loading')} style={[styles.exitButton, styles.actionButton]}>
                    <Text style={styles.exitButtonText}>Bon de chargement</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button"
                    onPress={() => setShowEntryDocuments(true)} style={[styles.exitButton, styles.actionButton]}>
                    <Text style={styles.exitButtonText}>Bons d’entrée</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button"
                    onPress={() => setDocumentPanel('release')} style={[styles.exitButton, styles.actionButton]}>
                    <Text style={styles.exitButtonText}>Bon de sortie</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={!canEdit}
                    onPress={() => { setNow(currentTime()); setShowExitReport(true); }} style={[styles.exitButton, styles.actionButton]}>
                    <Text style={styles.exitButtonText}>Rapport des sorties</Text>
                  </Pressable>
                </View>

                <View style={styles.summaryCard}>
                  <View style={styles.summaryTopRow}>
                    <View style={styles.liveLabel}>
                      <View style={styles.liveDot} />
                      <Text style={styles.liveText}>EN DIRECT</Text>
                    </View>
                    <Text style={styles.summaryCaption}>
                      Places disponibles · {freeSpots}/{capacity} ({availableSpotsPct} %)
                    </Text>
                  </View>
                  <View style={styles.summaryBottomRow}>
                    <Text style={styles.vehicleCount}>{String(activeVehicles.length).padStart(2, '0')}</Text>
                    <View style={styles.summaryDivider} />
                    <View style={styles.summaryStats}>
                      <Text style={styles.summaryStatNumber}>{todayEntries}</Text>
                      <Text style={styles.summaryStatLabel}>entrées aujourd’hui</Text>
                    </View>
                    <View style={styles.summaryDivider} />
                    <View style={styles.summaryStats}>
                      <Text style={styles.summaryStatNumber}>{todayExits}</Text>
                      <Text style={styles.summaryStatLabel}>sorties aujourd’hui</Text>
                    </View>
                  </View>
                  <View style={styles.summaryAccent} />
                </View>
                <Text style={styles.sectionSubtitle}>
                  {incomplete} fiche(s) à compléter
                </Text>

                <View style={styles.sectionHeading}>
                  <View>
                    <Text style={styles.sectionTitle}>Véhicules</Text>
                    <Text style={styles.sectionSubtitle}>Suivez les mouvements du parking</Text>
                  </View>
                </View>

                {loadError && (
                  <View>
                    <Text accessibilityRole="alert" style={styles.storageError}>
                      {loadError} {cloud ? 'Vérifiez votre connexion ou votre accès.' : 'Le registre est en lecture seule pour préserver les données.'}
                    </Text>
                    <Pressable accessibilityRole="button" disabled={isLoading} onPress={retryLoad}>
                      <Text style={styles.registerAction}>Réessayer le chargement</Text>
                    </Pressable>
                  </View>
                )}
                {hasRecoveryBackup && (
                  <Text accessibilityRole="alert" style={styles.storageError}>
                    Les données illisibles ont été mises de côté. Elles sont disponibles dans l’export du registre.
                  </Text>
                )}

                <View style={[styles.searchRow, isWide && styles.searchRowWide]}>
                  <View style={styles.flexOne}>
                    <Text style={styles.bonFilterLabel}>Recherche par plaque</Text>
                    <TextInput
                      accessibilityLabel="Rechercher uniquement par plaque" value={plateSearchInput} onChangeText={setPlateSearchInput}
                      placeholder="Saisir une plaque" autoCorrect={false} style={styles.plateResult}
                    />
                  </View>
                  <View style={styles.flexOne}>
                    <Text style={styles.bonFilterLabel}>Recherche par n° de clé</Text>
                    <TextInput
                      accessibilityLabel="Rechercher uniquement par numéro de clé" value={keySearchInput} onChangeText={setKeySearchInput}
                      placeholder="Saisir un numéro de clé" autoCorrect={false} style={styles.plateResult}
                    />
                  </View>
                </View>
                <View style={[styles.searchRow, isWide && styles.searchRowWide]}>
                  <View style={styles.flexOne}>
                    <Text style={styles.bonFilterLabel}>Filtrer par bon de chargement · numéro ou référence</Text>
                    <TextInput
                      accessibilityLabel="Numéro ou référence du bon de chargement"
                      value={bonFilterSearch}
                      onChangeText={(value) => {
                        setBonFilterSearch(value);
                        setBonFilterError('');
                      }}
                      onSubmitEditing={() => void applyBonFilter()}
                      placeholder="Ex. 000001 ou BOTP001"
                      autoCorrect={false}
                      style={styles.plateResult}
                    />
                  </View>
                </View>
                <Choice
                  label={isFilteringByBon ? 'Recherche du bon…' : 'Filtrer les véhicules par ce bon'}
                  disabled={isFilteringByBon || isLoading || !bonFilterSearch.trim()}
                  onPress={() => void applyBonFilter()}
                  selected={!!bonFilter}
                />
                {bonFilterError ? <Text accessibilityRole="alert" style={styles.storageError}>{bonFilterError}</Text> : null}
                {bonFilter && (
                  <>
                    <Text style={styles.sectionSubtitle}>
                      {bonFilter.label} · {visibleVehicles.length} véhicule(s) liés, présents ou sortis
                    </Text>
                    <Choice label="Effacer le filtre du bon" onPress={clearBonFilter} />
                  </>
                )}
                {!bonFilter && <View style={styles.filterBar}>
                  <FilterButton
                    label="En cours"
                    count={activeVehicles.length}
                    selected={filter === 'active'}
                    onPress={() => setFilter('active')}
                  />
                  <FilterButton
                    label="Historique"
                    count={historyVehicles.length}
                    selected={filter === 'history'}
                    onPress={() => setFilter('history')}
                  />
                </View>}
                {!bonFilter && filter === 'active' && (
                  <View>
                    <Text style={styles.aisleFilterLabel}>Filtrer par allée</Text>
                    <View style={styles.filterBar}>
                      <FilterButton
                        label="Toutes"
                        count={activeVehicles.length}
                        selected={aisleFilter === null}
                        onPress={() => setAisleFilter(null)}
                      />
                      {['A', 'B', 'C'].map((aisle) => (
                        <FilterButton
                          key={aisle}
                          label={aisle}
                          count={activeVehicles.filter((vehicle) => vehicle.aisle === aisle).length}
                          selected={aisleFilter === aisle}
                          onPress={() => setAisleFilter(aisle)}
                        />
                      ))}
                    </View>
                  </View>
                )}

                {isLoading ? (
                  <View style={styles.loadingState}>
                    <ActivityIndicator color={COLORS.ink} />
                    <Text style={styles.loadingText}>Chargement des véhicules…</Text>
                  </View>
                ) : visibleVehicles.length === 0 ? (
                  <View style={styles.emptyState}>
                    <View style={styles.emptyIcon}>
                      <Text style={styles.emptyIconText}>{filter === 'active' ? 'P' : '↗'}</Text>
                    </View>
                    <Text style={styles.emptyTitle}>
                      {bonFilter || plateSearch || keySearch ? 'Aucun véhicule trouvé' : aisleFilter && filter === 'active' ? `Aucun véhicule dans l’allée ${aisleFilter}` : filter === 'active' ? 'Parking vide pour le moment' : 'Pas encore d’historique'}
                    </Text>
                    <Text style={styles.emptyDescription}>
                      {bonFilter ? 'Aucun véhicule n’est associé à ce bon de chargement.' : plateSearch || keySearch ? 'Essaie avec une autre plaque ou un autre numéro de clé.' : aisleFilter && filter === 'active' ? `Aucun véhicule n’est actuellement affecté à l’allée ${aisleFilter}.` : filter === 'active'
                        ? loadError
                          ? 'Aucun véhicule présent ne peut être affiché.'
                          : 'Enregistrez une entrée pour commencer le suivi.'
                        : 'Les véhicules sortis apparaîtront ici.'}
                    </Text>
                    {!bonFilter && filter === 'active' && canEdit && !plateSearch && !keySearch && !aisleFilter && (
                      <Pressable onPress={openAddModal} style={styles.emptyAction}>
                        <Text style={styles.emptyActionText}>Enregistrer une entrée</Text>
                      </Pressable>
                    )}
                  </View>
                ) : (
                  <View style={[styles.vehicleList, isWide && styles.vehicleGrid]}>
                    {visibleVehicles.map((vehicle) => (
                      <VehicleCard
                        key={vehicle.id}
                        vehicle={vehicle}
                        now={now}
                        wide={isWide}
                        onEdit={canEdit ? () => setDetailVisitId(vehicle.id) : undefined}
                        onBilling={() => {
                          setNow(currentTime());
                          setBillingVisitId(vehicle.id);
                        }}
                      />
                    ))}
                  </View>
                )}

                <Text style={styles.localNotice}>
                  {cloud ? 'Registre partagé · actualisation toutes les 15 secondes' : 'Données enregistrées sur cet appareil'}
                </Text>
                {!cloud && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={isLoading || isExporting}
                    onPress={() => void exportRegister()}
                  >
                    <Text style={styles.registerAction}>
                      {isExporting ? 'Export en cours…' : 'Exporter les fiches du registre'}
                    </Text>
                  </Pressable>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardViewport>

      {showProfile && profile && onSignOut && (
        <ProfilePanel profile={profile} cloud={cloud} onClose={() => setShowProfile(false)} onSignOut={onSignOut}
          onOpenAudit={cloud && canManage ? () => {
            setShowProfile(false);
            setShowDeletionAudit(true);
          } : undefined} />
      )}
      {cloud && canManage && showDeletionAudit && (
        <DeletionAuditPanel cloud={cloud} onClose={() => setShowDeletionAudit(false)} />
      )}
      {canManage && showStatement && (
        <StatementPanel
          vehicles={vehicles} asOf={now} billingTimeZone={billingTimeZone} unavailable={billingUnavailable} storageOverrides={storageOverrides}
          visitOverrides={visitBillingOverrides}
          onClose={() => setShowStatement(false)}
        />
      )}
      {billingVisit && (
        <VisitBillingPanel
          key={billingVisit.id}
          visit={billingVisit} asOf={now} unavailable={billingUnavailable}
          canRemove={canManage && canEdit}
          onChange={(action) => changeVisitBilling(billingVisit.id, action)}
          onClose={() => setBillingVisitId(null)}
        />
      )}
      {detailVisit && (
        <EditVehiclePanel key={detailVisit.id} visit={detailVisit} onClose={() => setDetailVisitId(null)}
          onRemove={canManage && canEdit ? (action) => removeEntryData(detailVisit.id, action) : undefined}
          canManage={canManage} onSave={(form) => saveVehicleDetails(detailVisit.id, form)} />
      )}
      {showExitReport && (
        <ExitReportPanel vehicles={historyVehicles} asOf={now} onClose={() => setShowExitReport(false)} />
      )}
      {showEntryDocuments && <EntryDocumentPanel vehicles={vehicles} cloud={cloud} canIssue={canEdit}
        onClose={() => setShowEntryDocuments(false)} />}
      {documentPanel && (
        <LoadingNotePanel key={documentPanel} vehicles={vehicles} cloud={cloud} lookup={documentPanel === 'release'}
          canConfirm={canEdit} canManage={canManage && canEdit} onConfirm={confirmRelease} onCreate={() => setDocumentPanel('loading')}
          onUpdateConfirmationDate={updateReleaseConfirmationDate}
          onClose={() => setDocumentPanel(null)} />
      )}

      <KeyboardDialog onClose={requestCloseAddModal} visible={isAddingVehicle}>
        <KeyboardViewport modal style={styles.modalOverlay}>
          <Pressable onPress={requestCloseAddModal} style={styles.modalBackdrop} />
          <ScrollView
            style={styles.modalSheet}
            contentContainerStyle={styles.modalContent}
            keyboardShouldPersistTaps="handled"
            bounces={false}
          >
            <View style={styles.modalHandle} />
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Nouvelle entrée</Text>
                <Text style={styles.modalSubtitle}>Enregistrez un véhicule à son arrivée</Text>
              </View>
              <Pressable
                accessibilityLabel="Fermer"
                accessibilityRole="button"
                disabled={isEntryBusy}
                onPress={requestCloseAddModal}
                style={styles.closeButton}
              >
                <Text style={styles.closeButtonText}>×</Text>
              </Pressable>
            </View>

            <Text style={styles.entryStepLabel}>ÉTAPE {entryStep + 1} SUR {entryStepTitles.length}</Text>
            <Text style={styles.entryStepTitle}>{entryStepTitles[entryStep]}</Text>
            <View style={styles.entryProgress} accessibilityLabel={`Étape ${entryStep + 1} sur ${entryStepTitles.length}`}>
              {entryStepTitles.map((title, index) => <View key={title}
                style={[styles.entryProgressSegment, index <= entryStep && styles.entryProgressActive]} />)}
            </View>

            {entryStep === 0 && <>
              <Text style={styles.inputLabel}>PLAQUE D’IMMATRICULATION</Text>
              <TextInput ref={plateInput} accessibilityLabel="Plaque d’immatriculation" autoCapitalize="characters"
                autoCorrect={false} editable={!isEntryBusy} onChangeText={setPlate} placeholder="Saisir la plaque"
                placeholderTextColor={COLORS.muted} style={styles.plateResult} value={plate} />
              <EntryPhotoActions kind="plate" photo={entryPhotos.plate} busy={isEntryBusy}
                autoReadAvailable={canUseCloudRecognition} onTake={() => void takeEntryPhoto('plate')}
                onRetry={() => void retryEntryPhoto('plate')} onRemove={() => removeEntryPhoto('plate')} />
            </>}

            {entryStep === 1 && <View style={styles.detailsFields}>
              <VehicleDetailsFields value={entryDetails} onChange={setEntryDetails} disabled={isEntryBusy}
                includeKey includeAisle={false} includeMakeModel={false} keyInput={keyInput}
                keyActions={<EntryPhotoActions kind="key" photo={entryPhotos.key} busy={isEntryBusy}
                  onTake={() => void takeEntryPhoto('key')} onRetry={() => void retryEntryPhoto('key')}
                  onRemove={() => removeEntryPhoto('key')} />} />
            </View>}

            {entryStep === 2 && <View style={styles.detailsFields}>
              <VehicleDetailsFields value={entryDetails} onChange={setEntryDetails} disabled={isEntryBusy}
                includeKey={false} includeAisle includeMakeModel={false} />
            </View>}

            {entryStep === 3 && <View style={styles.detailsFields}>
              <VehicleDetailsFields value={entryDetails} onChange={setEntryDetails} disabled={isEntryBusy}
                includeKey={false} includeAisle={false} includeMakeModel includeModel
                makeModelActions={<View style={styles.vehiclePhotoActions}>
                  <EntryPhotoActions kind="vehicle" photo={entryPhotos.vehicle} busy={isEntryBusy}
                    autoReadAvailable={canUseCloudRecognition} onTake={() => void takeEntryPhoto('vehicle')}
                    onRetry={() => void retryEntryPhoto('vehicle')} onRemove={() => removeEntryPhoto('vehicle')} />
                  <EntryPhotoActions kind="vehicle-badge" photo={entryPhotos['vehicle-badge']} busy={isEntryBusy}
                    onTake={() => void takeEntryPhoto('vehicle-badge')} onRetry={() => void retryEntryPhoto('vehicle-badge')}
                    onRemove={() => removeEntryPhoto('vehicle-badge')} />
                </View>} />
            </View>}

            {entryStep === 4 && <>
              <View style={styles.entryReview}>
                <Text style={styles.entryReviewText}>Plaque · {normalizedPlate}</Text>
                <Text style={styles.entryReviewText}>N° de clé · {entryDetails.keyNumber.trim()}</Text>
                <Text style={styles.entryReviewText}>Allée / zone · {entryDetails.aisle}</Text>
                <Text style={styles.entryReviewText}>Marque · {entryDetails.makeModel.trim() || 'Non renseignée'}</Text>
                <Text style={styles.entryReviewText}>Modèle · {entryDetails.model.trim() || 'Non renseigné'}</Text>
              </View>
              <View style={styles.timeInfo}>
                <Text style={styles.timeInfoIcon}>◷</Text>
                <Text style={styles.timeInfoText}>
                  {cloud ? 'Date et heure enregistrées par le serveur selon le fuseau du parking.'
                    : 'Date et heure d’entrée enregistrées automatiquement au moment de l’enregistrement'}
                </Text>
              </View>
              {!cloud && <Choice disabled={isEntryBusy}
                label={manualEntryDate ? 'Revenir à la date et à l’heure actuelles' : 'Saisir manuellement la date et l’heure d’entrée'}
                onPress={toggleManualEntryDate} />}
              {!cloud && manualEntryDate && <View style={styles.entryDateFields}>
                <View style={styles.entryDateField}>
                  <Text style={styles.inputLabel}>DATE D’ENTRÉE · AAAA-MM-JJ</Text>
                  <TextInput accessibilityLabel="Date d’entrée, format année mois jour" autoCapitalize="none"
                    autoCorrect={false} editable={!isEntryBusy} maxLength={10} onChangeText={setEntryDateText}
                    placeholder="2026-11-27" placeholderTextColor={COLORS.muted} style={styles.entryDateInput} value={entryDateText} />
                </View>
                <View style={styles.entryDateField}>
                  <Text style={styles.inputLabel}>HEURE · HH:MM</Text>
                  <TextInput accessibilityLabel="Heure d’entrée, format heures minutes" autoCapitalize="none"
                    autoCorrect={false} editable={!isEntryBusy} maxLength={5} onChangeText={setEntryTimeText}
                    placeholder="08:30" placeholderTextColor={COLORS.muted} style={styles.entryDateInput} value={entryTimeText} />
                </View>
              </View>}
            </>}

            <View style={styles.entryStepActions}>
              {entryStep > 0 && <Choice disabled={isEntryBusy} label="Étape précédente" onPress={() => setEntryStep((step) => Math.max(0, step - 1))} />}
              {entryStep < 4 ? <Pressable accessibilityRole="button" disabled={isEntryBusy || !canEdit || !canContinueEntry}
                onPress={() => setEntryStep((step) => Math.min(4, step + 1))}
                style={({ pressed }) => [styles.submitButton, (pressed || isEntryBusy || !canEdit || !canContinueEntry) && styles.pressed]}>
                <Text style={styles.submitButtonText}>Continuer</Text>
              </Pressable> : <Pressable accessibilityRole="button"
                disabled={isEntryBusy || !canEdit || !isValidPlate || !validEntryDetails}
                onPress={() => void saveVehicleEntry()}
                style={({ pressed }) => [styles.submitButton, (pressed || isEntryBusy || !canEdit || !isValidPlate || !validEntryDetails) && styles.pressed]}>
                {isSaving ? <ActivityIndicator color={COLORS.ink} /> : <Text style={styles.submitButtonText}>Enregistrer l’entrée</Text>}
              </Pressable>}
            </View>
          </ScrollView>
        </KeyboardViewport>
      </KeyboardDialog>
    </SafeAreaView>
  );
}

function EntryPhotoActions({ kind, photo, busy, autoReadAvailable = true, onTake, onRetry, onRemove }: {
  kind: EntryPhotoKind; photo?: EntryPhoto; busy: boolean;
  autoReadAvailable?: boolean;
  onTake: () => void; onRetry: () => void; onRemove: () => void;
}) {
  const isPlate = kind === 'plate';
  const isKey = kind === 'key';
  const isVehicle = kind === 'vehicle' || kind === 'vehicle-badge';
  const isVehicleBadge = kind === 'vehicle-badge';
  const label = isPlate ? 'la plaque' : isKey ? 'le numéro de clé' : 'la marque et le modèle';
  const photoSubject = isPlate ? 'la plaque' : isKey ? 'le numéro de clé'
    : isVehicleBadge ? 'le logo ou le badge' : 'le véhicule entier';
  const failedTwice = photo?.status === 'unreadable' && photo.attempts >= 2;
  const retryableError = photo?.status === 'error'
    && ['connection', 'access', 'service'].includes(photo.failure ?? '');
  const errorMessages: Record<EntryPhotoFailure, string> = {
    unavailable: `Lecture automatique indisponible dans ce mode. Saisis ${label} manuellement; reconnecte-toi au registre partagé pour utiliser l’OCR.`,
    'too-large': 'La photo est trop volumineuse. Rapproche-toi du sujet, évite le zoom numérique et reprends-la.',
    connection: 'Connexion au service impossible. Vérifie le réseau puis réessaie avec cette photo.',
    access: 'Session expirée ou accès au parking refusé. Reconnecte-toi ou contacte un responsable.',
    service: `Le module de lecture est indisponible. Réessaie avec cette photo ou saisis ${label} manuellement.`,
    invalid: 'La photo temporaire est invalide ou inaccessible. Reprends-la ou saisis l’information manuellement.',
    'no-plate': 'Aucune plaque n’a été détectée. Rapproche-toi et cadre uniquement la plaque, bien de face.',
    'low-confidence': isPlate ? 'Les caractères restent incertains. Rapproche-toi, stabilise le téléphone et évite les reflets.'
      : 'La reconnaissance reste incertaine. Reprends une photo nette et bien éclairée.',
    ambiguous: isPlate ? 'Plusieurs plaques sont détectées. Cadre uniquement le véhicule à enregistrer.'
      : 'Plusieurs véhicules sont détectés. Cadre un seul véhicule à enregistrer.',
    'no-vehicle': 'Aucun véhicule n’a été reconnu. Photographie le véhicule entier, de trois-quarts.',
    'no-badge-text': 'Aucun nom de marque ou modèle n’a été lu sur le logo ou le badge. Rapproche-toi du texte ou photographie le véhicule entier.',
    'model-unavailable': 'La lecture de marque et modèle n’est pas activée pour le service. Saisis les informations manuellement.',
  };
  const message = photo?.status === 'success' ? `Vérifie ${label} avant d’enregistrer.`
    : photo?.status === 'reading' ? 'Lecture de la photo en cours…'
    : photo?.status === 'manual' ? `Photo ajoutée. Saisis ${label} à la main dans le navigateur.`
    : photo?.status === 'error' ? errorMessages[photo.failure ?? 'service']
    : photo?.status === 'unreadable' && photo.failure ? errorMessages[photo.failure]
    : failedTwice ? `La deuxième photo est illisible. La photo est conservée. Saisis ${label} à la main.`
    : 'Lecture incertaine. Reprends la photo de face, en rapprochant et en évitant les reflets.';
  return (
    <View style={styles.entryPhotoActions}>
      {!photo && !isKey && <Text style={styles.entryPhotoMessage}>
        {autoReadAvailable
          ? isPlate
            ? 'Parko tentera la lecture automatique. Vérifie ou corrige le numéro détecté avant l’enregistrement.'
            : isVehicleBadge
              ? 'Cadre le texte du logo ou badge. La lecture se fait sur cet appareil.'
              : 'Photographie le véhicule entier : Parko proposera une marque et un modèle à vérifier.'
          : isVehicle
            ? 'Lecture du véhicule entier indisponible dans ce mode. Utilise la photo du logo ou du badge, ou saisis les champs.'
            : 'Lecture automatique indisponible dans ce mode. La saisie manuelle reste disponible.'}
      </Text>}
      {photo && <View style={styles.entryPhotoReview}>
        <Image source={{ uri: photo.uri }} accessibilityLabel={isPlate ? 'Photo de la plaque' : isKey ? 'Photo du numéro de clé' : 'Photo du véhicule'}
          resizeMode="contain" style={styles.photoPreview} />
        <Text accessibilityLiveRegion="polite" style={styles.entryPhotoMessage}>{message}</Text>
      </View>}
      <Choice disabled={busy} onPress={onTake}
        label={photo?.status === 'unreadable' ? `Reprendre en photo ${photoSubject}`
          : photo ? `Remplacer la photo — ${photoSubject}` : `Photographier ${photoSubject}`} />
      {retryableError && <Choice disabled={busy} onPress={onRetry} label="Réessayer la lecture de cette photo" />}
      {photo && photo.status !== 'reading' && <Choice label={isPlate ? 'Retirer la photo de la plaque'
        : isKey ? 'Retirer la photo du numéro de clé'
          : isVehicleBadge ? 'Retirer la photo du logo ou badge' : 'Retirer la photo du véhicule'}
        disabled={busy} onPress={onRemove} />}
    </View>
  );
}

function FilterButton({
  label,
  count,
  selected,
  onPress,
}: {
  label: string;
  count: number;
  selected: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.filterButton, selected && styles.filterButtonSelected]}
    >
      <Text style={[styles.filterButtonText, selected && styles.filterButtonTextSelected]}>
        {label}
      </Text>
      <Text style={[styles.filterCount, selected && styles.filterCountSelected]}>{count}</Text>
    </Pressable>
  );
}

function VehicleCard({
  vehicle,
  now,
  wide = false,
  onEdit,
  onBilling,
}: {
  vehicle: Vehicle;
  now: number;
  wide?: boolean;
  onEdit?: () => void;
  onBilling: () => void;
}) {
  const isActive = vehicle.exitAt === null;
  const endAt = vehicle.exitAt ?? new Date(now).toISOString();
  const duration = formatDuration(vehicle.entryAt, endAt);

  return (
    <View style={[styles.vehicleCard, wide && styles.vehicleCardWide]}>
      <View style={styles.vehicleCardTop}>
        {vehicle.photoUri ? (
          <Image source={{ uri: vehicle.photoUri }} style={styles.platePhoto} />
        ) : (
          <View style={styles.platePlaceholder}>
            <Text style={styles.platePlaceholderText}>{vehicle.plate}</Text>
          </View>
        )}
        <View style={styles.vehicleInfo}>
          <Text style={styles.vehiclePlate}>{vehicle.plate}</Text>
          <Text style={styles.vehicleEntry}>Clé {vehicle.keyNumber || '—'} · Allée {vehicle.aisle || '—'}</Text>
          {vehicle.keyPhotoUri && <Image source={{ uri: vehicle.keyPhotoUri }} resizeMode="contain"
            accessibilityLabel="Photo du numéro de clé" style={styles.photoPreview} />}
          {vehicle.makeModel && <Text style={styles.vehicleEntry}>{vehicle.makeModel}</Text>}
          {vehicle.loadingNote && <Text style={styles.vehicleEntry}>Bon · {vehicle.loadingNote}</Text>}
          {isVisitIncomplete(vehicle) && <Text style={styles.vehicleIncomplete}>Fiche à compléter</Text>}
          <Text style={styles.vehicleEntry}>Entrée · {formatDateTime(vehicle.entryAt, vehicle.entryTimeKnown)}</Text>
          <Text style={styles.vehicleEntry}>Enregistré par · {vehicle.entryAgentName?.trim() || UNKNOWN_ENTRY_AGENT}</Text>
          {vehicle.exitAt && (
            <Text style={styles.vehicleEntry}>Sortie · {formatDateTime(vehicle.exitAt, vehicle.exitTimeKnown)}</Text>
          )}
        </View>
        <View style={[styles.vehicleStatus, isActive ? styles.statusActive : styles.statusDone]}>
          <Text
            style={[
              styles.vehicleStatusText,
              isActive ? styles.statusTextActive : styles.statusTextDone,
            ]}
          >
            {isActive ? 'PRÉSENT' : 'SORTI'}
          </Text>
        </View>
      </View>

      <View style={styles.vehicleCardBottom}>
        <View>
          <Text style={styles.durationLabel}>{isActive ? 'TEMPS ÉCOULÉ' : 'DURÉE TOTALE'}</Text>
          <Text style={styles.durationValue}>
            {vehicle.entryTimeKnown === false || vehicle.exitTimeKnown === false ? 'Heure inconnue' : duration}
          </Text>
        </View>
        <View style={styles.cardActions}>
          {onEdit && (
            <Pressable accessibilityRole="button" onPress={onEdit} style={styles.exitButton}>
              <Text style={styles.exitButtonText}>{isActive ? 'Modifier la fiche' : 'Modifier les informations'}</Text>
            </Pressable>
          )}
          <Pressable accessibilityRole="button" onPress={onBilling} style={styles.exitButton}>
            <Text style={styles.exitButtonText}>Prestations</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function ParkBrand({ large = false }: { large?: boolean }) {
  return (
    <View style={[styles.brand, large && styles.largeBrand]}>
      <View style={[styles.logoFrame, large && styles.largeLogoFrame]}>
        <Image source={parkLogo} accessibilityLabel="PerfectLine Park" accessible resizeMode="contain"
          style={[styles.logoImage, large && styles.largeLogoImage]} />
      </View>
      <View style={large && styles.largeBrandText}>
        <Text accessibilityRole="header" style={[styles.brandName, large && styles.largeBrandName]}>Parko</Text>
        {version && (
          <Text style={styles.version} accessibilityLabel={`Version ${version}${buildVersion ? `, build ${buildVersion}` : ''}`}>
            v{version}{buildVersion ? ` (${buildVersion})` : ''}
          </Text>
        )}
      </View>
      {registerMode !== 'release' && large && <Text style={styles.registerAction}>Environnement de test local</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  testMode: { color: COLORS.muted, fontWeight: '700', paddingHorizontal: 18, marginBottom: 8 },
  bodyRow: { flex: 1 },
  bodyRowWide: { flexDirection: 'row', alignItems: 'stretch' },
  workspaceScroll: { minHeight: 0 },
  workspaceTabs: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 18, paddingBottom: 8 },
  sideTabs: {
    width: 224,
    flexDirection: 'column',
    paddingLeft: 18,
    paddingRight: 4,
    paddingTop: 4,
  },
  workspaceTab: {
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'center',
  },
  sideTab: { width: '100%' },
  workspaceTabSelected: { backgroundColor: COLORS.orangeTint, borderColor: COLORS.orange },
  workspaceTabLabel: { color: COLORS.ink, fontSize: 13, fontWeight: '800' },
  topMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  primaryEntryBtn: {
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    backgroundColor: COLORS.orange,
    paddingHorizontal: 16,
    minHeight: 44,
    borderRadius: 12,
  },
  vehicleActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
  actionButton: { flexBasis: '46%', flexGrow: 1, justifyContent: 'center', minHeight: 44 },
  detailsFields: { marginTop: 14 },
  vehiclePhotoActions: { gap: 8 },
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
    borderTopWidth: 3,
    borderTopColor: COLORS.orange,
  },
  screen: {
    flex: 1,
  },
  header: {
    minHeight: 76,
    paddingHorizontal: 20,
    backgroundColor: COLORS.white,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    marginBottom: 12,
    flexDirection: 'row',
    gap: 12,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  largeBrand: { flexDirection: 'column', gap: 6 },
  largeBrandText: { alignItems: 'center' },
  brandName: { color: COLORS.ink, fontSize: 22, fontWeight: '900' },
  largeBrandName: { fontSize: 30 },
  version: { color: COLORS.muted, fontSize: 11, fontWeight: '600' },
  logoFrame: { width: 136, height: 52, borderRadius: 10, overflow: 'hidden', backgroundColor: COLORS.white },
  logoImage: { width: '100%', height: '100%' },
  largeLogoFrame: { width: 220, height: 96, borderRadius: 12 },
  largeLogoImage: { width: '100%', height: '100%' },
  scrollContent: {
    paddingHorizontal: 20,
    paddingBottom: 36,
  },
  dateLabel: {
    color: COLORS.muted,
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'capitalize',
  },
  summaryCard: {
    backgroundColor: COLORS.ink,
    borderRadius: 16,
    borderTopWidth: 3,
    borderTopColor: COLORS.orange,
    padding: 20,
    overflow: 'hidden',
    minHeight: 152,
  },
  summaryTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  liveLabel: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  liveDot: {
    height: 8,
    width: 8,
    borderRadius: 4,
    backgroundColor: COLORS.orange,
  },
  liveText: {
    color: COLORS.orange,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  summaryCaption: {
    color: COLORS.onDarkMuted,
    fontSize: 12,
    fontWeight: '600',
  },
  summaryBottomRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    marginTop: 14,
  },
  vehicleCount: {
    color: COLORS.white,
    fontSize: 44,
    fontWeight: '800',
    letterSpacing: -1.5,
    lineHeight: 50,
  },
  summaryDivider: {
    width: 1,
    height: 36,
    backgroundColor: COLORS.onDarkBorder,
    marginHorizontal: 18,
  },
  summaryStats: {
    gap: 2,
  },
  summaryStatNumber: {
    color: COLORS.white,
    fontSize: 19,
    fontWeight: '800',
  },
  summaryStatLabel: {
    color: COLORS.onDarkMuted,
    fontSize: 11,
  },
  summaryAccent: {
    position: 'absolute',
    right: -48,
    bottom: -83,
    height: 160,
    width: 160,
    borderRadius: 80,
    borderWidth: 1,
    borderColor: COLORS.onDarkBorder,
  },
  sectionHeading: {
    marginTop: 22,
    marginBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionTitle: {
    color: COLORS.ink,
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  sectionSubtitle: {
    color: COLORS.muted,
    fontSize: 12,
    marginTop: 6,
  },
  addButtonPlus: {
    color: COLORS.ink,
    fontSize: 20,
    fontWeight: '700',
    lineHeight: 22,
  },
  addButtonText: {
    color: COLORS.ink,
    fontSize: 13,
    fontWeight: '800',
  },
  searchRow: { gap: 4 },
  searchRowWide: { flexDirection: 'row', gap: 14 },
  filterBar: {
    backgroundColor: COLORS.neutral,
    borderRadius: 14,
    padding: 4,
    flexDirection: 'row',
    marginTop: 10,
    marginBottom: 14,
  },
  aisleFilterLabel: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '800',
    marginTop: 2,
  },
  bonFilterLabel: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '800',
    marginTop: 10,
    marginBottom: 6,
  },
  filterButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 7,
  },
  filterButtonSelected: {
    backgroundColor: COLORS.white,
    shadowColor: COLORS.ink,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.07,
    shadowRadius: 3,
    elevation: 1,
  },
  filterButtonText: {
    color: COLORS.muted,
    fontSize: 13,
    fontWeight: '700',
  },
  filterButtonTextSelected: {
    color: COLORS.ink,
  },
  filterCount: {
    color: COLORS.muted,
    fontSize: 11,
    fontWeight: '700',
    backgroundColor: COLORS.border,
    overflow: 'hidden',
    borderRadius: 8,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  filterCountSelected: {
    color: COLORS.ink,
    backgroundColor: COLORS.orangeTint,
  },
  vehicleList: {
    gap: 12,
  },
  vehicleGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  vehicleCard: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  vehicleCardWide: {
    flexBasis: '48.8%',
    flexGrow: 1,
  },
  vehicleCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  platePhoto: {
    height: 54,
    width: 70,
    borderRadius: 10,
    backgroundColor: COLORS.border,
  },
  platePlaceholder: {
    height: 48,
    minWidth: 74,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 2,
    borderColor: COLORS.ink,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.background,
  },
  platePlaceholderText: {
    color: COLORS.ink,
    fontWeight: '900',
    fontSize: 11,
    letterSpacing: 0.4,
  },
  vehicleInfo: {
    flex: 1,
    marginLeft: 12,
    gap: 4,
  },
  vehiclePlate: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  vehicleEntry: {
    color: COLORS.muted,
    fontSize: 11,
  },
  vehicleIncomplete: {
    color: COLORS.orangeDark,
    fontSize: 11,
    fontWeight: '800',
  },
  vehicleStatus: {
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 5,
    alignSelf: 'flex-start',
  },
  statusActive: {
    backgroundColor: COLORS.orangeTint,
  },
  statusDone: {
    backgroundColor: COLORS.neutral,
  },
  vehicleStatusText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  statusTextActive: {
    color: COLORS.ink,
  },
  statusTextDone: {
    color: COLORS.muted,
  },
  vehicleCardBottom: {
    borderTopWidth: 1,
    borderTopColor: COLORS.neutral,
    marginTop: 13,
    paddingTop: 11,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  durationLabel: {
    color: COLORS.muted,
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  durationValue: {
    color: COLORS.ink,
    fontSize: 12,
    fontWeight: '700',
    marginTop: 3,
  },
  exitButton: {
    minHeight: 44,
    backgroundColor: COLORS.orangeTint,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  exitButtonText: {
    color: COLORS.ink,
    fontSize: 12,
    fontWeight: '800',
  },
  loadingState: {
    height: 178,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  loadingText: {
    color: COLORS.muted,
    fontSize: 12,
  },
  storageError: {
    color: COLORS.error,
    fontWeight: '700',
    marginVertical: 10,
  },
  emptyState: {
    backgroundColor: COLORS.white,
    borderRadius: 16,
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 26,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  emptyIcon: {
    height: 44,
    width: 44,
    borderRadius: 14,
    backgroundColor: COLORS.orangeTint,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  emptyIconText: {
    color: COLORS.ink,
    fontSize: 20,
    fontWeight: '800',
  },
  emptyTitle: {
    color: COLORS.ink,
    fontSize: 15,
    fontWeight: '800',
    textAlign: 'center',
  },
  emptyDescription: {
    color: COLORS.muted,
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    marginTop: 6,
  },
  emptyAction: {
    minHeight: 44,
    backgroundColor: COLORS.orange,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    justifyContent: 'center',
    marginTop: 15,
  },
  emptyActionText: {
    color: COLORS.ink,
    fontSize: 12,
    fontWeight: '800',
  },
  localNotice: {
    color: COLORS.muted,
    textAlign: 'center',
    fontSize: 11,
    marginTop: 18,
  },
  signIn: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    paddingHorizontal: 20,
    paddingTop: 28,
    paddingBottom: 32,
  },
  authCard: {
    gap: 12,
    backgroundColor: COLORS.white,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 22,
  },
  registerAction: {
    color: COLORS.orangeDark,
    fontSize: 12,
    fontWeight: '700',
    paddingVertical: 12,
    textAlign: 'center',
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: COLORS.overlay,
  },
  modalSheet: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
    maxHeight: '100%',
    backgroundColor: COLORS.background,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
  },
  modalContent: {
    paddingHorizontal: 22,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 28 : 22,
  },
  modalHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: COLORS.border,
    alignSelf: 'center',
    marginBottom: 16,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 20,
  },
  modalTitle: {
    color: COLORS.ink,
    fontSize: 21,
    fontWeight: '800',
  },
  modalSubtitle: {
    color: COLORS.muted,
    fontSize: 12,
    marginTop: 4,
  },
  entryStepLabel: { color: COLORS.orangeDark, fontSize: 10, fontWeight: '800', letterSpacing: 1, marginBottom: 4 },
  entryStepTitle: { color: COLORS.ink, fontSize: 19, fontWeight: '800', marginBottom: 10 },
  entryProgress: { flexDirection: 'row', gap: 5, marginBottom: 20 },
  entryProgressSegment: { flex: 1, height: 4, borderRadius: 2, backgroundColor: COLORS.border },
  entryProgressActive: { backgroundColor: COLORS.orange },
  entryReview: { gap: 10, backgroundColor: COLORS.white, borderColor: COLORS.border, borderWidth: 1, borderRadius: 12, padding: 14 },
  entryReviewText: { color: COLORS.ink, fontSize: 14, fontWeight: '600' },
  entryStepActions: { gap: 4, marginTop: 12 },
  closeButton: {
    height: 44,
    width: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
    backgroundColor: COLORS.neutral,
  },
  closeButtonText: {
    color: COLORS.ink,
    fontSize: 24,
    lineHeight: 26,
  },
  inputLabel: {
    color: COLORS.muted,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.9,
    marginBottom: 6,
  },
  plateResult: {
    minHeight: 48,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  entryPhotoActions: { gap: 8, marginTop: 8 },
  photoPreview: { height: 72, width: 108, borderRadius: 10, backgroundColor: COLORS.border },
  entryPhotoReview: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  entryPhotoMessage: { flex: 1, color: COLORS.muted, fontSize: 13 },
  timeInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 16,
    marginBottom: 14,
  },
  timeInfoIcon: {
    color: COLORS.ink,
    fontSize: 16,
    fontWeight: '700',
  },
  timeInfoText: {
    flex: 1,
    color: COLORS.muted,
    fontSize: 11,
  },
  entryDateFields: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
    marginBottom: 16,
  },
  entryDateField: {
    flex: 1,
    minWidth: 0,
  },
  entryDateInput: {
    minHeight: 48,
    backgroundColor: COLORS.white,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 0,
  },
  submitButton: {
    minHeight: 48,
    marginTop: 8,
    backgroundColor: COLORS.orange,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  submitButtonText: {
    color: COLORS.ink,
    fontSize: 14,
    fontWeight: '800',
  },
  authLinkButton: { alignSelf: 'center', padding: 10 },
  authLinkText: { color: COLORS.orangeDark, fontSize: 13, fontWeight: '700' },
  pressed: {
    opacity: 0.76,
  },
});

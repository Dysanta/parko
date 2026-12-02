import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { Base64 } from 'js-base64';

// Keep every SecureStore value below the small per-item limits enforced by
// some iOS releases. Supabase sessions are split into independently encrypted
// chunks and made visible by writing the manifest last.
const chunkLength = 1_400;
const manifestSuffix = '.__parko_secure_manifest';
const legacyInstallMarker = '@parko/secure-session-install-v1';
let serialQueue = Promise.resolve();
let generation = 0;

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = serialQueue.then(operation, operation);
  serialQueue = result.then(() => undefined, () => undefined);
  return result;
}

function chunkKey(key: string, id: string, index: number) {
  return `${key}.__parko_${id}_${index}`;
}

async function readManifest(key: string) {
  const value = await SecureStore.getItemAsync(`${key}${manifestSuffix}`);
  if (!value) return null;
  const match = /^v1\|([a-z0-9]+)\|(\d+)$/.exec(value);
  if (!match) throw new Error('La session sécurisée est illisible. Reconnecte-toi.');
  const count = Number(match[2]);
  if (!Number.isSafeInteger(count) || count < 1 || count > 256) {
    throw new Error('La session sécurisée est invalide. Reconnecte-toi.');
  }
  return { id: match[1], count };
}

async function deleteGeneration(key: string, id: string, count: number) {
  await Promise.all(Array.from({ length: count }, (_, index) =>
    SecureStore.deleteItemAsync(chunkKey(key, id, index))));
}

async function writeSecure(key: string, value: string) {
  const previous = await readManifest(key);
  const encoded = Base64.encode(value);
  const parts = Array.from({ length: Math.ceil(encoded.length / chunkLength) }, (_, index) =>
    encoded.slice(index * chunkLength, (index + 1) * chunkLength));
  if (!parts.length) parts.push('');
  const id = `${Date.now().toString(36)}${(generation++).toString(36)}`;
  try {
    await Promise.all(parts.map((part, index) => SecureStore.setItemAsync(chunkKey(key, id, index), part)));
    await SecureStore.setItemAsync(`${key}${manifestSuffix}`, `v1|${id}|${parts.length}`);
  } catch (error) {
    await deleteGeneration(key, id, parts.length).catch(() => {});
    throw new Error(`Impossible de protéger la session sur cet appareil : ${error instanceof Error ? error.message : 'stockage sécurisé indisponible'}`);
  }
  if (previous) await deleteGeneration(key, previous.id, previous.count).catch(() => {});
}

async function clearSecure(key: string) {
  const current = await readManifest(key).catch(() => null);
  await SecureStore.deleteItemAsync(`${key}${manifestSuffix}`);
  if (current) await deleteGeneration(key, current.id, current.count);
}

async function prepareInstall(key: string) {
  const marker = `${legacyInstallMarker}:${key}`;
  if (await AsyncStorage.getItem(marker)) return;

  // Preserve an existing user's session during the one-time AsyncStorage to
  // SecureStore migration. On a fresh install/reinstall there is no legacy
  // marker, so remove a Keychain value that could otherwise survive iOS removal.
  const legacy = await AsyncStorage.getItem(key);
  if (legacy) {
    await writeSecure(key, legacy);
    await AsyncStorage.removeItem(key);
  } else {
    await clearSecure(key);
  }
  await AsyncStorage.setItem(marker, '1');
}

export const secureAuthStorage = {
  getItem(key: string) {
    return serialize(async () => {
      await prepareInstall(key);
      const manifest = await readManifest(key);
      if (!manifest) return null;
      const parts = await Promise.all(Array.from({ length: manifest.count }, (_, index) =>
        SecureStore.getItemAsync(chunkKey(key, manifest.id, index))));
      if (parts.some((part) => part === null)) {
        await clearSecure(key);
        return null;
      }
      try {
        return Base64.decode((parts as string[]).join(''));
      } catch {
        await clearSecure(key);
        return null;
      }
    });
  },
  setItem(key: string, value: string) {
    return serialize(async () => {
      await prepareInstall(key);
      await writeSecure(key, value);
    });
  },
  removeItem(key: string) {
    return serialize(async () => {
      await AsyncStorage.removeItem(key);
      await clearSecure(key);
    });
  },
};

export async function checkSecureAuthStorage() {
  // SecureStore keys only accept alphanumeric characters, dots, hyphens, and
  // underscores. Keep this health check within that native API constraint.
  const key = `parko-storage-check-${Date.now().toString(36)}`;
  const value = 'secure-storage-ready';
  try {
    await SecureStore.setItemAsync(key, value);
    if (await SecureStore.getItemAsync(key) !== value) throw new Error('Le contrôle du stockage sécurisé a échoué.');
  } catch (error) {
    throw new Error(`Connexion annulée : stockage sécurisé indisponible. ${error instanceof Error ? error.message : ''}`.trim());
  } finally {
    await SecureStore.deleteItemAsync(key).catch(() => {});
  }
}

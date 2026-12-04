import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { recognizeText } from 'expo-ocr-kit';
import { Platform } from 'react-native';
import { cloudConfig } from './cloudRegister';
import { detailsForm } from './vehicleDetails';
import { registerStorageKey } from './registerEnvironment';
import { extractKeyNumber, type EntryPhotoKind, type EntryPhotos } from './entryOcr';

export const CAMERA_DRAFT_KEY = registerStorageKey('@stationnement/camera-draft');

export async function preparePhoto(asset: ImagePicker.ImagePickerAsset) {
  if (Platform.OS === 'web') {
    try {
      const image = new window.Image();
      image.src = asset.uri;
      await image.decode();
      const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Le navigateur ne peut pas traiter cette photo.');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.75);
    } finally {
      URL.revokeObjectURL(asset.uri);
    }
  }

  // The camera result is temporary. Keep it there until the entry is saved.
  return asset.uri;
}

export function discardTemporaryPhoto(photoUri: string | null) {
  if (!photoUri || Platform.OS === 'web') return;

  try {
    const cacheUri = Paths.cache.uri.replace(/\/$/, '');
    // ImagePicker versions/platforms place captures either directly in the
    // cache root or in an ImagePicker subdirectory. These URIs are only passed
    // here from the temporary entry-photo flow, so delete any cache-local file.
    if (!photoUri.startsWith(`${cacheUri}/`)) return;
    const photo = new File(photoUri);
    if (photo.exists) photo.delete();
  } catch {
    // The device can clear cached camera files even if immediate deletion fails.
  }
}

export async function readEntryPhoto(photoUri: string, kind: EntryPhotoKind) {
  if (kind === 'plate') {
    if (!cloudConfig || cloudConfig === 'invalid') {
      throw new Error('La lecture des plaques par Plate Recognizer nécessite une connexion au registre PARKO. Tu peux saisir la plaque manuellement.');
    }

    const blob = Platform.OS === 'web'
      ? await fetch(photoUri).then(async (response) => {
          if (!response.ok) throw new Error('La photo de la plaque est inaccessible.');
          return response.blob();
        })
      : new Blob([await new File(photoUri).arrayBuffer()], { type: 'image/jpeg' });
    if (blob.size === 0) throw new Error('La photo de la plaque est vide.');
    if (blob.size > 3 * 1024 * 1024) {
      throw new Error('La photo dépasse la limite de 3 Mo de Plate Recognizer. Reprends-la en cadrant plus près la plaque.');
    }

    const body = new FormData();
    body.append('image', blob, 'plate.jpg');
    body.append('parking_id', cloudConfig.parkingId);
    const { data, error } = await cloudConfig.client.functions.invoke('recognize-plate', { body });
    if (error) throw new Error('Le service de lecture de plaque est momentanément indisponible.');
    const plate = data && typeof data.plate === 'string' ? data.plate : null;
    return plate && /^[A-Z0-9]{1,32}$/.test(plate) ? plate : null;
  }

  const result = await recognizeText(photoUri);
  return extractKeyNumber(result.text);
}

export async function recoverCameraDraft() {
  const draft = await AsyncStorage.getItem(CAMERA_DRAFT_KEY);
  const result = await ImagePicker.getPendingResultAsync();
  if (draft === null) return null;
  await AsyncStorage.removeItem(CAMERA_DRAFT_KEY);
  if (result && 'code' in result) throw new Error(result.message);
  const asset = result?.assets?.[0];
  if (!asset) return null;
  const saved = draft === 'pending-photo' ? '' : JSON.parse(draft);
  return {
    previousPlate: typeof saved === 'string' ? saved : saved.plate,
    details: typeof saved === 'string' ? detailsForm() : detailsForm(saved.details),
    kind: saved?.kind === 'key' ? 'key' as const : 'plate' as const,
    attempts: saved?.attempts === 2 ? 2 : 1,
    photos: (saved?.photos ?? {}) as EntryPhotos,
    photoUri: await preparePhoto(asset),
  };
}

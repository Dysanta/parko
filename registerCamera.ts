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

export function captureWebCameraPhoto(kind: EntryPhotoKind) {
  if (Platform.OS !== 'web' || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error('La caméra n’est pas disponible dans ce navigateur. Utilise un navigateur récent en HTTPS ou saisis la plaque manuellement.'));
  }

  return new Promise<string | null>((resolve, reject) => {
    const overlay = document.createElement('div');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '2147483647', display: 'flex',
      alignItems: 'center', justifyContent: 'center', padding: '20px',
      boxSizing: 'border-box', background: 'rgba(0, 0, 0, 0.82)',
    });
    const panel = document.createElement('section');
    Object.assign(panel.style, {
      width: 'min(100%, 820px)', padding: '20px', boxSizing: 'border-box',
      borderRadius: '16px', background: '#fff', color: '#171717',
      font: '600 16px system-ui, sans-serif',
    });
    const title = document.createElement('h2');
    const itemLabel = kind === 'plate' ? 'la plaque' : 'le numéro de clé';
    title.textContent = `Photographier ${itemLabel}`;
    Object.assign(title.style, { margin: '0 0 12px', fontSize: '20px' });
    const instruction = document.createElement('p');
    instruction.textContent = `Place ${itemLabel} dans le cadre, puis prends la photo.`;
    Object.assign(instruction.style, { margin: '0 0 14px', color: '#555', fontWeight: '400' });
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    Object.assign(video.style, {
      display: 'block', width: '100%', maxHeight: '65vh', minHeight: '220px',
      objectFit: 'contain', borderRadius: '10px', background: '#111',
    });
    const actions = document.createElement('div');
    Object.assign(actions.style, { display: 'flex', gap: '12px', marginTop: '16px' });
    const buttonStyle = {
      minHeight: '46px', flex: '1', border: '1px solid #ddd', borderRadius: '10px',
      padding: '10px 14px', font: '600 15px system-ui, sans-serif', cursor: 'pointer',
    };
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Annuler';
    Object.assign(cancel.style, buttonStyle, { background: '#fff', color: '#171717' });
    const capture = document.createElement('button');
    capture.type = 'button';
    capture.textContent = 'Prendre la photo';
    capture.disabled = true;
    Object.assign(capture.style, buttonStyle, { background: '#ff8018', color: '#171717', border: '0' });
    actions.append(cancel, capture);
    panel.append(title, instruction, video, actions);
    overlay.append(panel);
    document.body.append(overlay);

    let stream: MediaStream | null = null;
    let finished = false;
    const finish = (photo: string | null, error?: Error) => {
      if (finished) return;
      finished = true;
      stream?.getTracks().forEach((track) => track.stop());
      video.pause();
      video.srcObject = null;
      overlay.remove();
      if (error) reject(error);
      else resolve(photo);
    };

    cancel.addEventListener('click', () => finish(null));
    capture.addEventListener('click', () => {
      if (!video.videoWidth || !video.videoHeight) return;
      try {
        const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Le navigateur ne peut pas traiter cette photo.');
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.82));
      } catch {
        finish(null, new Error('La photo n’a pas pu être capturée. Réessaie ou saisis l’information manuellement.'));
      }
    });
    video.addEventListener('loadedmetadata', () => { capture.disabled = false; }, { once: true });

    // Call getUserMedia directly in the click-triggered call stack so browsers
    // can show their camera permission prompt.
    void navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then(async (cameraStream) => {
        if (finished) {
          cameraStream.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = cameraStream;
        video.srcObject = cameraStream;
        await video.play();
      })
      .catch((problem: unknown) => {
        const name = problem instanceof DOMException ? problem.name : '';
        const message = name === 'NotAllowedError'
          ? 'Autorise l’accès à la caméra dans ton navigateur, puis réessaie.'
          : name === 'NotFoundError'
            ? 'Aucune caméra n’a été détectée sur cet appareil.'
            : 'La caméra ne peut pas être ouverte. Vérifie les autorisations du navigateur.';
        finish(null, new Error(message));
      });
  });
}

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

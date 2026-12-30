import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { recognizeText } from 'expo-ocr-kit';
import { Platform } from 'react-native';
import { cloudConfig } from './cloudRegister';
import { photoDataUrlToBlob } from './photoBlob';
import { detailsForm } from './vehicleDetails';
import { registerStorageKey } from './registerEnvironment';
import { extractKeyNumber, extractVehicleMakeModel, type EntryPhotoFailure, type EntryPhotoKind, type EntryPhotos, type VehicleRecognition } from './entryOcr';

export const MAX_ENTRY_PHOTO_BYTES = 3 * 1024 * 1024;

export class EntryPhotoReadError extends Error {
  constructor(readonly reason: EntryPhotoFailure, message: string) {
    super(message);
    this.name = 'EntryPhotoReadError';
  }
}

export const CAMERA_DRAFT_KEY = registerStorageKey('@stationnement/camera-draft');

type BrowserOcrWorker = import('tesseract.js').Worker;
let browserKeyWorker: BrowserOcrWorker | null = null;
let browserKeyWorkerPromise: Promise<BrowserOcrWorker> | null = null;

async function readBrowserImageText(photoUri: string) {
  if (!browserKeyWorker && !browserKeyWorkerPromise) {
    browserKeyWorkerPromise = import('tesseract.js').then(({ createWorker }) => createWorker('eng'));
  }
  try {
    browserKeyWorker ??= await browserKeyWorkerPromise!;
  } catch (error) {
    browserKeyWorkerPromise = null;
    throw error;
  }
  await browserKeyWorker.setParameters({
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-:# ',
  });
  const result = await browserKeyWorker.recognize(photoUri);
  return result.data.text;
}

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
    const itemLabel = kind === 'plate' ? 'la plaque'
      : kind === 'key' ? 'le numéro de clé'
        : kind === 'vehicle' ? 'le véhicule entier' : 'le logo ou badge';
    title.textContent = `Photographier ${itemLabel}`;
    Object.assign(title.style, { margin: '0 0 12px', fontSize: '20px' });
    const instruction = document.createElement('p');
    instruction.textContent = kind === 'plate'
      ? 'Rapproche-toi : la plaque doit remplir le cadre, être nette et sans reflet.'
      : kind === 'vehicle'
        ? 'Photographie le véhicule entier, de trois-quarts, avec une image nette et bien éclairée.'
        : kind === 'vehicle-badge'
          ? 'Cadre de près le logo ou le badge où la marque et le modèle sont inscrits. Garde le texte net et lisible.'
          : `Place ${itemLabel} dans le cadre, puis prends la photo.`;
    Object.assign(instruction.style, { margin: '0 0 14px', color: '#555', fontWeight: '400' });
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    Object.assign(video.style, {
      display: 'block', width: '100%', maxHeight: '65vh', minHeight: '220px',
      objectFit: 'contain', borderRadius: '10px', background: '#111',
    });
    const videoFrame = document.createElement('div');
    Object.assign(videoFrame.style, { position: 'relative', width: '100%' });
    videoFrame.append(video);
    if (kind === 'plate') {
      const guide = document.createElement('div');
      Object.assign(guide.style, {
        position: 'absolute', left: '8%', right: '8%', top: '38%', height: '24%',
        border: '3px solid #ff8018', borderRadius: '10px', boxSizing: 'border-box',
        boxShadow: '0 0 0 999px rgba(0,0,0,.22)', pointerEvents: 'none',
      });
      videoFrame.append(guide);
    }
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
    panel.append(title, instruction, videoFrame, actions);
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
        let maxDimension = 1600;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const scale = Math.min(1, maxDimension / Math.max(video.videoWidth, video.videoHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Le navigateur ne peut pas traiter cette photo.');
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const photo = canvas.toDataURL('image/jpeg', Math.max(0.5, 0.82 - attempt * 0.08));
          const encodedBytes = Math.ceil((photo.length - photo.indexOf(',') - 1) * 3 / 4);
          if (encodedBytes <= MAX_ENTRY_PHOTO_BYTES) {
            finish(photo);
            return;
          }
          maxDimension = Math.round(maxDimension * 0.8);
        }
        finish(null, new Error('La photo reste trop volumineuse après compression. Rapproche-toi de la plaque et reprends-la.'));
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

  // Keep the prepared image in cache only. It is used for OCR and the preview;
  // the cloud register stores no image bytes.
  const source = new File(asset.uri);
  let maxDimension = 1600;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const scale = Math.min(1, maxDimension / Math.max(asset.width, asset.height));
    const context = ImageManipulator.manipulate(asset.uri, {
      maxWidth: maxDimension,
      maxHeight: maxDimension,
    });
    context.resize({ width: Math.max(1, Math.round(asset.width * scale)) });
    const rendered = await context.renderAsync();
    const result = await rendered.saveAsync({
      format: SaveFormat.JPEG,
      compress: Math.max(0.5, 0.82 - attempt * 0.08),
    });
    const prepared = new File(result.uri);
    if (prepared.size <= MAX_ENTRY_PHOTO_BYTES) {
      if (source.uri !== prepared.uri) discardTemporaryPhoto(source.uri);
      return prepared.uri;
    }
    discardTemporaryPhoto(prepared.uri);
    maxDimension = Math.round(maxDimension * 0.8);
  }
  throw new EntryPhotoReadError('too-large', 'La photo reste trop volumineuse après compression. Rapproche-toi de la plaque et reprends-la.');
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

export async function readEntryPhoto(photoUri: string, kind: EntryPhotoKind): Promise<string | null | VehicleRecognition> {
  if (kind === 'key' || kind === 'vehicle-badge') {
    const text = Platform.OS === 'web'
      ? await readBrowserImageText(photoUri)
      : (await recognizeText(photoUri)).text;
    if (kind === 'key') return extractKeyNumber(text);
    const recognized = extractVehicleMakeModel(text);
    if (!recognized) {
      throw new EntryPhotoReadError('no-badge-text', 'Aucune marque ou modèle lisible dans le logo ou le badge. Rapproche-toi du texte ou photographie le véhicule entier.');
    }
    return recognized;
  }

  const label = kind === 'plate' ? 'la plaque' : 'la marque et le modèle';
  if (!cloudConfig) {
    throw new EntryPhotoReadError('unavailable', `La lecture automatique de ${label} est désactivée en mode hors ligne. Saisis les informations manuellement ou reconnecte-toi au registre partagé.`);
  }
  if (cloudConfig === 'invalid') {
    throw new EntryPhotoReadError('unavailable', 'La configuration du registre partagé est invalide. La saisie manuelle reste disponible.');
  }

  let blob: Blob;
  try {
    blob = Platform.OS === 'web'
      ? photoUri.startsWith('data:')
        ? photoDataUrlToBlob(photoUri)
        : await fetch(photoUri).then(async (response) => {
          if (!response.ok) throw new Error('Photo inaccessible');
          return response.blob();
        })
      : new Blob([await new File(photoUri).arrayBuffer()], { type: 'image/jpeg' });
  } catch {
    throw new EntryPhotoReadError('invalid', `La photo temporaire est inaccessible. Reprends-la ou saisis ${label} manuellement.`);
  }
  if (!blob.type.startsWith('image/')) throw new EntryPhotoReadError('invalid', 'Le fichier temporaire n’est pas une image valide. Reprends la photo.');
  if (blob.size === 0) throw new EntryPhotoReadError('invalid', 'La photo est vide ou invalide. Reprends-la.');
  if (blob.size > MAX_ENTRY_PHOTO_BYTES) throw new EntryPhotoReadError('too-large', 'La photo dépasse la limite de 3 Mo. Rapproche-toi du sujet et reprends-la.');

  const body = new FormData();
  body.append('image', blob, kind === 'vehicle' ? 'vehicle.jpg' : 'plate.jpg');
  body.append('parking_id', cloudConfig.parkingId);
  body.append('task', kind);
  const { data, error } = await cloudConfig.client.functions.invoke('recognize-plate', { body });
  if (error) {
    const status = error.context instanceof Response ? error.context.status : undefined;
    if (status === 401 || status === 403) {
      throw new EntryPhotoReadError('access', 'La session a expiré ou ce compte n’a pas accès au parking. Reconnecte-toi ou contacte un responsable.');
    }
    if (status === 413) throw new EntryPhotoReadError('too-large', 'Le serveur a refusé cette photo car elle dépasse la taille autorisée. Reprends-la.');
    if (status === 404 || (status && status >= 500)) {
      throw new EntryPhotoReadError('service', `Le service de lecture de ${label} est indisponible ou non déployé. Tu peux réessayer avec cette photo.`);
    }
    throw new EntryPhotoReadError('connection', 'Impossible de joindre le service de lecture. Vérifie le réseau puis réessaie avec cette photo.');
  }
  const plate = data && typeof data.plate === 'string' ? data.plate : null;
  if (kind === 'vehicle') {
    if (data?.reason === 'model-unavailable') {
      throw new EntryPhotoReadError('model-unavailable', 'La lecture de marque et modèle n’est pas activée pour le service. Saisis les informations manuellement.');
    }
    if (data?.reason === 'no-vehicle') throw new EntryPhotoReadError('no-vehicle', 'Aucun véhicule n’a été reconnu. Photographie le véhicule entier, de trois-quarts, avec plus de lumière.');
    if (data?.reason === 'low-confidence') throw new EntryPhotoReadError('low-confidence', 'La marque ou le modèle reste incertain. Reprends une photo nette du véhicule entier.');
    if (data?.reason === 'ambiguous') throw new EntryPhotoReadError('ambiguous', 'Plusieurs véhicules ont été reconnus. Cadre un seul véhicule.');
    if (data?.reason === 'invalid-response') throw new EntryPhotoReadError('service', 'Le service a renvoyé un résultat invalide. Réessaie ou saisis les informations manuellement.');
    const makeModel = typeof data?.makeModel === 'string' ? data.makeModel.trim() : '';
    const model = typeof data?.model === 'string' ? data.model.trim() : null;
    if (!makeModel || makeModel.length > 80 || (model && model.length > 80)) {
      throw new EntryPhotoReadError('no-vehicle', 'La marque et le modèle n’ont pas été reconnus. Saisis-les manuellement.');
    }
    return { makeModel, model };
  }

  if (data?.error) throw new EntryPhotoReadError('service', 'Le service de lecture a refusé la demande. Tu peux réessayer ou saisir la plaque manuellement.');
  if (data?.reason === 'no-plate') throw new EntryPhotoReadError('no-plate', 'Aucune plaque n’a été détectée. Rapproche-toi et cadre une seule plaque bien de face.');
  if (data?.reason === 'low-confidence') throw new EntryPhotoReadError('low-confidence', 'La plaque est visible, mais les caractères restent incertains. Rapproche-toi, stabilise le téléphone et évite les reflets.');
  if (data?.reason === 'ambiguous') throw new EntryPhotoReadError('ambiguous', 'Plusieurs plaques sont détectées. Cadre uniquement le véhicule à enregistrer.');
  if (data?.reason === 'invalid-response') throw new EntryPhotoReadError('service', 'Le service OCR a renvoyé une réponse invalide. Réessaie avec cette photo.');
  if (plate === null && data?.reason === undefined) {
    throw new EntryPhotoReadError('no-plate', 'Aucune plaque n’a été détectée. Rapproche-toi et cadre une seule plaque bien de face.');
  }
  if (plate !== null && !/^[A-Z0-9]{1,32}$/.test(plate)) {
    throw new EntryPhotoReadError('invalid', 'Le service a renvoyé un résultat invalide. Tu peux réessayer ou saisir la plaque manuellement.');
  }
  return plate;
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
    kind: saved?.kind === 'key' ? 'key' as const
      : saved?.kind === 'vehicle' ? 'vehicle' as const
        : saved?.kind === 'vehicle-badge' ? 'vehicle-badge' as const : 'plate' as const,
    attempts: Number.isInteger(saved?.attempts) ? Math.min(99, Math.max(1, saved.attempts)) : 1,
    photos: (saved?.photos ?? {}) as EntryPhotos,
    photoUri: await preparePhoto(asset),
  };
}

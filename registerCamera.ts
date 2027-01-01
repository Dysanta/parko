import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { readPhotoText, readLogoPixels } from './localPhotoReader';
import { OcrTimeout, photoFrame, type LocalPhotoKind, type TextPass } from './photoProcessing';
import { readVehicleLogo } from './vehicleLogo';
import { Platform } from 'react-native';
import { cloudConfig } from './cloudRegister';
import { photoDataUrlToBlob } from './photoBlob';
import { detailsForm } from './vehicleDetails';
import { registerStorageKey } from './registerEnvironment';
import { extractPlate, readKeyTag, readVehicleBadge, vehicleValue, type PhotoResult, type EntryPhotoFailure, type EntryPhotoKind, type EntryPhotos, type VehicleRecognition } from './entryOcr';

export const MAX_ENTRY_PHOTO_BYTES = 3 * 1024 * 1024;

export class EntryPhotoReadError extends Error {
  constructor(readonly reason: EntryPhotoFailure, message: string) {
    super(message);
    this.name = 'EntryPhotoReadError';
  }
}

export const CAMERA_DRAFT_KEY = registerStorageKey('@stationnement/camera-draft');

export function captureWebCameraPhoto(kind: EntryPhotoKind) {
  if (Platform.OS !== 'web' || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error('La caméra n’est pas disponible dans ce navigateur. Utilise un navigateur récent en HTTPS ou saisis les informations manuellement.'));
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
      width: 'min(100%, 820px)', maxHeight: '100%', overflowY: 'auto', padding: '20px', boxSizing: 'border-box',
      borderRadius: '16px', background: '#fff', color: '#171717',
      font: '600 16px system-ui, sans-serif',
    });
    const title = document.createElement('h2');
    const itemLabel = kind === 'plate' ? 'la plaque'
      : kind === 'key' ? 'le numéro de clé'
        : kind === 'vehicle' ? 'le véhicule entier' : kind === 'vehicle-logo' ? 'le logo' : 'le texte du badge';
    title.textContent = `Photographier ${itemLabel}`;
    Object.assign(title.style, { margin: '0 0 12px', fontSize: '20px' });
    const instruction = document.createElement('p');
    instruction.textContent = kind === 'plate'
      ? 'Rapproche-toi pour que la plaque remplisse le cadre, bien nette et sans reflet.'
      : kind === 'vehicle'
        ? 'Photographie le véhicule entier, de trois-quarts, avec une image nette et bien éclairée.'
        : kind === 'vehicle-badge'
          ? 'Centre le nom de la marque ou du modèle dans le cadre orange.'
          : kind === 'vehicle-logo'
            ? 'Centre le logo de face et remplis le carré, sans couper les bords.'
            : 'Place uniquement le numéro de clé dans le cadre orange, bien à plat.';
    Object.assign(instruction.style, { margin: '0 0 14px', color: '#555', fontWeight: '400' });
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    Object.assign(video.style, {
      display: 'block', width: '100%', maxHeight: '50vh',
      objectFit: 'contain', borderRadius: '10px', background: '#111',
    });
    const videoFrame = document.createElement('div');
    Object.assign(videoFrame.style, { position: 'relative', width: '100%', overflow: 'hidden' });
    videoFrame.append(video);
    let cleanupGuide: (() => void) | undefined;
    if (kind !== 'vehicle') {
      const guide = document.createElement('div');
      Object.assign(guide.style, {
        position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)',
        border: '3px solid #ff8018', borderRadius: '10px', boxSizing: 'border-box',
        boxShadow: '0 0 0 999px rgba(0,0,0,.22)', pointerEvents: 'none',
      });
      const positionGuide = () => {
        if (!video.videoWidth || !video.videoHeight) return;
        const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
        const frame = photoFrame(video.videoWidth, video.videoHeight, kind);
        guide.style.width = Math.round(frame.width * scale) + 'px';
        guide.style.height = Math.round(frame.height * scale) + 'px';
      };
      video.addEventListener('resize', positionGuide);
      video.addEventListener('loadedmetadata', positionGuide);
      window.addEventListener('resize', positionGuide);
      cleanupGuide = () => window.removeEventListener('resize', positionGuide);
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
      cleanupGuide?.();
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
        finish(null, new Error('La photo reste trop volumineuse après compression. Rapproche-toi du sujet et reprends-la.'));
      } catch {
        finish(null, new Error('La photo n’a pas pu être capturée. Réessaie ou saisis l’information manuellement.'));
      }
    });
    video.addEventListener('loadeddata', () => { capture.disabled = false; }, { once: true });

    // Call getUserMedia directly in the click-triggered call stack so browsers
    // can show their camera permission prompt.
    void navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1600 }, height: { ideal: 1200 } }, audio: false })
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

  // Only cache-local camera files are removed. Never persist a source photo in the register.
  let maxDimension = 1600;
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const context = ImageManipulator.manipulate(asset.uri, { maxWidth: maxDimension, maxHeight: maxDimension });
      try {
        const scale = Math.min(1, maxDimension / Math.max(asset.width, asset.height));
        if (asset.width > 0 && asset.height > 0) context.resize({ width: Math.max(1, Math.round(asset.width * scale)) });
        const rendered = await context.renderAsync();
        try {
          const result = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.86 - attempt * 0.08 });
          const prepared = new File(result.uri);
          if (prepared.size > 0 && prepared.size <= MAX_ENTRY_PHOTO_BYTES) return prepared.uri;
          discardTemporaryPhoto(prepared.uri);
        } finally {
          rendered.release();
        }
      } finally {
        context.release();
      }
      maxDimension = Math.round(maxDimension * 0.8);
    }
    throw new EntryPhotoReadError('too-large', 'La photo reste trop volumineuse après compression.');
  } finally {
    discardTemporaryPhoto(asset.uri);
  }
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

async function readLocalPhoto(uri: string, kind: LocalPhotoKind, selectedMake: string): Promise<PhotoResult> {
  if (kind === 'vehicle-logo') {
    try {
      const match = readVehicleLogo(await readLogoPixels(uri));
      if (match.detected || match.suggestions) return match;
    } catch {
      // The unmodified photo may still have readable brand lettering.
    }
  }
  // A wider second pass preserves lettering outside the guide and multi-line key tags.
  let uncertain: PhotoResult | undefined;
  const passes: TextPass[] = ['frame', 'full'];
  if (kind === 'key') passes.push('digits');
  for (const pass of passes) {
    try {
      const { text, confidence } = await readPhotoText(uri, kind, pass);
      if (kind === 'key' && extractPlate(text)) return { detected: null, failure: 'no-key' };
      if (confidence !== undefined && confidence < 35) continue;
      const result = kind === 'key' ? readKeyTag(text) : readVehicleBadge(text, selectedMake, kind === 'vehicle-logo');
      if (pass === 'digits' && !/^\d{1,6}$/.test(text.trim())) continue;
      if (result.detected && (pass === 'digits' || (confidence !== undefined && confidence < 55))) {
        const options = new Set([...(uncertain?.suggestions ?? []), result.detected]);
        uncertain = { detected: null, failure: 'low-confidence', suggestions: [...options] };
        continue;
      }
      if (uncertain && result.detected && kind === 'key' && !uncertain.suggestions?.includes(result.detected)) {
        return { detected: null, failure: 'ambiguous', suggestions: [...(uncertain.suggestions ?? []), result.detected] };
      }
      if (result.detected || result.suggestions) return result;
    } catch (error) {
      if (error instanceof OcrTimeout) return { detected: null, failure: 'timeout' };
      if (pass !== 'frame' || Platform.OS === 'web') return uncertain ?? { detected: null, failure: 'ocr-unavailable' };
    }
  }
  return uncertain ?? { detected: null, failure: kind === 'key' ? 'no-key' : kind === 'vehicle-logo' ? 'no-logo' : 'no-badge-text' };
}

export async function readEntryPhoto(photoUri: string, kind: EntryPhotoKind, selectedMake = ''): Promise<PhotoResult> {
  if (kind === 'key' || kind === 'vehicle-badge' || kind === 'vehicle-logo') {
    return readLocalPhoto(photoUri, kind, selectedMake);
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
      // Expo fetch serializes File.bytes() directly. RN Blob cannot wrap an ArrayBuffer.
      : new File(photoUri);
  } catch {
    throw new EntryPhotoReadError('invalid', `La photo temporaire est inaccessible. Reprends-la ou saisis ${label} manuellement.`);
  }
  if (!blob.type.startsWith('image/')) throw new EntryPhotoReadError('invalid', 'Le fichier temporaire n’est pas une image valide. Reprends la photo.');
  if (!blob.size) throw new EntryPhotoReadError('invalid', 'La photo est vide ou invalide. Reprends-la.');
  if (blob.size > MAX_ENTRY_PHOTO_BYTES) throw new EntryPhotoReadError('too-large', 'La photo dépasse la limite de 3 Mo. Rapproche-toi du sujet et reprends-la.');

  const body = new FormData();
  body.append('image', blob, kind === 'vehicle' ? 'vehicle.jpg' : 'plate.jpg');
  body.append('parking_id', cloudConfig.parkingId);
  body.append('task', kind);
  const { data, error } = await cloudConfig.client.functions.invoke('recognize-plate', { body, timeout: 16000 });
  if (error) {
    const status = typeof error.context?.status === 'number' ? error.context.status : undefined;
    if (status === 429) return { detected: null, failure: 'rate-limit' };
    if (status === 504 || error.context?.name === 'AbortError') return { detected: null, failure: 'timeout' };
    if (status === 401 || status === 403) {
      throw new EntryPhotoReadError('access', 'La session a expiré ou ce compte n’a pas accès au parking. Reconnecte-toi ou contacte un responsable.');
    }
    if (status === 413) throw new EntryPhotoReadError('too-large', 'Le serveur a refusé cette photo car elle dépasse la taille autorisée. Reprends-la.');
    if (status === 404 || (status && status >= 500)) {
      throw new EntryPhotoReadError('service', `Le service de lecture de ${label} est indisponible ou non déployé. Tu peux réessayer avec cette photo.`);
    }
    throw new EntryPhotoReadError('connection', 'Impossible de joindre le service de lecture. Vérifie le réseau puis réessaie avec cette photo.');
  }
  if (data?.reason === 'provider-access') return { detected: null, failure: 'provider-access' };
  if (kind === 'vehicle') {
    if (data?.reason === 'low-confidence') {
      const suggestions = Array.isArray(data.suggestions) ? data.suggestions.slice(0, 3)
        .map((item: VehicleRecognition) => vehicleValue(item?.makeModel, item?.model)).filter(Boolean) : [];
      return { detected: null, failure: 'low-confidence', suggestions };
    }
    if (['model-unavailable', 'no-vehicle', 'ambiguous'].includes(data?.reason)) {
      return { detected: null, failure: data.reason };
    }
    const detected = vehicleValue(data?.makeModel, data?.model);
    if (!detected || data.reason !== 'recognized') return { detected: null, failure: 'service' };
    return { detected };
  }

  const plate = data && typeof data.plate === 'string' ? data.plate : null;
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
  return plate ? { detected: plate } : { detected: null, failure: 'no-plate' };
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
    details: typeof saved === 'string' ? detailsForm() : { ...detailsForm(saved.details), ...(typeof saved.details?.model === 'string' && { model: saved.details.model }) },
    kind: saved?.kind === 'key' ? 'key' as const
      : saved?.kind === 'vehicle' ? 'vehicle' as const
        : saved?.kind === 'vehicle-logo' ? 'vehicle-logo' as const
          : saved?.kind === 'vehicle-badge' ? 'vehicle-badge' as const : 'plate' as const,
    attempts: Number.isInteger(saved?.attempts) ? Math.min(99, Math.max(1, saved.attempts)) : 1,
    photos: (saved?.photos ?? {}) as EntryPhotos,
    photoUri: await preparePhoto(asset),
  };
}

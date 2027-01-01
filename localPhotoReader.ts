import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { recognizeText } from 'expo-ocr-kit';
import { decode, encode } from 'fast-png';
import { enhanceContrast, keyMask, photoFrame, withOcrTimeout, type LocalPhotoKind, type TextPass } from './photoProcessing';
import { LOGO_SIZE } from './vehicleLogo';

// Work on the already oriented, size-limited camera JPEG. The PNG exists only
// while extracting pixels or running the native recognizer on the contrast pass.
async function withCrop<T>(uri: string, kind: LocalPhotoKind, targetWidth: number,
  use: (pixels: Uint8Array, file: File, width: number, height: number) => Promise<T>) {
  const source = ImageManipulator.manipulate(uri);
  try {
    const image = await source.renderAsync();
    const frame = photoFrame(image.width, image.height, kind);
    const crop = ImageManipulator.manipulate(image);
    try {
      crop.crop(frame).resize({ width: targetWidth });
      const rendered = await crop.renderAsync();
      try {
        const result = await rendered.saveAsync({ format: SaveFormat.PNG });
        const file = new File(result.uri);
        try {
          const { data, channels, width, height } = decode(await file.bytes());
          return await use(enhanceContrast(data, channels), file, width, height);
        } finally {
          if (file.exists) file.delete();
        }
      } finally {
        rendered.release();
      }
    } finally {
      crop.release();
      image.release();
    }
  } finally {
    source.release();
  }
}

export function readLogoPixels(uri: string) {
  return withCrop(uri, 'vehicle-logo', LOGO_SIZE, async (pixels) => pixels);
}

export async function readPhotoText(uri: string, kind: LocalPhotoKind, pass: TextPass): Promise<{ text: string; confidence?: number }> {
  if (pass === 'full') return withOcrTimeout(recognizeText(uri));
  return withCrop(uri, kind, pass === 'digits' ? 336 : 800, async (data, file, width, height) => {
    const image = pass === 'digits' ? keyMask(data, width, height) : { width, height, data };
    await file.write(encode({ ...image, channels: 1 }, { zlib: { level: 1 } }));
    return withOcrTimeout(recognizeText(file.uri));
  });
}

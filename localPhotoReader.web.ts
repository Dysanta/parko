import { enhanceContrast, keyMask, photoFrame, withOcrTimeout, type LocalPhotoKind, type TextPass } from './photoProcessing';
import { LOGO_SIZE } from './vehicleLogo';

let workerPromise: Promise<import('tesseract.js').Worker> | undefined;

async function crop(uri: string, kind: LocalPhotoKind, digits = false) {
  const image = new window.Image();
  image.src = uri;
  await image.decode();
  const frame = photoFrame(image.naturalWidth, image.naturalHeight, kind);
  const canvas = document.createElement('canvas');
  canvas.width = digits ? 336 : kind === 'vehicle-logo' ? LOGO_SIZE : Math.min(900, frame.width);
  canvas.height = Math.max(1, Math.round(canvas.width * frame.height / frame.width));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Image illisible.');
  context.drawImage(image, frame.originX, frame.originY, frame.width, frame.height, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const gray = enhanceContrast(pixels.data, 4);
  if (!digits) return { context, pixels, gray };
  const mask = keyMask(gray, canvas.width, canvas.height);
  canvas.height = mask.height;
  return { context, pixels: context.createImageData(canvas.width, mask.height), gray: mask.data };
}

export async function readLogoPixels(uri: string) {
  return (await crop(uri, 'vehicle-logo')).gray;
}

export async function readPhotoText(uri: string, kind: LocalPhotoKind, pass: TextPass) {
  const { createWorker, PSM } = await import('tesseract.js');
  workerPromise ??= createWorker('eng', undefined, { errorHandler: () => {} });
  const pending = workerPromise;
  try {
    const read = async () => {
      const worker = await pending;
      if (pending !== workerPromise) throw new Error('OCR annulé');
      let input: string | HTMLCanvasElement = uri;
      if (pass !== 'full') {
        const { context, pixels, gray } = await crop(uri, kind, pass === 'digits');
        for (let i = 0; i < gray.length; i++) {
          pixels.data[4 * i] = pixels.data[4 * i + 1] = pixels.data[4 * i + 2] = gray[i];
          pixels.data[4 * i + 3] = 255;
        }
        context.putImageData(pixels, 0, 0);
        input = context.canvas;
        if (pass === 'digits') {
          // Reduce fine texture on engraved or printed tags. This pass only
          // offers a suggestion, as a digit-only alphabet can lose letters.
          const reduced = document.createElement('canvas');
          reduced.width = 168;
          reduced.height = 84;
          const ctx = reduced.getContext('2d');
          if (ctx) {
            ctx.drawImage(input, 0, 0, reduced.width, reduced.height);
            input = reduced;
          }
        }
      }
      const key = kind === 'key';
      await worker.setParameters({
        tessedit_char_whitelist: pass === 'digits' ? '0123456789'
          : key ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-:#° ' : '',
        // SINGLE_LINE silently ignores a second key number printed above the first.
        tessedit_pageseg_mode: pass === 'digits' ? PSM.SINGLE_LINE : PSM.SINGLE_BLOCK,
      });
      const { data } = await worker.recognize(input);
      return { text: data.text, confidence: data.confidence };
    };
    return await withOcrTimeout(read());
  } catch (error) {
    workerPromise = undefined;
    void pending.then((worker) => worker.terminate()).catch(() => {});
    throw error;
  }
}

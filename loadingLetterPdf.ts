import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from 'pdf-lib/cjs/index';
import { validBillingDate } from './billing';
import type { LoadingNote, LoadingVehicle } from './loadingNote';

type PositionedText = { x: number; y: number; text: string };

function decodeLiteral(value: string) {
  return value.replace(/\\([0-7]{1,3}|\r?\n|.)/gs, (_, token: string) => {
    if (/^[0-7]/.test(token)) return String.fromCharCode(parseInt(token, 8));
    if (token.includes('\n')) return '';
    return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' } as Record<string, string>)[token] ?? token;
  });
}

function readPositionedText(stream: string): PositionedText[] {
  const result: PositionedText[] = [];
  for (const [, block] of stream.matchAll(/\bBT\s+([\s\S]*?)\bET\b/g)) {
    const matrix = /-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm\b/.exec(block);
    const delta = /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Td\b/.exec(block);
    const x = matrix ? Number(matrix[1]) : delta ? Number(delta[1]) : undefined;
    const y = matrix ? Number(matrix[2]) : delta ? Number(delta[2]) : undefined;
    const text = [...block.matchAll(/\(((?:\\[\s\S]|[^\\()])*)\)\s*(?:Tj|')/g)]
      .map(([, literal]) => decodeLiteral(literal)).join('').replace(/\s+/g, ' ').trim();
    if (x !== undefined && y !== undefined && text) result.push({ x, y, text });
  }
  return result;
}

function pageTextLines(page: ReturnType<PDFDocument['getPages']>[number]) {
  const contents = page.node.Contents();
  const streams = contents instanceof PDFArray
    ? Array.from({ length: contents.size() }, (_, index) => contents.lookup(index))
    : [contents];
  const lines: PositionedText[] = [];
  for (const stream of streams) {
    if (!(stream instanceof PDFRawStream)) continue;
    const decoded = decodePDFRawStream(stream).getBytes(1_000_001);
    if (decoded.length > 1_000_000) throw new Error('Le contenu de la lettre de voiture est trop volumineux.');
    let source = '';
    for (let index = 0; index < decoded.length; index += 8192) {
      source += String.fromCharCode(...decoded.subarray(index, index + 8192));
    }
    lines.push(...readPositionedText(source));
  }
  return lines;
}

function fieldValue(lines: PositionedText[], label: RegExp, valueX: (x: number) => boolean, minY: number, labelMaxX = 80) {
  const heading = lines.find(({ x, y, text }) => x < labelMaxX && y >= minY && label.test(text));
  return heading && lines.find(({ x, y, text }) => valueX(x) && Math.abs(y - heading.y) <= 2 && !label.test(text))?.text;
}

function letterVehicles(lines: PositionedText[]): LoadingVehicle[] {
  const vehicleRows = lines.filter(({ x, y, text }) => x >= 130 && x <= 280 && y >= 300 && y <= 510 &&
    /^[A-Z0-9][A-Z0-9 .-]{2,12}\s*\/\s*[A-HJ-NPR-Z0-9]{17}$/i.test(text));
  const vehicles = vehicleRows.map((row) => {
    const [rawPlate] = row.text.split('/');
    const makeLines = lines.filter(({ x, y }) => x >= 20 && x <= 115 && Math.abs(y - row.y) <= 9)
      .sort((left, right) => right.y - left.y);
    const [make, model] = makeLines;
    if (!make || !model || Math.abs(make.y - model.y) < 4) {
      throw new Error('Une ligne véhicule de la lettre de voiture est incomplète ou illisible.');
    }
    return {
      plate: rawPlate.trim().normalize('NFKC').toUpperCase().replace(/[\s.-]+/g, ''),
      makeModel: `${make.text} ${model.text}`.trim(),
    };
  });
  if (vehicles.length < 1 || vehicles.length > 200 || new Set(vehicles.map(({ plate }) => plate)).size !== vehicles.length) {
    throw new Error('Aucune liste de véhicules lisible n’a été trouvée dans cette lettre de voiture.');
  }
  return vehicles;
}

export async function readLoadingLetterPdf(bytes: Uint8Array): Promise<LoadingNote> {
  if (!bytes.length || bytes.length > 5_000_000) throw new Error('Choisis une lettre de voiture PDF de moins de 5 Mo.');
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  if (pages.length > 12) throw new Error('La lettre de voiture comporte trop de pages.');
  const lines = pageTextLines(pages[0]);
  if (!lines.some(({ text }) => /Lettre de voiture\s*\/\s*Document de suivi/i.test(text))) {
    throw new Error('Le PDF sélectionné ne correspond pas au format de lettre de voiture pris en charge.');
  }
  const reference = fieldValue(lines, /^N°\s*:/i, (x) => x >= 50 && x <= 140, 650);
  const pickupDateText = fieldValue(lines, /^Date\s*:/i, (x) => x >= 50 && x <= 140, 650);
  const date = pickupDateText && /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(pickupDateText);
  const pickupDate = date ? `${date[3]}-${date[2]}-${date[1]}` : '';
  if (!reference || !/^[A-Z0-9][A-Z0-9./_-]{0,63}$/.test(reference) || !validBillingDate(pickupDate)) {
    throw new Error('La référence ou la date d’enlèvement de la lettre est manquante ou illisible.');
  }

  const addressLines = lines.filter(({ x, y, text }) => x >= 60 && x < 260 && y >= 565 && y <= 590 &&
    !/^(Adresse|Raison sociale)\s*:/i.test(text)).sort((a, b) => b.y - a.y);
  const pickupLocation = addressLines.map(({ text }) => text).join(', ');
  const truckPlate = fieldValue(lines, /^Immat\. camion\s*:/i, (x) => x >= 350 && x <= 450, 650, 350);
  const trailerPlate = fieldValue(lines, /^Immat\. remorque\s*:/i, (x) => x >= 350 && x <= 450, 650, 350);
  const transport = [truckPlate && `Camion ${truckPlate}`, trailerPlate && `Remorque ${trailerPlate}`]
    .filter(Boolean).join(' · ');
  const vehicles = letterVehicles(lines);
  if (!pickupLocation || !transport) {
    throw new Error('Le lieu d’enlèvement ou les informations de transport sont illisibles.');
  }
  return { reference, lot: reference, pickupDate, pickupLocation, transport, vehicles };
}

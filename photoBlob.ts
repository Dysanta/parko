export function photoDataUrlToBlob(dataUrl: string) {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || comma < 0) throw new Error('Photo data URL invalide.');

  const metadata = dataUrl.slice(5, comma);
  const mimeType = metadata.split(';', 1)[0] || 'application/octet-stream';
  const encoded = dataUrl.slice(comma + 1);
  const bytes = /;base64(?:;|$)/i.test(metadata)
    ? Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0))
    : new TextEncoder().encode(decodeURIComponent(encoded));
  return new Blob([bytes.buffer as ArrayBuffer], { type: mimeType });
}

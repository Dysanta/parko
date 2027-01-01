import { canonicalMake, type EntryPhoto, type EntryPhotoKind, type PhotoResult, type PhotoValue } from './entryOcr';
import { normalizeReference, type DetailsForm } from './vehicleDetails';

export type EntryFields = { plate: string; details: DetailsForm };

export function photoLabel(value: PhotoValue) {
  return typeof value === 'string' ? value : [value.makeModel, value.model].filter(Boolean).join(' · ');
}

export function currentPhotoValue({ plate, details }: EntryFields, kind: EntryPhotoKind) {
  if (kind === 'key') return details.keyNumber.trim();
  if (kind === 'plate') return plate.trim();
  return photoLabel({ makeModel: details.makeModel.trim(), model: details.model.trim() });
}

export function acceptPhotoValue(fields: EntryFields, kind: EntryPhotoKind, value: PhotoValue): EntryFields {
  const { details } = fields;
  if (typeof value === 'string') {
    if (kind === 'plate') return { ...fields, plate: value };
    if (kind === 'key') return { ...fields, details: { ...details, keyNumber: value } };
    return fields;
  }
  const sameMake = canonicalMake(details.makeModel) === value.makeModel;
  return { ...fields, details: {
    ...details, makeModel: value.makeModel, model: value.model || (sameMake ? details.model : ''),
  } };
}

// The same decision applies to capture, retry and Android activity recovery.
export function resolvePhoto(fields: EntryFields, kind: EntryPhotoKind, result: PhotoResult, uri: string, attempts: number) {
  const { detected, failure, suggestions } = result;
  const current = currentPhotoValue(fields, kind);
  const next = detected ? acceptPhotoValue(fields, kind, detected) : fields;
  const conflict = !!detected && (typeof detected === 'string'
    ? !!current && normalizeReference(current) !== detected
    : (!!fields.details.makeModel && canonicalMake(fields.details.makeModel) !== detected.makeModel)
      || (!!fields.details.model && normalizeReference(fields.details.model) !== normalizeReference(next.details.model)));
  const retryable = ['connection', 'access', 'service', 'timeout', 'rate-limit', 'ocr-unavailable'].includes(failure ?? '');
  const photo: EntryPhoto = {
    uri: retryable ? uri : null, attempts, failure,
    status: retryable ? 'error' : detected && !conflict ? 'success' : 'unreadable',
    suggestions: conflict && detected ? [detected] : suggestions,
    needsConfirmation: conflict || (!detected && !!current && (kind === 'key' || kind === 'plate')),
  };
  return { fields: conflict ? fields : next, photo };
}

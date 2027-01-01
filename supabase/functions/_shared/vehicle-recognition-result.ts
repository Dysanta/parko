export type VehicleRecognitionReason = 'recognized' | 'no-vehicle' | 'model-unavailable' | 'low-confidence' | 'ambiguous' | 'invalid-response';

type Vehicle = { makeModel: string; model: string | null };
export type VehicleRecognitionDecision = {
  makeModel: string | null;
  model: string | null;
  confidence: number;
  candidateCount: number;
  reason: VehicleRecognitionReason;
  suggestions?: Vehicle[];
};

function clean(value: unknown) {
  if (typeof value !== 'string') return '';
  const name = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f·]/.test(name) || /^(unknown|other|n\/a|unidentified)$/i.test(name)) return '';
  return name;
}

function empty(reason: VehicleRecognitionReason, candidateCount = 0): VehicleRecognitionDecision {
  return { makeModel: null, model: null, confidence: 0, candidateCount, reason };
}

export function vehicleConfidenceThreshold(value?: string) {
  const threshold = Number(value);
  return threshold > 0 && threshold <= 1 ? threshold : 0.8;
}

export function classifyVehicleRecognitionResults(results: unknown, minimumConfidence: number): VehicleRecognitionDecision {
  if (!Array.isArray(results) || results.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    return empty('invalid-response');
  }

  // Each result describes one subject. Several make/model predictions on a
  // single subject must never be mistaken for separate vehicles.
  const vehicles = results.filter((row) => row.vehicle || row.model_make != null);
  if (!vehicles.length) return empty('no-vehicle');
  if (vehicles.length > 1) return empty('ambiguous', vehicles.length);
  const row = vehicles[0];
  const raw = row.vehicle?.props?.make_model ?? row.model_make;
  if (raw == null) return empty('model-unavailable');
  const predictions = Array.isArray(raw) ? raw : [raw];
  const unique = new Map<string, Vehicle & { confidence: number }>();
  for (const prediction of predictions) {
    const makeModel = clean(prediction?.make);
    const model = clean(prediction?.model) || null;
    const confidence = prediction?.score;
    if (!makeModel || [makeModel, model].filter(Boolean).join(' · ').length > 100
      || typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) continue;
    const key = [makeModel, model].join(' · ').toLowerCase();
    if ((unique.get(key)?.confidence ?? -1) < confidence) unique.set(key, { makeModel, model, confidence });
  }
  const candidates = [...unique.values()].sort((a, b) => b.confidence - a.confidence);
  if (!candidates.length) return empty('low-confidence');
  const [best, second] = candidates;
  if (best.confidence < minimumConfidence || (second && best.confidence - second.confidence < 0.1)) {
    return {
      ...empty('low-confidence', candidates.length), confidence: best.confidence,
      suggestions: candidates.filter((candidate) => candidate.confidence > 0).slice(0, 3)
        .map(({ makeModel, model }) => ({ makeModel, model })),
    };
  }
  return { ...best, candidateCount: candidates.length, reason: 'recognized' };
}

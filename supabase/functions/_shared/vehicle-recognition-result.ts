export type VehicleRecognitionReason = 'recognized' | 'no-vehicle' | 'model-unavailable' | 'low-confidence' | 'ambiguous' | 'invalid-response';

export type VehicleRecognitionDecision = {
  makeModel: string | null;
  model: string | null;
  confidence: number;
  candidateCount: number;
  reason: VehicleRecognitionReason;
};

function clean(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
}

export function classifyVehicleRecognitionResults(results: unknown, minimumConfidence: number): VehicleRecognitionDecision {
  if (!Array.isArray(results)) {
    return { makeModel: null, model: null, confidence: 0, candidateCount: 0, reason: 'invalid-response' };
  }

  let foundVehicleData = false;
  const candidates = results.flatMap((result) => {
    if (!result || typeof result !== 'object') return [];
    const modelMake = (result as { model_make?: unknown }).model_make;
    if (modelMake === undefined || modelMake === null) return [];
    foundVehicleData = true;
    const predictions = Array.isArray(modelMake) ? modelMake : [modelMake];
    return predictions.flatMap((prediction) => {
      if (!prediction || typeof prediction !== 'object') return [];
      const value = prediction as { make?: unknown; model?: unknown; score?: unknown };
      const make = clean(value.make);
      const model = clean(value.model);
      const confidence = typeof value.score === 'number' ? value.score : Number.NaN;
      return make && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
        ? [{ make, model: model || null, confidence }]
        : [];
    });
  });

  if (!candidates.length) {
    return {
      makeModel: null, model: null, confidence: 0, candidateCount: 0,
      reason: foundVehicleData ? 'low-confidence' : results.length ? 'model-unavailable' : 'no-vehicle',
    };
  }

  const unique = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    const key = `${candidate.make.toLocaleLowerCase()}\u0000${candidate.model?.toLocaleLowerCase() ?? ''}`;
    const previous = unique.get(key);
    if (!previous || candidate.confidence > previous.confidence) unique.set(key, candidate);
  }
  const confident = [...unique.values()].filter(({ confidence }) => confidence >= minimumConfidence);
  if (confident.length > 1) {
    return {
      makeModel: null, model: null,
      confidence: Math.max(...confident.map(({ confidence }) => confidence)),
      candidateCount: confident.length, reason: 'ambiguous',
    };
  }
  if (confident.length === 1) {
    const candidate = confident[0];
    return {
      makeModel: candidate.make, model: candidate.model, confidence: candidate.confidence,
      candidateCount: 1, reason: 'recognized',
    };
  }
  return {
    makeModel: null, model: null,
    confidence: Math.max(...[...unique.values()].map(({ confidence }) => confidence)),
    candidateCount: unique.size, reason: 'low-confidence',
  };
}

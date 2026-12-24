export type PlateRecognitionReason = 'recognized' | 'no-plate' | 'low-confidence' | 'ambiguous' | 'invalid-response';

export type PlateRecognitionDecision = {
  plate: string | null;
  confidence: number;
  candidateCount: number;
  reason: PlateRecognitionReason;
};

export function classifyPlateRecognitionResults(results: unknown, minimumConfidence: number): PlateRecognitionDecision {
  if (!Array.isArray(results)) {
    return { plate: null, confidence: 0, candidateCount: 0, reason: 'invalid-response' };
  }

  const candidates = results.flatMap((result) => {
    if (!result || typeof result !== 'object') return [];
    const candidate = result as { plate?: unknown; score?: unknown };
    const plate = typeof candidate.plate === 'string'
      ? candidate.plate.toUpperCase().replace(/[^A-Z0-9]/g, '')
      : '';
    const confidence = typeof candidate.score === 'number' ? candidate.score : 0;
    return /^[A-Z0-9]{1,32}$/.test(plate) && Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
      ? [{ plate, confidence }]
      : [];
  });

  const uniqueByPlate = new Map<string, (typeof candidates)[number]>();
  for (const candidate of candidates) {
    const previous = uniqueByPlate.get(candidate.plate);
    if (!previous || candidate.confidence > previous.confidence) uniqueByPlate.set(candidate.plate, candidate);
  }
  const unique = [...uniqueByPlate.values()];
  const accepted = unique.filter((candidate) => candidate.confidence >= minimumConfidence);
  if (accepted.length > 1) {
    return { plate: null, confidence: Math.max(...accepted.map(({ confidence }) => confidence)), candidateCount: accepted.length, reason: 'ambiguous' };
  }
  if (accepted.length === 1) {
    return { ...accepted[0], candidateCount: 1, reason: 'recognized' };
  }
  if (unique.length) {
    return { plate: null, confidence: Math.max(...unique.map(({ confidence }) => confidence)), candidateCount: unique.length, reason: 'low-confidence' };
  }
  return { plate: null, confidence: 0, candidateCount: 0, reason: 'no-plate' };
}

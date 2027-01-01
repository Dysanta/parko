import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { classifyPlateRecognitionResults } from '../_shared/plate-recognition-result.ts';
import { classifyVehicleRecognitionResults, vehicleConfidenceThreshold } from '../_shared/vehicle-recognition-result.ts';

const maxImageBytes = 3 * 1024 * 1024;
const minimumConfidence = 0.8;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function getPublishableKey() {
  const keys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}') as Record<string, string>;
  return keys.default ?? Deno.env.get('SUPABASE_ANON_KEY') ?? '';
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return jsonResponse({ error: 'Méthode non autorisée.' }, 405);

  const authorization = request.headers.get('Authorization');
  const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const publishableKey = getPublishableKey();
  const plateRecognizerToken = Deno.env.get('PLATE_RECOGNIZER_API_TOKEN');
  if (!token || !supabaseUrl || !publishableKey) {
    return jsonResponse({ error: 'Authentification requise.' }, 401);
  }
  if (!plateRecognizerToken) {
    return jsonResponse({ error: 'Le service de lecture de plaques n’est pas configuré.' }, 503);
  }

  const contentLength = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(contentLength) && contentLength > maxImageBytes + 16_384) {
    return jsonResponse({ error: 'La photo dépasse la limite de 3 Mo.' }, 413);
  }

  const userClient = createClient(supabaseUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: userResult, error: userError } = await userClient.auth.getUser(token);
  if (userError || !userResult.user) return jsonResponse({ error: 'Session invalide ou expirée.' }, 401);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonResponse({ error: 'La photo reçue est invalide.' }, 400);
  }
  const image = form.get('image');
  const parkingId = form.get('parking_id');
  const task = form.get('task') ?? 'plate';
  if (!(image instanceof File) || typeof parkingId !== 'string'
    || (task !== 'plate' && task !== 'vehicle')
    || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(parkingId)) {
    return jsonResponse({ error: 'La photo ou le parking est invalide.' }, 400);
  }
  if (image.size < 1 || image.size > maxImageBytes || !image.type.startsWith('image/')) {
    return jsonResponse({ error: 'La photo doit être une image de 3 Mo maximum.' }, 413);
  }

  const { data: membership, error: membershipError } = await userClient.rpc('read_parking_access', {
    target_parking: parkingId,
  });
  if (membershipError || !membership || !['agent', 'responsable'].includes(membership.role)) {
    return jsonResponse({ error: 'Ce compte n’a pas accès à ce parking.' }, 403);
  }

  // This RLS-protected read also enforces the parking's MFA policy through
  // parko_private.can_access before any image is sent to the third party.
  const { data: allowedParking, error: accessError } = await userClient
    .from('parkings').select('id').eq('id', parkingId).maybeSingle();
  if (accessError || !allowedParking) return jsonResponse({ error: 'Accès au parking refusé.' }, 403);

  const start = Date.now();
  function report(reason: string, status: number) {
    // No request identifiers, image data, OCR strings or provider response bodies.
    console.info(JSON.stringify({ event: 'recognition', task, reason, status, elapsedMs: Date.now() - start }));
  }
  const recognizerForm = new FormData();
  recognizerForm.append('upload', image, task + '.jpg');
  if (task === 'plate') {
    recognizerForm.append('regions', 'fr');
  } else {
    recognizerForm.append('mmc', 'true');
    recognizerForm.append('config', JSON.stringify({ detection_mode: 'vehicle' }));
  }

  const signal = AbortSignal.timeout(10000);
  let response: Response;
  let results: unknown;
  try {
    response = await fetch('https://api.platerecognizer.com/v1/plate-reader/', {
      method: 'POST',
      headers: { Authorization: `Token ${plateRecognizerToken}` },
      body: recognizerForm, signal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429) {
        report('rate-limit', 429);
        return jsonResponse({ error: 'Limite de lectures atteinte.' }, 429);
      }
      if (response.status === 401 || response.status === 403) {
        report('provider-access', response.status);
        return jsonResponse({ reason: 'provider-access', error: 'Accès au fournisseur refusé.' });
      }
      report('provider-error', response.status);
      return jsonResponse({ error: 'Le fournisseur a refusé la lecture.' }, 502);
    }
    results = (await response.json())?.results;
  } catch (error) {
    const status = signal.aborted ? 504 : 502;
    report(signal.aborted ? 'timeout' : error instanceof SyntaxError ? 'invalid-response' : 'connection', status);
    return jsonResponse({ error: 'Le service de reconnaissance est momentanément indisponible.' }, status);
  }
  const decision = task === 'vehicle'
    ? classifyVehicleRecognitionResults(results, vehicleConfidenceThreshold(Deno.env.get('VEHICLE_MIN_CONFIDENCE')))
    : classifyPlateRecognitionResults(results, minimumConfidence);
  report(decision.reason, response.status);
  return jsonResponse(decision);
});

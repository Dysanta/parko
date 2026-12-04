import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';

const maxImageBytes = 3 * 1024 * 1024;
const minimumConfidence = 0.8;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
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
  if (!(image instanceof File) || typeof parkingId !== 'string'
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

  const recognizerForm = new FormData();
  recognizerForm.append('upload', image, image.name || 'plate.jpg');
  recognizerForm.append('regions', 'fr');

  let response: Response;
  try {
    response = await fetch('https://api.platerecognizer.com/v1/plate-reader/', {
      method: 'POST',
      headers: { Authorization: `Token ${plateRecognizerToken}` },
      body: recognizerForm,
    });
  } catch {
    return jsonResponse({ error: 'Plate Recognizer est momentanément inaccessible.' }, 502);
  }
  if (!response.ok) return jsonResponse({ error: 'La lecture de plaque a échoué. Reprends la photo ou saisis la plaque.' }, 502);

  let results: unknown;
  try {
    results = (await response.json()).results;
  } catch {
    return jsonResponse({ error: 'La réponse de lecture de plaque est invalide.' }, 502);
  }
  if (!Array.isArray(results)) return jsonResponse({ plate: null, confidence: 0 });

  const candidates = results.flatMap((result) => {
    if (!result || typeof result !== 'object') return [];
    const candidate = result as { plate?: unknown; score?: unknown };
    const plate = typeof candidate.plate === 'string'
      ? candidate.plate.toUpperCase().replace(/[^A-Z0-9]/g, '')
      : '';
    const confidence = typeof candidate.score === 'number' ? candidate.score : 0;
    return /^[A-Z0-9]{1,32}$/.test(plate) && confidence >= minimumConfidence
      ? [{ plate, confidence }]
      : [];
  });
  const uniquePlates = [...new Map(candidates.map((candidate) => [candidate.plate, candidate])).values()];
  if (uniquePlates.length !== 1) return jsonResponse({ plate: null, confidence: 0 });

  return jsonResponse(uniquePlates[0]);
});

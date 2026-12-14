// Academias do GymRank. O app nunca escreve na tabela gyms; tudo passa por aqui.
//
// POST { lat, lng }                     -> academias já ativas perto do usuário
// POST { lat, lng, osm: 'node/123' }    -> confirma a academia na API oficial do
//                                          OpenStreetMap e a registra (sem confiar
//                                          em nome/coordenada vindos do app)
// POST { lat, lng, name }               -> cadastra academia que não existe no mapa,
//                                          na posição atual do usuário. Nasce
//                                          "em validação" (não pontua até 3 pessoas
//                                          diferentes fazerem check-in nela).
//
// A busca de candidatos no Overpass roda no celular: os servidores públicos do
// Overpass bloqueiam IPs de nuvem como o das Edge Functions.
// Cidade/UF são preenchidas no banco (gatilho com a lista de municípios do IBGE).
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

const OSM_API = 'https://api.openstreetmap.org/api/0.6';
const UA = 'GymRank/0.1 (+https://github.com/kaiquedm12/GymRank)';
const RADIUS = 5000;
const MAX_REGISTER_DISTANCE_M = 15000;

function fail(where: string, error: unknown) {
  console.error(where, error);
  return json({ error: 'server_error' }, 500);
}

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type Body = { lat?: unknown; lng?: unknown; osm?: unknown; name?: unknown };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim().replace(/\s+/g, ' ');
  return t.length ? t.slice(0, max) : null;
}

function distanceM(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function fetchOsmGym(ref: string) {
  const m = /^(node|way)\/(\d{1,15})$/.exec(ref);
  if (!m) return { error: 'invalid_osm_ref' } as const;
  const [, type, id] = m;
  const url = type === 'node' ? `${OSM_API}/node/${id}.json` : `${OSM_API}/way/${id}/full.json`;
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) return { error: 'osm_not_found' } as const;
  const els: { type: string; id: number; lat?: number; lon?: number; tags?: Record<string, string> }[] =
    (await r.json()).elements ?? [];
  const main = els.find((e) => e.type === type && String(e.id) === id);
  const tags = main?.tags ?? {};
  const isGym = tags.leisure === 'fitness_centre' || (tags.leisure === 'sports_centre' && /fitness/.test(tags.sport ?? ''));
  if (!main || !isGym || !tags.name) return { error: 'not_a_gym' } as const;
  let lat: number, lon: number;
  if (type === 'node') {
    lat = main.lat!;
    lon = main.lon!;
  } else {
    const nodes = els.filter((e) => e.type === 'node' && e.lat != null);
    if (!nodes.length) return { error: 'osm_not_found' } as const;
    lat = nodes.reduce((s, n) => s + n.lat!, 0) / nodes.length;
    lon = nodes.reduce((s, n) => s + n.lon!, 0) / nodes.length;
  }
  return { gym: { external_id: `${type}/${id}`, name: tags.name.slice(0, 120), lat, lon } } as const;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'invalid_body' }, 400);
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return json({ error: 'invalid_body' }, 400);
  }
  const { lat, lng } = body;
  if (typeof lat !== 'number' || typeof lng !== 'number' || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    return json({ error: 'invalid_location' }, 400);
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  // Exige usuário logado (a chave pública sozinha não basta).
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const { data: auth } = await admin.auth.getUser(token);
  if (!auth?.user) return json({ error: 'unauthorized' }, 401);
  const userId = auth.user.id;

  // 1) Registrar academia do OpenStreetMap
  if (body.osm !== undefined) {
    const ref = typeof body.osm === 'string' ? body.osm : '';
    const { data: known, error: knownErr } = await admin
      .from('gyms').select('id, name, city, state, status')
      .eq('source', 'osm').eq('external_id', ref).maybeSingle();
    if (knownErr) return fail('osm_lookup', knownErr);
    if (known) return json({ gym: known });
    const res = await fetchOsmGym(ref);
    if ('error' in res) return json({ error: res.error }, 400);
    const g = res.gym;
    if (distanceM(lat, lng, g.lat, g.lon) > MAX_REGISTER_DISTANCE_M) return json({ error: 'too_far' }, 400);
    const { data, error } = await admin
      .from('gyms')
      .upsert(
        { source: 'osm', external_id: g.external_id, name: g.name,
          location: `SRID=4326;POINT(${g.lon} ${g.lat})` },
        { onConflict: 'source,external_id' },
      )
      .select('id, name, city, state, status')
      .single();
    if (error) return fail('osm_upsert', error);
    return json({ gym: data });
  }

  // 2) Cadastrar academia que não está no mapa. Checagem de duplicada, limite
  //    por usuário e gravação acontecem juntas no banco, com trava por usuário.
  if (body.name !== undefined) {
    const name = cleanText(body.name, 80);
    if (!name || name.length < 3) return json({ error: 'invalid_name' }, 400);
    const { data, error } = await admin.rpc('create_user_gym', { p_user: userId, p_name: name, p_lat: lat, p_lng: lng });
    if (error) return fail('create_user_gym', error);
    if (data?.error) return json({ error: data.error }, data.error === 'limit_reached' ? 429 : 400);
    return json({ gym: data.gym, existed: data.existed });
  }

  // 3) Academias já ativas por perto
  const { data, error } = await admin.rpc('gyms_near', { p_lat: lat, p_lng: lng, p_radius_m: RADIUS });
  if (error) return fail('gyms_near', error);
  return json({ gyms: data });
});

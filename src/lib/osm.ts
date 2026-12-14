// Busca de academias no OpenStreetMap feita pelo próprio celular.
// Os serviços públicos do OSM (Nominatim/Overpass) bloqueiam IPs de nuvem, por
// isso a busca roda aqui; o servidor só confirma a academia escolhida na API
// oficial do OSM. Primeiro o Nominatim (rápido); se falhar, o Overpass.
// Para escalar, trocar por instância própria ou provedor pago (política de uso
// do Nominatim: no máximo 1 requisição por segundo).
export type OsmGym = {
  ref: string; // "node/123" ou "way/123"
  name: string;
  lat: number;
  lng: number;
  distance_m: number;
};

const MIRRORS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

type Element = {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

const UA = 'GymRank/0.1 (+https://github.com/kaiquedm12/GymRank)';

async function fetchWithTimeout(url: string, init: RequestInit, ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

type NominatimPlace = { osm_type: string; osm_id: number; lat: string; lon: string; name?: string };

async function searchNominatim(lat: number, lng: number, radiusM: number): Promise<OsmGym[] | null> {
  const dLat = radiusM / 111320;
  const dLng = radiusM / (111320 * Math.cos((lat * Math.PI) / 180));
  const viewbox = [lng - dLng, lat + dLat, lng + dLng, lat - dLat].map((n) => n.toFixed(5)).join(',');
  const url =
    'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=40&bounded=1' +
    `&q=${encodeURIComponent('[leisure=fitness_centre]')}&viewbox=${viewbox}`;
  try {
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': UA, 'Accept-Language': 'pt-BR' } }, 10000);
    if (!res.ok) return null;
    const places = (await res.json()) as NominatimPlace[];
    return places
      .filter((p) => p.name?.trim() && (p.osm_type === 'node' || p.osm_type === 'way'))
      .map((p) => {
        const pLat = Number(p.lat);
        const pLng = Number(p.lon);
        return { ref: `${p.osm_type}/${p.osm_id}`, name: p.name!.trim(), lat: pLat, lng: pLng, distance_m: distanceM(lat, lng, pLat, pLng) };
      })
      .filter((g) => g.distance_m <= radiusM);
  } catch {
    return null;
  }
}

async function searchOverpass(lat: number, lng: number, radiusM = 5000): Promise<OsmGym[]> {
  const around = `around:${Math.round(radiusM)},${lat.toFixed(6)},${lng.toFixed(6)}`;
  const query = `[out:json][timeout:20];
(
  nw["leisure"="fitness_centre"]["name"](${around});
  nw["leisure"="sports_centre"]["sport"~"fitness"]["name"](${around});
);
out center tags 80;`;

  for (const url of MIRRORS) {
    try {
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
          body: `data=${encodeURIComponent(query)}`,
        },
        15000,
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { elements?: Element[] };
      const gyms: OsmGym[] = [];
      for (const el of json.elements ?? []) {
        const pLat = el.lat ?? el.center?.lat;
        const pLng = el.lon ?? el.center?.lon;
        const name = el.tags?.name?.trim();
        if (el.type === 'relation' || pLat == null || pLng == null || !name) continue;
        gyms.push({ ref: `${el.type}/${el.id}`, name, lat: pLat, lng: pLng, distance_m: distanceM(lat, lng, pLat, pLng) });
      }
      return gyms.sort((a, b) => a.distance_m - b.distance_m);
    } catch {
      // tenta o próximo espelho
    }
  }
  return [];
}

export async function searchOsmGyms(lat: number, lng: number, radiusM = 5000): Promise<OsmGym[]> {
  const fromNominatim = await searchNominatim(lat, lng, radiusM);
  const list = fromNominatim?.length ? fromNominatim : await searchOverpass(lat, lng, radiusM);
  return list.sort((a, b) => a.distance_m - b.distance_m);
}

export function formatDistance(m: number) {
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`;
}

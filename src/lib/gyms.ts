import { FunctionsHttpError } from '@supabase/supabase-js';
import { supabase } from './supabase';
import type { Gym } from './types';

const MESSAGES: Record<string, string> = {
  not_a_gym: 'Esse lugar não está marcado como academia no mapa.',
  osm_not_found: 'Não encontramos esse lugar no mapa. Tente de novo.',
  too_far: 'Essa academia está longe demais de você.',
  invalid_name: 'Digite um nome com pelo menos 3 letras.',
  limit_reached: 'Você já cadastrou o máximo de 3 academias.',
  invalid_location: 'Não conseguimos ler sua localização.',
  unauthorized: 'Sua sessão expirou. Entre de novo.',
};

type Payload = { lat: number; lng: number; osm?: string; name?: string };

async function call<T>(body: Payload): Promise<T> {
  const { data, error } = await supabase.functions.invoke('gyms-nearby', { body });
  if (error) {
    let code = '';
    if (error instanceof FunctionsHttpError) {
      code = (await error.context.json().catch(() => ({})))?.error ?? '';
    }
    throw new Error(MESSAGES[code] ?? 'Algo deu errado. Tente de novo em instantes.');
  }
  return data as T;
}

export async function nearbyGyms(lat: number, lng: number) {
  return (await call<{ gyms: Gym[] }>({ lat, lng })).gyms ?? [];
}

export async function registerOsmGym(lat: number, lng: number, ref: string) {
  return (await call<{ gym: Gym }>({ lat, lng, osm: ref })).gym;
}

export async function createGym(lat: number, lng: number, name: string) {
  return call<{ gym: Gym; existed: boolean }>({ lat, lng, name });
}

// 'next_season': a troca só vale no ranking a partir da próxima temporada.
export async function setHomeGym(gymId: string): Promise<'now' | 'next_season'> {
  const { data, error } = await supabase.rpc('set_home_gym', { p_gym_id: gymId });
  if (error) throw new Error('Não foi possível salvar sua academia. Tente de novo.');
  return (data as { effective?: 'now' | 'next_season' } | null)?.effective ?? 'now';
}

export const PENDING_GYM_NOTE =
  'Academia em validação: o check-in só vale XP depois que 3 pessoas diferentes fizerem check-in nela.';

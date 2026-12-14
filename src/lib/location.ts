import * as Location from 'expo-location';

export type Coords = { lat: number; lng: number; accuracy: number | null };

export async function getPosition(): Promise<Coords> {
  const { status } = await Location.requestForegroundPermissionsAsync();
  if (status !== 'granted') {
    throw new Error('Precisamos da sua localização para achar academias e validar o check-in. Libere nas configurações do celular.');
  }
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
  return { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
}

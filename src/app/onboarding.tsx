import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Input, Loading, Muted, styles as ui, Title } from '../components/ui';
import { useAuth } from '../lib/auth';
import { createGym, nearbyGyms, PENDING_GYM_NOTE, registerOsmGym, setHomeGym } from '../lib/gyms';
import { Coords, getPosition } from '../lib/location';
import { formatDistance, searchOsmGyms } from '../lib/osm';
import { colors, radius, spacing } from '../lib/theme';

type Item = {
  key: string;
  name: string;
  subtitle: string;
  distance_m: number;
  gymId?: string; // já existe no GymRank
  osmRef?: string; // só existe no mapa
};

const norm = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

// Junta as academias já ativas no GymRank com as que só existem no mapa.
async function fetchGyms(): Promise<{ coords: Coords; items: Item[] }> {
  const c = await getPosition();
  const [known, osm] = await Promise.all([nearbyGyms(c.lat, c.lng), searchOsmGyms(c.lat, c.lng)]);
  const list: Item[] = known.map((g) => ({
    key: g.id,
    gymId: g.id,
    name: g.name,
    subtitle:
      (g.status === 'pending' ? 'Em validação · ' : '') +
      ([g.city, g.state].filter(Boolean).join(' - ') || 'No GymRank'),
    distance_m: g.distance_m ?? 0,
  }));
  const knownNames = new Set(known.map((g) => norm(g.name)));
  for (const o of osm) {
    if (knownNames.has(norm(o.name))) continue;
    list.push({ key: o.ref, osmRef: o.ref, name: o.name, subtitle: 'Do mapa', distance_m: o.distance_m });
  }
  return { coords: c, items: list.sort((a, b) => a.distance_m - b.distance_m) };
}

export default function Onboarding() {
  const { refreshProfile, signOut } = useAuth();
  const [coords, setCoords] = useState<Coords | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');

  const load = useCallback(() => {
    fetchGyms()
      .then((r) => {
        setCoords(r.coords);
        setItems(r.items);
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Não foi possível buscar academias.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  function retry() {
    setLoading(true);
    setError(null);
    load();
  }

  const visible = useMemo(() => {
    const f = norm(filter);
    return f ? items.filter((i) => norm(i.name).includes(f)) : items;
  }, [items, filter]);

  async function choose(item: Item) {
    if (!coords) return;
    setSaving(item.key);
    try {
      const gymId = item.gymId ?? (await registerOsmGym(coords.lat, coords.lng, item.osmRef!)).id;
      await setHomeGym(gymId);
      await refreshProfile();
    } catch (e) {
      Alert.alert('Ops', e instanceof Error ? e.message : 'Tente de novo.');
    } finally {
      setSaving(null);
    }
  }

  async function addMine() {
    if (!coords) return;
    setSaving('new');
    try {
      const { gym, existed } = await createGym(coords.lat, coords.lng, newName);
      if (existed) Alert.alert('Já existe', `Encontramos "${gym.name}" neste local e usamos ela.`);
      else Alert.alert('Academia cadastrada', PENDING_GYM_NOTE);
      await setHomeGym(gym.id);
      await refreshProfile();
    } catch (e) {
      Alert.alert('Ops', e instanceof Error ? e.message : 'Tente de novo.');
    } finally {
      setSaving(null);
    }
  }

  if (loading) return <Loading />;

  return (
    <SafeAreaView style={ui.screen}>
      <FlatList
        data={adding || error ? [] : visible}
        keyExtractor={(i) => i.key}
        contentContainerStyle={ui.content}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <Title>Qual é a sua academia?</Title>
            <Muted>Ela será sua base no ranking. Dá para trocar depois.</Muted>
            {error ? (
              <Card>
                <Text style={s.error}>{error}</Text>
                <Button title="Tentar de novo" onPress={retry} />
              </Card>
            ) : adding ? (
              <Card>
                <Text style={s.name}>Cadastrar minha academia</Text>
                <Muted>Faça isso estando dentro da academia: usamos sua localização atual como endereço.</Muted>
                <Input placeholder="Nome da academia" value={newName} onChangeText={setNewName} maxLength={80} />
                <Button title="Cadastrar e escolher" onPress={addMine} loading={saving === 'new'} />
                <Button title="Voltar para a lista" variant="ghost" onPress={() => setAdding(false)} />
              </Card>
            ) : (
              <Input placeholder="Filtrar pelo nome" value={filter} onChangeText={setFilter} />
            )}
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => choose(item)}
            disabled={!!saving}
            style={({ pressed }) => [s.row, pressed && { borderColor: colors.neon }]}
          >
            <Ionicons name="barbell" size={22} color={colors.neon} />
            <View style={{ flex: 1 }}>
              <Text style={s.name}>{item.name}</Text>
              <Muted>
                {item.subtitle} · {formatDistance(item.distance_m)}
              </Muted>
            </View>
            {saving === item.key ? <Muted>Salvando…</Muted> : <Ionicons name="chevron-forward" size={20} color={colors.muted} />}
          </Pressable>
        )}
        ListEmptyComponent={
          adding || error ? undefined : <Muted>Nenhuma academia encontrada perto de você.</Muted>
        }
        ListFooterComponent={
          <View style={{ gap: spacing.md, marginTop: spacing.md }}>
            {!adding && !error && (
              <Button title="Minha academia não está na lista" variant="ghost" onPress={() => setAdding(true)} />
            )}
            <Button title="Sair da conta" variant="danger" onPress={signOut} />
            <Text style={s.attribution}>Dados de mapa © OpenStreetMap contributors</Text>
          </View>
        }
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  name: { color: colors.text, fontSize: 16, fontWeight: '700' },
  error: { color: colors.danger, fontSize: 15 },
  attribution: { color: colors.muted, fontSize: 11, textAlign: 'center' },
});

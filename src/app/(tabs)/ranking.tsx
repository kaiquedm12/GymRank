import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Card, Label, Muted, styles as ui, Title } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { PENDING_GYM_NOTE } from '../../lib/gyms';
import { formatXp } from '../../lib/levels';
import { supabase } from '../../lib/supabase';
import { colors, radius, spacing } from '../../lib/theme';
import type { Gym, LeaderboardRow, Summary } from '../../lib/types';

type Scope = 'gym' | 'city';
type Season = { id: string; name: string; ends_on: string };

// O ranking usa a academia travada na temporada (troca só vale na próxima).
async function loadRanking(scope: Scope, homeGymId: string) {
  const summary = await supabase.rpc('my_summary');
  if (summary.error) throw summary.error;
  const { season_id: seasonId, season_gym_id } = summary.data as Summary;
  const gymId = season_gym_id ?? homeGymId;
  const { data: gyms } = await supabase.from('gyms').select('id, name, city, state, status').eq('id', gymId);
  const gym = ((gyms ?? [])[0] as Gym | undefined) ?? null;
  const [season, board] = await Promise.all([
    supabase.from('seasons').select('id, name, ends_on').eq('id', seasonId).single(),
    supabase.rpc('leaderboard', {
      p_scope: scope,
      p_gym_id: gymId,
      p_city: gym?.city ?? null,
      p_state: gym?.state ?? null,
      p_season_id: seasonId,
    }),
  ]);
  if (board.error) throw board.error;
  return { gym, season: season.data as Season | null, rows: (board.data as LeaderboardRow[]) ?? [] };
}

function daysLeft(endsOn: string) {
  const end = new Date(`${endsOn}T23:59:59-03:00`).getTime();
  return Math.max(0, Math.ceil((end - Date.now()) / 86400000));
}

export default function Ranking() {
  const { profile } = useAuth();
  const gymId = profile?.home_gym_id ?? '';
  const [scope, setScope] = useState<Scope>('gym');
  const [rows, setRows] = useState<LeaderboardRow[]>([]);
  const [gym, setGym] = useState<Gym | null>(null);
  const [season, setSeason] = useState<Season | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(() => {
    if (!gymId) return;
    loadRanking(scope, gymId)
      .then((r) => {
        setRows(r.rows);
        setGym(r.gym);
        setSeason(r.season);
      })
      .catch(() => Alert.alert('Ops', 'Não foi possível carregar o ranking.'))
      .finally(() => setRefreshing(false));
  }, [scope, gymId]);

  useFocusEffect(refresh);

  const leader = rows[0] && rows[0].xp > 0 ? rows[0] : null;
  const me = rows.find((r) => r.is_me);
  const place = scope === 'gym' ? gym?.name : [gym?.city, gym?.state].filter(Boolean).join(' - ');

  return (
    <SafeAreaView style={ui.screen} edges={['top']}>
      <FlatList
        data={rows}
        keyExtractor={(r) => String(r.entry)}
        contentContainerStyle={ui.content}
        refreshControl={
          <RefreshControl
            tintColor={colors.neon}
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              refresh();
            }}
          />
        }
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <Title>Ranking</Title>
            {season && (
              <Muted>
                {season.name} · termina em {daysLeft(season.ends_on)} dia(s)
              </Muted>
            )}
            <View style={s.toggle}>
              {(['gym', 'city'] as const).map((sc) => (
                <Pressable
                  key={sc}
                  onPress={() => setScope(sc)}
                  style={[s.toggleItem, scope === sc && s.toggleActive]}
                  accessibilityRole="button"
                  accessibilityState={{ selected: scope === sc }}
                >
                  <Text style={[s.toggleText, scope === sc && { color: colors.bg }]}>
                    {sc === 'gym' ? 'Academia' : 'Cidade'}
                  </Text>
                </Pressable>
              ))}
            </View>
            {place ? <Muted>{place}</Muted> : null}
            {gym?.status === 'pending' ? <Muted>{PENDING_GYM_NOTE}</Muted> : null}
            {scope === 'gym' && leader && (
              <Card style={{ borderColor: colors.gold }}>
                <Label>{leader.title_pref === 'rainha' ? 'Rainha da academia' : 'Rei da academia'}</Label>
                <View style={s.leaderRow}>
                  <Ionicons name="trophy" size={28} color={colors.gold} />
                  <Text style={s.leaderName}>{leader.display_name}</Text>
                </View>
                <Muted>{formatXp(leader.xp)} XP nesta temporada</Muted>
              </Card>
            )}
            {me && <Muted>Sua posição: #{me.rank} com {formatXp(me.xp)} XP</Muted>}
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
        renderItem={({ item }) => (
          <View style={[s.row, item.is_me && { borderColor: colors.neon }]}>
            <Text style={[s.rank, item.rank <= 3 && { color: colors.gold }]}>#{item.rank}</Text>
            <View style={{ flex: 1 }}>
              <Text style={s.name}>
                {item.display_name}
                {item.is_me ? ' (você)' : ''}
              </Text>
              {scope === 'city' && <Muted>{item.gym_name}</Muted>}
            </View>
            <Text style={s.xp}>{formatXp(item.xp)} XP</Text>
          </View>
        )}
        ListEmptyComponent={<Muted>Ninguém pontuou ainda. Seja o primeiro!</Muted>}
      />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  toggle: {
    flexDirection: 'row',
    backgroundColor: colors.card,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 4,
  },
  toggleItem: { flex: 1, alignItems: 'center', paddingVertical: spacing.sm, borderRadius: radius.sm },
  toggleActive: { backgroundColor: colors.neon },
  toggleText: { color: colors.text, fontWeight: '700' },
  leaderRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  leaderName: { color: colors.text, fontSize: 22, fontWeight: '800' },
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
  rank: { color: colors.muted, fontSize: 18, fontWeight: '800', width: 44 },
  name: { color: colors.text, fontSize: 16, fontWeight: '700' },
  xp: { color: colors.neon, fontWeight: '800' },
});

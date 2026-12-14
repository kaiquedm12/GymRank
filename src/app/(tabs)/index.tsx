import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Label, Muted, styles as ui } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { formatXp, levelFor } from '../../lib/levels';
import { PENDING_GYM_NOTE } from '../../lib/gyms';
import { getPosition } from '../../lib/location';
import { supabase } from '../../lib/supabase';
import { colors, radius, spacing } from '../../lib/theme';
import type { Gym, Summary } from '../../lib/types';

type CheckInResult = {
  ok: boolean;
  xp?: number;
  pending?: boolean;
  reason?: 'too_far' | 'already_checked_in';
  distance_m?: number;
};

// Dia atual no fuso do GymRank (o servidor usa America/Sao_Paulo).
function todaySP() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
}

async function loadHome(gymId: string) {
  const [summary, gyms, lastCheckIn] = await Promise.all([
    supabase.rpc('my_summary'),
    supabase.from('gyms').select('id, name, city, state, status').eq('id', gymId),
    supabase.from('check_ins').select('local_day').order('local_day', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (summary.error) throw summary.error;
  const sum = summary.data as Summary;
  return {
    summary: sum,
    gym: ((gyms.data ?? [])[0] as Gym | undefined) ?? null,
    // Trocou de academia no meio da temporada: o ranking segue na anterior até a virada.
    switchPending: !!sum.season_gym_id && sum.season_gym_id !== gymId,
    checkedToday: lastCheckIn.data?.local_day === todaySP(),
  };
}

export default function Home() {
  const { profile } = useAuth();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [gym, setGym] = useState<Gym | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [checkedToday, setCheckedToday] = useState(false);
  const [switchPending, setSwitchPending] = useState(false);
  const gymId = profile?.home_gym_id ?? '';

  const refresh = useCallback(() => {
    if (!gymId) return;
    loadHome(gymId)
      .then((r) => {
        setSummary(r.summary);
        setGym(r.gym);
        setSwitchPending(r.switchPending);
        setCheckedToday(r.checkedToday);
      })
      .catch(() => Alert.alert('Ops', 'Não foi possível carregar seus dados.'))
      .finally(() => setRefreshing(false));
  }, [gymId]);

  useFocusEffect(refresh);

  async function checkIn() {
    if (!gymId) return;
    setChecking(true);
    try {
      const pos = await getPosition();
      const { data, error } = await supabase.rpc('check_in', { p_gym_id: gymId, p_lat: pos.lat, p_lng: pos.lng });
      if (error) throw error;
      const r = data as CheckInResult;
      if (r.ok) {
        setCheckedToday(true);
        if (r.pending) Alert.alert('Check-in registrado', PENDING_GYM_NOTE);
        else Alert.alert('Check-in feito!', `+${r.xp ?? 0} XP para você.`);
        refresh();
      } else if (r.reason === 'already_checked_in') {
        setCheckedToday(true);
        Alert.alert('Tudo certo', 'Você já fez check-in hoje. Volte amanhã!');
      } else {
        Alert.alert(
          'Longe da academia',
          `Você está a ${r.distance_m ?? '?'} m da academia. Chegue a até 150 m para fazer check-in.`,
        );
      }
    } catch (e) {
      Alert.alert('Ops', e instanceof Error ? e.message : 'Não foi possível fazer check-in.');
    } finally {
      setChecking(false);
    }
  }

  const level = levelFor(summary?.career_xp ?? 0);
  const firstName = profile?.display_name?.split(' ')[0] ?? 'atleta';

  return (
    <SafeAreaView style={ui.screen} edges={['top']}>
      <ScrollView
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
      >
        <Text style={ui.title}>Bora treinar, {firstName}!</Text>
        <View style={s.gymRow}>
          <Ionicons name="location" size={16} color={colors.neon} />
          <Muted>
            {gym ? `${gym.name}${gym.city ? ` · ${gym.city}` : ''}` : 'Carregando academia…'}
          </Muted>
        </View>
        {gym?.status === 'pending' ? <Muted>{PENDING_GYM_NOTE}</Muted> : null}
        {switchPending ? (
          <Muted>Sua troca de academia vale no ranking a partir da próxima temporada.</Muted>
        ) : null}

        <Card>
          <Label>XP da temporada</Label>
          <Text style={ui.big}>{formatXp(summary?.season_xp ?? 0)}</Text>
          <Muted>
            {summary?.gym_rank
              ? `Você é o #${summary.gym_rank} da sua academia.`
              : 'Ganhe XP para entrar no ranking da sua academia.'}
          </Muted>
          {summary?.xp_to_next ? (
            <Text style={s.highlight}>Faltam {formatXp(summary.xp_to_next)} XP para subir uma posição.</Text>
          ) : summary?.gym_rank === 1 ? (
            <Text style={s.highlight}>
              Você é {profile?.title_pref === 'rainha' ? 'a Rainha' : 'o Rei'} da academia!
            </Text>
          ) : null}
        </Card>

        <Button
          title={checkedToday ? 'Check-in de hoje feito ✓' : 'Fazer check-in (+20 XP)'}
          onPress={checkIn}
          loading={checking}
          disabled={checkedToday}
        />

        <View style={s.statsRow}>
          <Card style={s.stat}>
            <Label>Treinos no mês</Label>
            <Text style={s.statValue}>{summary?.workouts_month ?? 0}</Text>
          </Card>
          <Card style={s.stat}>
            <Label>Meta semanal</Label>
            <Text style={s.statValue}>{profile?.weekly_goal ?? 3}x</Text>
          </Card>
        </View>

        <Card>
          <Label>Nível de carreira</Label>
          <Text style={[s.statValue, { color: level.current.color }]}>{level.current.name}</Text>
          <View style={s.bar}>
            <View style={[s.barFill, { width: `${Math.round(level.progress * 100)}%` }]} />
          </View>
          <Muted>
            {level.next
              ? `${formatXp(summary?.career_xp ?? 0)} / ${formatXp(level.next.min)} XP para ${level.next.name}`
              : `${formatXp(summary?.career_xp ?? 0)} XP. Nível máximo!`}
          </Muted>
        </Card>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  gymRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  highlight: { color: colors.neon, fontWeight: '700' },
  statsRow: { flexDirection: 'row', gap: spacing.md },
  stat: { flex: 1 },
  statValue: { color: colors.text, fontSize: 28, fontWeight: '800' },
  bar: { height: 8, borderRadius: radius.sm, backgroundColor: colors.cardAlt, overflow: 'hidden' },
  barFill: { height: '100%', backgroundColor: colors.neon },
});

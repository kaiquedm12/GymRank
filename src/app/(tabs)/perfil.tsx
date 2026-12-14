import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Input, Label, Muted, styles as ui, Title } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { formatXp, levelFor, LEVELS } from '../../lib/levels';
import { supabase } from '../../lib/supabase';
import { colors, radius, spacing } from '../../lib/theme';
import type { Profile } from '../../lib/types';

type PersonalRecord = { exercise_id: string; weight_kg: number; reps: number; created_at: string; exercises: { name: string } | null };

async function loadProfileData(userId: string) {
  const [xp, prs] = await Promise.all([
    supabase.from('xp_transactions').select('amount'),
    supabase
      .from('personal_records')
      .select('exercise_id, weight_kg, reps, created_at, exercises(name)')
      .eq('user_id', userId)
      .eq('suspicious', false)
      .order('weight_kg', { ascending: false }),
  ]);
  const career = ((xp.data as { amount: number }[]) ?? []).reduce((s, r) => s + r.amount, 0);
  // Melhor marca por exercício
  const best = new Map<string, PersonalRecord>();
  for (const r of (prs.data as unknown as PersonalRecord[]) ?? []) if (!best.has(r.exercise_id)) best.set(r.exercise_id, r);
  return { career, records: [...best.values()] };
}

export default function Perfil() {
  const { session, profile, refreshProfile, signOut } = useAuth();
  const userId = session?.user.id ?? '';
  const [career, setCareer] = useState(0);
  const [records, setRecords] = useState<PersonalRecord[]>([]);
  const [name, setName] = useState(profile?.display_name ?? '');
  const [title, setTitle] = useState<Profile['title_pref']>(profile?.title_pref ?? 'rei');
  const [goal, setGoal] = useState(profile?.weekly_goal ?? 3);
  const [saving, setSaving] = useState(false);

  const refresh = useCallback(() => {
    if (!userId) return;
    loadProfileData(userId)
      .then((r) => {
        setCareer(r.career);
        setRecords(r.records);
      })
      .catch(() => Alert.alert('Ops', 'Não foi possível carregar seu perfil.'));
  }, [userId]);

  useFocusEffect(refresh);

  async function save() {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (clean.length < 1 || clean.length > 40) return Alert.alert('Nome inválido', 'Use de 1 a 40 caracteres.');
    setSaving(true);
    const { error } = await supabase
      .from('profiles')
      .update({ display_name: clean, title_pref: title, weekly_goal: goal })
      .eq('id', userId);
    setSaving(false);
    if (error) return Alert.alert('Ops', 'Não foi possível salvar.');
    await refreshProfile();
    Alert.alert('Pronto', 'Perfil atualizado.');
  }

  const level = levelFor(career);

  return (
    <SafeAreaView style={ui.screen} edges={['top']}>
      <ScrollView contentContainerStyle={ui.content} keyboardShouldPersistTaps="handled">
        <Title>Perfil</Title>

        <Card>
          <Label>Nível de carreira</Label>
          <Text style={[s.level, { color: level.current.color }]}>{level.current.name}</Text>
          <Muted>{formatXp(career)} XP no total (não zera entre temporadas)</Muted>
          <View style={s.levels}>
            {LEVELS.map((l) => (
              <View key={l.name} style={[s.levelDot, { backgroundColor: career >= l.min ? l.color : colors.cardAlt }]} />
            ))}
          </View>
          {level.next && (
            <Muted>
              Próximo: {level.next.name} em {formatXp(level.next.min)} XP
            </Muted>
          )}
        </Card>

        <Card>
          <Label>Recordes pessoais</Label>
          {records.length === 0 ? (
            <Muted>Finalize treinos para registrar suas marcas.</Muted>
          ) : (
            records.map((r) => (
              <View key={r.exercise_id} style={s.rowBetween}>
                <Text style={s.text}>{r.exercises?.name ?? 'Exercício'}</Text>
                <Text style={s.pr}>
                  {r.weight_kg} kg × {r.reps}
                </Text>
              </View>
            ))
          )}
        </Card>

        <Card>
          <Label>Seus dados</Label>
          <Input placeholder="Nome no ranking" value={name} onChangeText={setName} maxLength={40} />
          <Muted>Título quando estiver em 1º lugar</Muted>
          <View style={s.chips}>
            {(['rei', 'rainha'] as const).map((t) => (
              <Pressable key={t} onPress={() => setTitle(t)} style={[s.chip, title === t && s.chipActive]}>
                <Text style={[s.chipText, title === t && { color: colors.bg }]}>{t === 'rei' ? 'Rei' : 'Rainha'}</Text>
              </Pressable>
            ))}
          </View>
          <Muted>Meta semanal de treinos (+50 XP ao bater)</Muted>
          <View style={s.chips}>
            {[3, 4, 5, 6, 7].map((g) => (
              <Pressable key={g} onPress={() => setGoal(g)} style={[s.chip, goal === g && s.chipActive]}>
                <Text style={[s.chipText, goal === g && { color: colors.bg }]}>{g}x</Text>
              </Pressable>
            ))}
          </View>
          <Button title="Salvar" onPress={save} loading={saving} />
        </Card>

        <Button title="Sair da conta" variant="danger" onPress={signOut} />
        <Muted>{session?.user.email}</Muted>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  level: { fontSize: 32, fontWeight: '900' },
  levels: { flexDirection: 'row', gap: spacing.xs },
  levelDot: { flex: 1, height: 8, borderRadius: radius.sm },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  text: { color: colors.text, fontSize: 15 },
  pr: { color: colors.neon, fontWeight: '800' },
  chips: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  chip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.cardAlt,
  },
  chipActive: { backgroundColor: colors.neon, borderColor: colors.neon },
  chipText: { color: colors.text, fontWeight: '700' },
});

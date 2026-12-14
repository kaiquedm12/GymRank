import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Input, Label, Muted, styles as ui, Title } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { supabase } from '../../lib/supabase';
import { colors, radius, spacing } from '../../lib/theme';
import type { Exercise, WorkoutSet } from '../../lib/types';

type Session = {
  id: string;
  title: string;
  started_at: string;
  finished_at: string | null;
  xp_awarded: boolean;
  is_valid: boolean;
};
type FinishResult = {
  valid: boolean;
  sets: number;
  minutes: number;
  xp: number;
  workout_xp: number;
  records: { exercise_id: string; weight_kg: number; first: boolean; suspicious: boolean; xp: number }[];
};

const MIN_SETS = 3;
const MIN_MINUTES = 10;

async function loadWorkout() {
  const [open, exercises, history] = await Promise.all([
    supabase
      .from('workout_sessions')
      .select('id, title, started_at, finished_at, xp_awarded, is_valid')
      .is('finished_at', null)
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase.from('exercises').select('id, name, muscle_group').order('name'),
    supabase
      .from('workout_sessions')
      .select('id, title, started_at, finished_at, xp_awarded, is_valid')
      .not('finished_at', 'is', null)
      .order('started_at', { ascending: false })
      .limit(5),
  ]);
  const session = (open.data as Session) ?? null;
  let sets: WorkoutSet[] = [];
  if (session) {
    const { data } = await supabase
      .from('workout_sets')
      .select('id, session_id, exercise_id, set_number, weight_kg, reps')
      .eq('session_id', session.id)
      .order('created_at');
    sets = (data as WorkoutSet[]) ?? [];
  }
  return {
    session,
    sets,
    exercises: (exercises.data as Exercise[]) ?? [],
    history: (history.data as Session[]) ?? [],
  };
}

function parseNumber(v: string) {
  const n = Number(v.replace(',', '.').trim());
  return Number.isFinite(n) ? n : NaN;
}

export default function Treino() {
  const { profile } = useAuth();
  const [session, setSession] = useState<Session | null>(null);
  const [sets, setSets] = useState<WorkoutSet[]>([]);
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [history, setHistory] = useState<Session[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FinishResult | null>(null);

  const [picker, setPicker] = useState(false);
  const [filter, setFilter] = useState('');
  const [exercise, setExercise] = useState<Exercise | null>(null);
  const [weight, setWeight] = useState('');
  const [reps, setReps] = useState('');

  const refresh = useCallback(() => {
    loadWorkout()
      .then((r) => {
        setSession(r.session);
        setSets(r.sets);
        setExercises(r.exercises);
        setHistory(r.history);
      })
      .catch(() => Alert.alert('Ops', 'Não foi possível carregar seus treinos.'));
  }, []);

  useFocusEffect(refresh);

  useEffect(() => {
    if (!session) return;
    const t = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(t);
  }, [session]);

  const names = useMemo(() => new Map(exercises.map((e) => [e.id, e.name])), [exercises]);
  const grouped = useMemo(() => {
    const m = new Map<string, WorkoutSet[]>();
    for (const st of sets) m.set(st.exercise_id, [...(m.get(st.exercise_id) ?? []), st]);
    return [...m.entries()];
  }, [sets]);
  const visibleExercises = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? exercises.filter((e) => e.name.toLowerCase().includes(f) || e.muscle_group.toLowerCase().includes(f)) : exercises;
  }, [exercises, filter]);

  const minutes = session ? Math.max(0, Math.floor((now - new Date(session.started_at).getTime()) / 60000)) : 0;

  async function start() {
    setBusy(true);
    setResult(null);
    const { data, error } = await supabase
      .from('workout_sessions')
      .insert({ title: 'Treino', gym_id: profile?.home_gym_id ?? null })
      .select('id, title, started_at, finished_at, xp_awarded, is_valid')
      .single();
    setBusy(false);
    if (error) return Alert.alert('Ops', 'Não foi possível começar o treino.');
    setSession(data as Session);
    setSets([]);
    setNow(Date.now());
  }

  async function addSet() {
    if (!session || !exercise) return Alert.alert('Escolha o exercício', 'Toque em "Escolher exercício" primeiro.');
    const w = parseNumber(weight);
    const r = parseNumber(reps);
    if (!(w >= 0 && w <= 500)) return Alert.alert('Carga inválida', 'Use um valor entre 0 e 500 kg.');
    if (!(Number.isInteger(r) && r >= 1 && r <= 100)) return Alert.alert('Repetições inválidas', 'Use um número entre 1 e 100.');
    const setNumber = sets.filter((x) => x.exercise_id === exercise.id).length + 1;
    if (setNumber > 30) return Alert.alert('Limite', 'Máximo de 30 séries por exercício.');
    setBusy(true);
    const { data, error } = await supabase
      .from('workout_sets')
      .insert({ session_id: session.id, exercise_id: exercise.id, set_number: setNumber, weight_kg: Math.round(w * 10) / 10, reps: r })
      .select('id, session_id, exercise_id, set_number, weight_kg, reps')
      .single();
    setBusy(false);
    if (error) return Alert.alert('Ops', 'Não foi possível salvar a série.');
    setSets((prev) => [...prev, data as WorkoutSet]);
    setReps('');
  }

  async function removeSet(id: string) {
    const { error } = await supabase.from('workout_sets').delete().eq('id', id);
    if (error) return Alert.alert('Ops', 'Não foi possível apagar a série.');
    setSets((prev) => prev.filter((x) => x.id !== id));
  }

  async function doFinish() {
    if (!session) return;
    setBusy(true);
    const { data, error } = await supabase.rpc('finish_workout', { p_session_id: session.id });
    setBusy(false);
    if (error) return Alert.alert('Ops', 'Não foi possível finalizar o treino.');
    setResult(data as FinishResult);
    setSession(null);
    setSets([]);
    setExercise(null);
    refresh();
  }

  function finish() {
    if (sets.length < MIN_SETS || minutes < MIN_MINUTES) {
      Alert.alert(
        'Treino curto',
        `Para valer XP, o treino precisa de pelo menos ${MIN_SETS} séries e ${MIN_MINUTES} minutos. Finalizar mesmo assim?`,
        [
          { text: 'Continuar treinando', style: 'cancel' },
          { text: 'Finalizar', style: 'destructive', onPress: doFinish },
        ],
      );
    } else {
      doFinish();
    }
  }

  function cancel() {
    if (!session) return;
    Alert.alert('Cancelar treino?', 'As séries deste treino serão apagadas.', [
      { text: 'Voltar', style: 'cancel' },
      {
        text: 'Cancelar treino',
        style: 'destructive',
        onPress: async () => {
          const { error } = await supabase.from('workout_sessions').delete().eq('id', session.id);
          if (error) return Alert.alert('Ops', 'Não foi possível cancelar.');
          setSession(null);
          setSets([]);
          refresh();
        },
      },
    ]);
  }

  return (
    <SafeAreaView style={ui.screen} edges={['top']}>
      <ScrollView contentContainerStyle={ui.content} keyboardShouldPersistTaps="handled">
        <Title>Treino</Title>

        {result && (
          <Card style={{ borderColor: result.valid ? colors.neon : colors.border }}>
            <Label>Treino finalizado</Label>
            <Text style={ui.big}>+{result.xp} XP</Text>
            <Muted>
              {result.sets} séries em {result.minutes} min.{' '}
              {!result.valid
                ? `Não valeu XP de treino (mínimo ${MIN_SETS} séries e ${MIN_MINUTES} min).`
                : result.workout_xp > 0
                  ? 'Treino válido!'
                  : 'Treino válido! O XP de treino é 1 por dia e você já ganhou o de hoje.'}
            </Muted>
            {result.records.map((r) => (
              <Text key={r.exercise_id} style={s.record}>
                🏆 {names.get(r.exercise_id) ?? 'Exercício'}: {r.weight_kg} kg{' '}
                {r.suspicious ? '(salto grande, em análise)' : r.first ? '(primeira marca)' : r.xp ? `(+${r.xp} XP)` : '(recorde)'}
              </Text>
            ))}
          </Card>
        )}

        {!session ? (
          <Card>
            <Muted>Comece quando chegar na academia. O tempo do treino é contado pelo servidor.</Muted>
            <Button title="Começar treino" onPress={start} loading={busy} />
          </Card>
        ) : (
          <>
            <Card>
              <View style={s.rowBetween}>
                <Label>Em andamento</Label>
                <Text style={s.timer}>{minutes} min</Text>
              </View>
              <Pressable style={s.picker} onPress={() => setPicker(true)}>
                <Ionicons name="barbell" size={20} color={colors.neon} />
                <Text style={[s.pickerText, !exercise && { color: colors.muted }]}>
                  {exercise ? exercise.name : 'Escolher exercício'}
                </Text>
                <Ionicons name="chevron-down" size={18} color={colors.muted} />
              </Pressable>
              <View style={s.inputs}>
                <Input style={s.half} placeholder="Carga (kg)" keyboardType="decimal-pad" value={weight} onChangeText={setWeight} />
                <Input style={s.half} placeholder="Repetições" keyboardType="number-pad" value={reps} onChangeText={setReps} />
              </View>
              <Button title="Adicionar série" onPress={addSet} loading={busy} />
            </Card>

            {grouped.map(([exId, list]) => (
              <Card key={exId}>
                <Text style={s.exName}>{names.get(exId) ?? 'Exercício'}</Text>
                {list.map((st) => (
                  <View key={st.id} style={s.rowBetween}>
                    <Muted>
                      Série {st.set_number}: {st.weight_kg} kg × {st.reps}
                    </Muted>
                    <Pressable hitSlop={10} onPress={() => removeSet(st.id)} accessibilityLabel="Apagar série">
                      <Ionicons name="trash-outline" size={18} color={colors.muted} />
                    </Pressable>
                  </View>
                ))}
              </Card>
            ))}

            <Button title="Finalizar treino" onPress={finish} loading={busy} />
            <Button title="Cancelar treino" variant="danger" onPress={cancel} />
          </>
        )}

        {history.length > 0 && (
          <Card>
            <Label>Últimos treinos</Label>
            {history.map((h) => (
              <View key={h.id} style={s.rowBetween}>
                <Muted>{new Date(h.started_at).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' })}</Muted>
                <Text style={{ color: h.xp_awarded ? colors.neon : colors.muted }}>
                  {h.xp_awarded ? 'Valeu XP' : h.is_valid ? 'Válido, sem XP extra' : 'Não valeu'}
                </Text>
              </View>
            ))}
          </Card>
        )}
      </ScrollView>

      <Modal visible={picker} animationType="slide" onRequestClose={() => setPicker(false)}>
        <SafeAreaView style={ui.screen}>
          <View style={[ui.content, { flex: 1 }]}>
            <View style={s.rowBetween}>
              <Title>Exercício</Title>
              <Pressable hitSlop={10} onPress={() => setPicker(false)} accessibilityLabel="Fechar">
                <Ionicons name="close" size={26} color={colors.text} />
              </Pressable>
            </View>
            <Input placeholder="Buscar (ex.: supino, perna)" value={filter} onChangeText={setFilter} />
            <FlatList
              data={visibleExercises}
              keyExtractor={(e) => e.id}
              keyboardShouldPersistTaps="handled"
              ItemSeparatorComponent={() => <View style={{ height: spacing.sm }} />}
              renderItem={({ item }) => (
                <Pressable
                  style={s.exRow}
                  onPress={() => {
                    setExercise(item);
                    setPicker(false);
                    setFilter('');
                  }}
                >
                  <Text style={s.exName}>{item.name}</Text>
                  <Muted>{item.muscle_group}</Muted>
                </Pressable>
              )}
            />
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  timer: { color: colors.neon, fontSize: 20, fontWeight: '800' },
  picker: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.cardAlt,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    minHeight: 48,
  },
  pickerText: { flex: 1, color: colors.text, fontSize: 16 },
  inputs: { flexDirection: 'row', gap: spacing.md },
  half: { flex: 1 },
  exName: { color: colors.text, fontSize: 16, fontWeight: '700' },
  exRow: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 2,
  },
  record: { color: colors.gold, fontWeight: '600' },
});

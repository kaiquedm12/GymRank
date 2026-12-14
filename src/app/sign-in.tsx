import { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Button, Card, Input, Label, Muted, styles } from '../components/ui';
import { supabase } from '../lib/supabase';
import { colors, spacing } from '../lib/theme';

export default function SignIn() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit() {
    if (!email.trim() || password.length < 6) {
      Alert.alert('Confira os dados', 'Informe um e-mail válido e uma senha com pelo menos 6 caracteres.');
      return;
    }
    setLoading(true);
    if (mode === 'signin') {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) Alert.alert('Não foi possível entrar', traduzir(error.message));
    } else {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: { data: { display_name: name.trim() || 'Atleta' } },
      });
      if (error) Alert.alert('Não foi possível cadastrar', traduzir(error.message));
      else if (!data.session) Alert.alert('Quase lá!', 'Enviamos um link de confirmação para o seu e-mail.');
    }
    setLoading(false);
  }

  return (
    <SafeAreaView style={styles.screen}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={[styles.content, { flexGrow: 1, justifyContent: 'center' }]}>
          <View style={{ alignItems: 'center', marginBottom: spacing.xl }}>
            <Text style={{ color: colors.neon, fontSize: 40, fontWeight: '900', letterSpacing: 2 }}>GYMRANK</Text>
            <Muted>Sua academia. Seu território. Seu ranking.</Muted>
          </View>
          <Card>
            {mode === 'signup' && (
              <>
                <Label>Nome</Label>
                <Input value={name} onChangeText={setName} placeholder="Como quer aparecer no ranking" maxLength={40} />
              </>
            )}
            <Label>E-mail</Label>
            <Input
              value={email}
              onChangeText={setEmail}
              placeholder="voce@email.com"
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
            />
            <Label>Senha</Label>
            <Input value={password} onChangeText={setPassword} placeholder="Mínimo 6 caracteres" secureTextEntry />
            <View style={{ height: spacing.sm }} />
            <Button title={mode === 'signin' ? 'Entrar' : 'Criar conta'} onPress={submit} loading={loading} />
            <Button
              variant="ghost"
              title={mode === 'signin' ? 'Ainda não tenho conta' : 'Já tenho conta'}
              onPress={() => setMode(mode === 'signin' ? 'signup' : 'signin')}
            />
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function traduzir(msg: string) {
  if (/invalid login/i.test(msg)) return 'E-mail ou senha incorretos.';
  if (/already registered/i.test(msg)) return 'Este e-mail já está cadastrado.';
  if (/email not confirmed/i.test(msg)) return 'Confirme seu e-mail pelo link que enviamos.';
  return msg;
}

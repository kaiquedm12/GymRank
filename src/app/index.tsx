import { Text, View } from 'react-native';
import { styles } from '../components/ui';
import { colors } from '../lib/theme';

export default function Index() {
  return (
    <View style={styles.center}>
      <Text style={[styles.title, { color: colors.neon }]}>GYMRANK</Text>
      <Text style={styles.muted}>Sua academia. Seu território. Seu ranking.</Text>
    </View>
  );
}

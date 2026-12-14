// Níveis de carreira (XP total, nunca zera entre temporadas).
export const LEVELS = [
  { name: 'Bronze', min: 0, color: '#CD7F32' },
  { name: 'Prata', min: 1000, color: '#C0C0C0' },
  { name: 'Ouro', min: 5000, color: '#FFD54A' },
  { name: 'Platina', min: 15000, color: '#7FE3D6' },
  { name: 'Diamante', min: 30000, color: '#7FB8FF' },
  { name: 'Elite', min: 60000, color: '#C38BFF' },
  { name: 'Lendário', min: 100000, color: '#39FF88' },
] as const;

export function levelFor(xp: number) {
  let i = 0;
  while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1].min) i++;
  const current = LEVELS[i];
  const next = LEVELS[i + 1] ?? null;
  const progress = next ? (xp - current.min) / (next.min - current.min) : 1;
  return { current, next, progress: Math.max(0, Math.min(1, progress)) };
}

export function formatXp(n: number) {
  return n.toLocaleString('pt-BR');
}

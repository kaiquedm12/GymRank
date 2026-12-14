# GymRank

O "Strava da musculação": faça check-in na sua academia, registre treinos,
ganhe XP e dispute o ranking da academia e da cidade a cada temporada mensal.

Este repositório contém a **Fase 1 (MVP)**: cadastro e login, busca e escolha
da academia principal, check-in por GPS, registro de séries/carga/repetições,
XP calculado no servidor e ranking por academia e por cidade.

## Stack

- React Native + Expo (SDK 58), Expo Router, TypeScript
- Supabase: Postgres + PostGIS, Auth, Edge Functions, RLS
- Mapa/academias: OpenStreetMap (Nominatim/Overpass no app, API oficial do OSM no servidor)
- Cidades: lista oficial de municípios do IBGE dentro do banco

## Rodando o app

```bash
npm install
cp .env.example .env   # preencha com a URL e a publishable key do Supabase
npx expo start
```

Abra no Expo Go (Android/iOS) ou num development build. O app precisa de
permissão de localização para achar academias e validar o check-in.

Checagens antes de abrir PR:

```bash
npx tsc --noEmit
npx expo lint
```

## Backend (Supabase)

- `supabase/migrations/`: schema, RLS, regras de XP, seed de exercícios,
  busca geográfica de academias e municípios do IBGE. Aplique em ordem
  (`supabase db push` com a CLI ligada ao projeto).
- `supabase/functions/gyms-nearby/`: Edge Function (exige login) que lista
  academias próximas, registra academias do OSM depois de confirmar na API
  oficial e cadastra academias que não estão no mapa (máx. 3 por pessoa).
  Deploy: `supabase functions deploy gyms-nearby`.
- Em Auth, a confirmação de e-mail vem ligada por padrão.

## Regras de XP (todas no banco, auditáveis em `xp_transactions`)

| Ação | XP | Limite |
|---|---|---|
| Check-in (até 150 m da academia) | +20 | 1 por dia |
| Treino válido (≥ 3 séries e ≥ 10 min) | +30 | 1 por dia |
| Meta semanal batida (3 a 7 treinos) | +50 | 1 por semana |
| Recorde pessoal | +25 | 3 por dia; primeira marca não pontua; salto > 50% fica em análise |

O app nunca escreve XP, nem altera horário de início de treino, academia
principal ou séries de treinos já finalizados: isso é bloqueado por
permissões de coluna e RLS. Temporadas são mensais (fuso America/Sao_Paulo).

Regras de competição:

- **Academia travada na temporada:** o XP do mês conta para a academia em que
  você estava no início da temporada. Trocar de academia vale a partir da
  próxima temporada; rankings passados não mudam.
- **Academia cadastrada por usuário** nasce "em validação": não pontua e não
  aparece no ranking até 3 pessoas diferentes fazerem check-in nela (o check-in
  que valida já conta XP). Cada pessoa cadastra no máximo 3 academias.
- **Temporada encerrada não muda:** uma academia aprovada depois do fim de
  uma temporada não aparece no ranking daquela temporada.
- **Recorde só em treino válido:** treino curto não vira marca de referência.
- **Privacidade:** cada atleta lê só os próprios dados; de outras pessoas o app
  vê apenas nome, título, academia e XP pelo ranking (sem o id da conta). Coordenadas e criador das
  academias não são expostos.

## Estrutura

```
src/app/            telas (Expo Router)
  sign-in.tsx       login e cadastro
  onboarding.tsx    escolha da academia principal
  (tabs)/           Início (check-in), Treino, Ranking, Perfil
src/lib/            Supabase, auth, localização, OSM, níveis, tema
src/components/     componentes de interface
supabase/           migrations e Edge Functions
```

## Próximos passos (fora do MVP)

- Google Places como fonte adicional de academias
- Desafios (+100 XP), notificações e Realtime no ranking
- Validação de recordes por vídeo/juiz e moderação de academias criadas por usuários
- Instância própria de Nominatim/Overpass para escalar a busca de academias

Dados de mapa © OpenStreetMap contributors (ODbL). Municípios: IBGE.

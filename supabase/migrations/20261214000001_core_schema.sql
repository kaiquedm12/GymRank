-- GymRank - Fase 1 (MVP): schema base
create extension if not exists postgis with schema extensions;

-- Perfis ---------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Atleta' check (char_length(display_name) between 1 and 40),
  title_pref text not null default 'rei' check (title_pref in ('rei', 'rainha')),
  home_gym_id uuid,
  weekly_goal smallint not null default 3 check (weekly_goal between 1 and 7),
  created_at timestamptz not null default now()
);

-- Academias --------------------------------------------------------------
create table public.gyms (
  id uuid primary key default gen_random_uuid(),
  source text not null check (source in ('osm', 'google')),
  external_id text not null,
  name text not null,
  city text,
  state text,
  location extensions.geography(point, 4326) not null,
  created_at timestamptz not null default now(),
  unique (source, external_id)
);
create index gyms_location_idx on public.gyms using gist (location);
create index gyms_city_idx on public.gyms (city, state);

alter table public.profiles
  add constraint profiles_home_gym_fk foreign key (home_gym_id) references public.gyms(id) on delete set null;

create table public.gym_memberships (
  user_id uuid not null references public.profiles(id) on delete cascade,
  gym_id uuid not null references public.gyms(id) on delete cascade,
  is_primary boolean not null default true,
  joined_at timestamptz not null default now(),
  primary key (user_id, gym_id)
);

-- Temporadas (mensais) ----------------------------------------------------
create table public.seasons (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  starts_on date not null unique,
  ends_on date not null,
  check (ends_on >= starts_on)
);

-- Exercícios --------------------------------------------------------------
create table public.exercises (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  muscle_group text not null
);

-- Treinos -----------------------------------------------------------------
create table public.workout_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  gym_id uuid references public.gyms(id) on delete set null,
  title text not null default 'Treino' check (char_length(title) between 1 and 60),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  xp_awarded boolean not null default false
);
create index workout_sessions_user_idx on public.workout_sessions (user_id, started_at desc);

create table public.workout_sets (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.workout_sessions(id) on delete cascade,
  exercise_id uuid not null references public.exercises(id),
  set_number smallint not null check (set_number between 1 and 30),
  weight_kg numeric(5,1) not null check (weight_kg between 0 and 500),
  reps smallint not null check (reps between 1 and 100),
  rpe smallint check (rpe between 1 and 10),
  created_at timestamptz not null default now()
);
create index workout_sets_session_idx on public.workout_sets (session_id);

-- Check-ins ----------------------------------------------------------------
create table public.check_ins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  gym_id uuid not null references public.gyms(id) on delete cascade,
  distance_m integer not null,
  local_day date not null,
  created_at timestamptz not null default now(),
  unique (user_id, local_day)
);

-- Recordes pessoais ----------------------------------------------------------
create table public.personal_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  exercise_id uuid not null references public.exercises(id),
  weight_kg numeric(5,1) not null,
  reps smallint not null,
  session_id uuid references public.workout_sessions(id) on delete set null,
  verified boolean not null default false,
  suspicious boolean not null default false,
  created_at timestamptz not null default now()
);
create index personal_records_user_idx on public.personal_records (user_id, exercise_id, weight_kg desc);

-- XP (histórico auditável; só o backend escreve) -----------------------------
create table public.xp_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  season_id uuid not null references public.seasons(id),
  gym_id uuid references public.gyms(id) on delete set null,
  amount integer not null check (amount <> 0),
  reason text not null check (reason in ('check_in', 'workout', 'weekly_goal', 'personal_record', 'challenge', 'adjustment')),
  ref_key text not null,
  created_at timestamptz not null default now(),
  unique (user_id, reason, ref_key)
);
create index xp_season_idx on public.xp_transactions (season_id, user_id);
create index xp_user_idx on public.xp_transactions (user_id);

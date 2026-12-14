-- GymRank - Fase 1: permissões (RLS) e regras de negócio no backend.
-- Toda pontuação de XP acontece aqui, nunca no app.

-- Permissões base: anon não acessa nada; authenticated só o que for liberado.
revoke all on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

alter table public.profiles enable row level security;
alter table public.gyms enable row level security;
alter table public.gym_memberships enable row level security;
alter table public.seasons enable row level security;
alter table public.exercises enable row level security;
alter table public.workout_sessions enable row level security;
alter table public.workout_sets enable row level security;
alter table public.check_ins enable row level security;
alter table public.personal_records enable row level security;
alter table public.xp_transactions enable row level security;

-- Leitura pública entre atletas logados
grant select on public.profiles, public.gyms, public.gym_memberships, public.seasons,
  public.exercises, public.personal_records to authenticated;
create policy "profiles_read" on public.profiles for select to authenticated using (true);
create policy "gyms_read" on public.gyms for select to authenticated using (true);
create policy "memberships_read" on public.gym_memberships for select to authenticated using (true);
create policy "seasons_read" on public.seasons for select to authenticated using (true);
create policy "exercises_read" on public.exercises for select to authenticated using (true);
create policy "records_read" on public.personal_records for select to authenticated using (true);

-- Perfil: o próprio usuário edita apenas campos não competitivos
grant update (display_name, title_pref, weekly_goal) on public.profiles to authenticated;
create policy "profiles_update_own" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Treinos: duração começa no servidor (started_at default now())
grant select, delete on public.workout_sessions to authenticated;
grant insert (title, gym_id) on public.workout_sessions to authenticated;
grant update (title) on public.workout_sessions to authenticated;
create policy "sessions_select_own" on public.workout_sessions for select to authenticated
  using (user_id = (select auth.uid()));
create policy "sessions_insert_own" on public.workout_sessions for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "sessions_update_open" on public.workout_sessions for update to authenticated
  using (user_id = (select auth.uid()) and finished_at is null)
  with check (user_id = (select auth.uid()));
create policy "sessions_delete_open" on public.workout_sessions for delete to authenticated
  using (user_id = (select auth.uid()) and finished_at is null);

-- Séries: só em treinos próprios e ainda abertos
grant select on public.workout_sets to authenticated;
grant insert (session_id, exercise_id, set_number, weight_kg, reps, rpe) on public.workout_sets to authenticated;
grant update (weight_kg, reps, rpe) on public.workout_sets to authenticated;
grant delete on public.workout_sets to authenticated;
create policy "sets_select_own" on public.workout_sets for select to authenticated
  using (exists (select 1 from public.workout_sessions s where s.id = session_id and s.user_id = (select auth.uid())));
create policy "sets_write_open" on public.workout_sets for insert to authenticated
  with check (exists (select 1 from public.workout_sessions s where s.id = session_id
    and s.user_id = (select auth.uid()) and s.finished_at is null));
create policy "sets_update_open" on public.workout_sets for update to authenticated
  using (exists (select 1 from public.workout_sessions s where s.id = session_id
    and s.user_id = (select auth.uid()) and s.finished_at is null));
create policy "sets_delete_open" on public.workout_sets for delete to authenticated
  using (exists (select 1 from public.workout_sessions s where s.id = session_id
    and s.user_id = (select auth.uid()) and s.finished_at is null));

-- Histórico próprio
grant select on public.check_ins, public.xp_transactions to authenticated;
create policy "checkins_select_own" on public.check_ins for select to authenticated
  using (user_id = (select auth.uid()));
create policy "xp_select_own" on public.xp_transactions for select to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Funções internas
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(nullif(left(new.raw_user_meta_data ->> 'display_name', 40), ''), 'Atleta'));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.local_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'America/Sao_Paulo')::date
$$;

create or replace function public.current_season()
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_start date := date_trunc('month', public.local_today())::date;
  v_id uuid;
  v_months text[] := array['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho',
    'Agosto','Setembro','Outubro','Novembro','Dezembro'];
begin
  select id into v_id from public.seasons where starts_on = v_start;
  if v_id is null then
    insert into public.seasons (name, starts_on, ends_on)
    values (v_months[extract(month from v_start)::int] || ' ' || extract(year from v_start),
            v_start, (v_start + interval '1 month - 1 day')::date)
    on conflict (starts_on) do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.seasons where starts_on = v_start;
    end if;
  end if;
  return v_id;
end $$;

-- Concede XP de forma idempotente. Retorna o XP efetivamente concedido.
create or replace function public.grant_xp(p_user uuid, p_amount int, p_reason text, p_ref text, p_gym uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare v_count int;
begin
  insert into public.xp_transactions (user_id, season_id, gym_id, amount, reason, ref_key)
  values (p_user, public.current_season(), p_gym, p_amount, p_reason, p_ref)
  on conflict (user_id, reason, ref_key) do nothing;
  get diagnostics v_count = row_count;
  return case when v_count > 0 then p_amount else 0 end;
end $$;

revoke execute on function public.grant_xp(uuid, int, text, text, uuid) from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.current_season() from public, anon;

-- ---------------------------------------------------------------------------
-- Funções chamadas pelo app (RPC)
-- ---------------------------------------------------------------------------
create or replace function public.set_home_gym(p_gym_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.gyms where id = p_gym_id) then raise exception 'gym_not_found'; end if;
  update public.gym_memberships set is_primary = false where user_id = v_uid;
  insert into public.gym_memberships (user_id, gym_id, is_primary) values (v_uid, p_gym_id, true)
  on conflict (user_id, gym_id) do update set is_primary = true;
  update public.profiles set home_gym_id = p_gym_id where id = v_uid;
end $$;

-- Check-in: até 150 m da academia, 1 pontuável por dia (+20 XP)
create or replace function public.check_in(p_gym_id uuid, p_lat double precision, p_lng double precision)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_dist int;
  v_day date := public.local_today();
  v_xp int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'invalid_location'; end if;
  select round(extensions.st_distance(g.location,
           extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography))::int
    into v_dist from public.gyms g where g.id = p_gym_id;
  if v_dist is null then raise exception 'gym_not_found'; end if;
  if v_dist > 150 then
    return jsonb_build_object('ok', false, 'reason', 'too_far', 'distance_m', v_dist);
  end if;
  insert into public.check_ins (user_id, gym_id, distance_m, local_day)
  values (v_uid, p_gym_id, v_dist, v_day) on conflict (user_id, local_day) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'already_checked_in');
  end if;
  v_xp := public.grant_xp(v_uid, 20, 'check_in', v_day::text, p_gym_id);
  return jsonb_build_object('ok', true, 'xp', v_xp, 'distance_m', v_dist);
end $$;

-- Finaliza treino, valida e pontua (+30 treino, +50 meta semanal, +25 por recorde)
create or replace function public.finish_workout(p_session_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  s public.workout_sessions;
  v_day date := public.local_today();
  v_week_start date := date_trunc('week', public.local_today())::date;
  v_sets int;
  v_minutes numeric;
  v_valid boolean;
  v_gym uuid;
  v_goal int;
  v_days int;
  v_xp int := 0;
  v_got int;
  v_prs jsonb := '[]'::jsonb;
  v_pr_today int;
  r record;
  v_prev numeric;
  v_susp boolean;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select * into s from public.workout_sessions where id = p_session_id and user_id = v_uid for update;
  if not found then raise exception 'session_not_found'; end if;
  if s.finished_at is not null then raise exception 'already_finished'; end if;

  select count(*) into v_sets from public.workout_sets where session_id = s.id;
  v_minutes := extract(epoch from (now() - s.started_at)) / 60;
  v_valid := v_sets >= 3 and v_minutes >= 10;

  select coalesce(s.gym_id, p.home_gym_id), p.weekly_goal into v_gym, v_goal
    from public.profiles p where p.id = v_uid;

  update public.workout_sessions set finished_at = now(), xp_awarded = v_valid, gym_id = v_gym where id = s.id;

  if v_valid then
    v_got := public.grant_xp(v_uid, 30, 'workout', v_day::text, v_gym);
    v_xp := v_xp + v_got;

    select count(distinct (ws.started_at at time zone 'America/Sao_Paulo')::date) into v_days
      from public.workout_sessions ws
     where ws.user_id = v_uid and ws.xp_awarded
       and (ws.started_at at time zone 'America/Sao_Paulo')::date >= v_week_start;
    if v_days >= v_goal then
      v_xp := v_xp + public.grant_xp(v_uid, 50, 'weekly_goal', v_week_start::text, v_gym);
    end if;
  end if;

  -- Recordes: maior carga por exercício neste treino
  for r in
    select distinct on (exercise_id) exercise_id, weight_kg, reps
      from public.workout_sets where session_id = s.id and weight_kg > 0
     order by exercise_id, weight_kg desc, reps desc
  loop
    select max(weight_kg) into v_prev from public.personal_records
     where user_id = v_uid and exercise_id = r.exercise_id and not suspicious;
    if v_prev is null or r.weight_kg > v_prev then
      -- salto acima de 50% vira suspeito e não pontua
      v_susp := v_prev is not null and r.weight_kg > v_prev * 1.5;
      insert into public.personal_records (user_id, exercise_id, weight_kg, reps, session_id, suspicious)
      values (v_uid, r.exercise_id, r.weight_kg, r.reps, s.id, v_susp);
      v_got := 0;
      if v_prev is not null and not v_susp and v_valid then
        select count(*) into v_pr_today from public.xp_transactions
         where user_id = v_uid and reason = 'personal_record'
           and (created_at at time zone 'America/Sao_Paulo')::date = v_day;
        if v_pr_today < 3 then
          v_got := public.grant_xp(v_uid, 25, 'personal_record', s.id::text || ':' || r.exercise_id::text, v_gym);
        end if;
      end if;
      v_xp := v_xp + v_got;
      v_prs := v_prs || jsonb_build_object('exercise_id', r.exercise_id, 'weight_kg', r.weight_kg,
        'first', v_prev is null, 'suspicious', v_susp, 'xp', v_got);
    end if;
  end loop;

  return jsonb_build_object('valid', v_valid, 'sets', v_sets, 'minutes', round(v_minutes),
    'xp', v_xp, 'records', v_prs);
end $$;

-- Ranking da temporada por academia ou cidade
create or replace function public.leaderboard(p_scope text, p_gym_id uuid default null,
  p_city text default null, p_state text default null, p_season_id uuid default null)
returns table (rank bigint, user_id uuid, display_name text, title_pref text, gym_name text, xp bigint, is_me boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare v_season uuid := coalesce(p_season_id, public.current_season());
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if p_scope not in ('gym', 'city') then raise exception 'invalid_scope'; end if;
  return query
  with pts as (
    select t.user_id, sum(t.amount)::bigint as xp
      from public.xp_transactions t where t.season_id = v_season group by t.user_id
  )
  select rank() over (order by coalesce(pts.xp, 0) desc, p.created_at) as rank,
         p.id, p.display_name, p.title_pref, g.name, coalesce(pts.xp, 0), p.id = auth.uid()
    from public.profiles p
    join public.gyms g on g.id = p.home_gym_id
    left join pts on pts.user_id = p.id
   where (p_scope = 'gym' and p.home_gym_id = p_gym_id)
      or (p_scope = 'city' and g.city = p_city and coalesce(g.state, '') = coalesce(p_state, ''))
   order by 1
   limit 100;
end $$;

-- Resumo da tela inicial
create or replace function public.my_summary()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season uuid := public.current_season();
  v_gym uuid;
  v_rank bigint;
  v_xp bigint;
  v_ahead bigint;
  v_career bigint;
  v_month int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  select home_gym_id into v_gym from public.profiles where id = v_uid;
  select coalesce(sum(amount), 0) into v_career from public.xp_transactions where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_xp from public.xp_transactions where user_id = v_uid and season_id = v_season;
  select count(*) into v_month from public.workout_sessions
   where user_id = v_uid and xp_awarded
     and started_at >= (date_trunc('month', public.local_today()) at time zone 'America/Sao_Paulo');
  if v_gym is not null then
    select l.rank into v_rank from public.leaderboard('gym', v_gym) l where l.is_me;
    select min(l.xp) into v_ahead from public.leaderboard('gym', v_gym) l where l.xp > v_xp;
  end if;
  return jsonb_build_object('season_id', v_season, 'season_xp', v_xp, 'career_xp', v_career,
    'workouts_month', v_month, 'gym_rank', v_rank,
    'xp_to_next', case when v_ahead is null then null else v_ahead - v_xp + 1 end);
end $$;

revoke execute on function public.set_home_gym(uuid) from public, anon;
revoke execute on function public.check_in(uuid, double precision, double precision) from public, anon;
revoke execute on function public.finish_workout(uuid) from public, anon;
revoke execute on function public.leaderboard(text, uuid, text, text, uuid) from public, anon;
revoke execute on function public.my_summary() from public, anon;
revoke execute on function public.local_today() from anon;
grant execute on function public.set_home_gym(uuid), public.check_in(uuid, double precision, double precision),
  public.finish_workout(uuid), public.leaderboard(text, uuid, text, text, uuid), public.my_summary(),
  public.current_season(), public.local_today() to authenticated;

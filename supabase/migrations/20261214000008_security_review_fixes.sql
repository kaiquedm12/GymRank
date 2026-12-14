-- Correções da revisão de segurança do PR #1.
-- Decisões de produto (Tech Lead):
--  * A academia competitiva fica travada por temporada. Trocar de academia
--    vale a partir da próxima temporada; o ranking passado não muda.
--  * Dados de outros atletas só aparecem pelo ranking (nome, título, academia, XP).
--  * Academia cadastrada por usuário nasce "em validação": não pontua check-in
--    e não aparece no ranking até 3 pessoas diferentes fazerem check-in nela
--    (ou aprovação manual no banco).
--  * Recorde só conta em treino válido. "Treino válido" e "XP creditado" passam
--    a ser campos separados.

-- ---------------------------------------------------------------------------
-- Academia: status de validação
-- ---------------------------------------------------------------------------
alter table public.gyms add column status text not null default 'approved'
  check (status in ('approved', 'pending'));
update public.gyms set status = 'pending' where source = 'user';
create index gyms_status_idx on public.gyms (status);

-- ---------------------------------------------------------------------------
-- Privacidade: cada um lê só os próprios dados; academias sem criador/coordenada
-- ---------------------------------------------------------------------------
drop policy "profiles_read" on public.profiles;
create policy "profiles_read_own" on public.profiles for select to authenticated
  using (id = (select auth.uid()));
drop policy "memberships_read" on public.gym_memberships;
create policy "memberships_read_own" on public.gym_memberships for select to authenticated
  using (user_id = (select auth.uid()));
drop policy "records_read" on public.personal_records;
create policy "records_read_own" on public.personal_records for select to authenticated
  using (user_id = (select auth.uid()));
revoke select on public.gyms from authenticated;
grant select (id, name, city, state, source, status) on public.gyms to authenticated;

-- ---------------------------------------------------------------------------
-- Academia competitiva por temporada
-- ---------------------------------------------------------------------------
create table public.season_gyms (
  user_id uuid not null references public.profiles(id) on delete cascade,
  season_id uuid not null references public.seasons(id) on delete cascade,
  gym_id uuid not null references public.gyms(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, season_id)
);
create index season_gyms_season_gym_idx on public.season_gyms (season_id, gym_id);
alter table public.season_gyms enable row level security;
-- Sem permissões para o app: acesso só pelas funções abaixo.

-- Histórico existente: a academia em que o XP foi registrado em cada temporada.
insert into public.season_gyms (user_id, season_id, gym_id)
select distinct on (t.user_id, t.season_id) t.user_id, t.season_id, coalesce(t.gym_id, p.home_gym_id)
  from public.xp_transactions t join public.profiles p on p.id = t.user_id
 where coalesce(t.gym_id, p.home_gym_id) is not null
 order by t.user_id, t.season_id, t.created_at
on conflict do nothing;

-- Retorna a academia competitiva; trava a academia principal só na temporada atual.
create or replace function public.season_gym(p_user uuid, p_season uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_gym uuid;
begin
  select gym_id into v_gym from public.season_gyms where user_id = p_user and season_id = p_season;
  if v_gym is null and p_season = public.current_season() then
    insert into public.season_gyms (user_id, season_id, gym_id)
    select p.id, p_season, p.home_gym_id from public.profiles p
     where p.id = p_user and p.home_gym_id is not null
    on conflict (user_id, season_id) do nothing;
    select gym_id into v_gym from public.season_gyms where user_id = p_user and season_id = p_season;
  end if;
  return v_gym;
end $$;

-- XP sempre atribuído à academia competitiva da temporada (ignora a do app).
create or replace function public.grant_xp(p_user uuid, p_amount int, p_reason text, p_ref text, p_gym uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_count int;
  v_season uuid := public.current_season();
begin
  insert into public.xp_transactions (user_id, season_id, gym_id, amount, reason, ref_key)
  values (p_user, v_season, public.season_gym(p_user, v_season), p_amount, p_reason, p_ref)
  on conflict (user_id, reason, ref_key) do nothing;
  get diagnostics v_count = row_count;
  return case when v_count > 0 then p_amount else 0 end;
end $$;

drop function public.set_home_gym(uuid);
create function public.set_home_gym(p_gym_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season uuid := public.current_season();
  v_locked uuid;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from public.gyms where id = p_gym_id) then raise exception 'gym_not_found'; end if;
  update public.gym_memberships set is_primary = false where user_id = v_uid;
  insert into public.gym_memberships (user_id, gym_id, is_primary) values (v_uid, p_gym_id, true)
  on conflict (user_id, gym_id) do update set is_primary = true;
  update public.profiles set home_gym_id = p_gym_id where id = v_uid;

  insert into public.season_gyms (user_id, season_id, gym_id) values (v_uid, v_season, p_gym_id)
  on conflict (user_id, season_id) do nothing;
  select gym_id into v_locked from public.season_gyms where user_id = v_uid and season_id = v_season;
  return jsonb_build_object('effective', case when v_locked = p_gym_id then 'now' else 'next_season' end);
end $$;

-- ---------------------------------------------------------------------------
-- Check-in: distância sem arredondar e academia em validação não pontua
-- ---------------------------------------------------------------------------
create or replace function public.check_in(p_gym_id uuid, p_lat double precision, p_lng double precision)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_dist double precision;
  v_status text;
  v_day date := public.local_today();
  v_xp int;
  v_people int;
begin
  if v_uid is null then raise exception 'not_authenticated'; end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'invalid_location';
  end if;
  select extensions.st_distance(g.location,
           extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography), g.status
    into v_dist, v_status from public.gyms g where g.id = p_gym_id;
  if v_dist is null then raise exception 'gym_not_found'; end if;
  if v_dist > 150 then
    return jsonb_build_object('ok', false, 'reason', 'too_far', 'distance_m', ceil(v_dist)::int);
  end if;
  insert into public.check_ins (user_id, gym_id, distance_m, local_day)
  values (v_uid, p_gym_id, round(v_dist)::int, v_day) on conflict (user_id, local_day) do nothing;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'already_checked_in');
  end if;

  if v_status = 'pending' then
    select count(distinct user_id) into v_people from public.check_ins where gym_id = p_gym_id;
    if v_people < 3 then
      return jsonb_build_object('ok', true, 'xp', 0, 'pending', true,
        'distance_m', round(v_dist)::int);
    end if;
    -- 3ª pessoa diferente: a academia passa a valer e este check-in já conta XP.
    update public.gyms set status = 'approved' where id = p_gym_id;
  end if;

  v_xp := public.grant_xp(v_uid, 20, 'check_in', v_day::text, p_gym_id);
  return jsonb_build_object('ok', true, 'xp', v_xp, 'distance_m', round(v_dist)::int);
end $$;

-- ---------------------------------------------------------------------------
-- Treino: validade separada do crédito; recordes só de treinos válidos
-- ---------------------------------------------------------------------------
alter table public.workout_sessions add column is_valid boolean not null default false;
update public.workout_sessions set is_valid = xp_awarded;
delete from public.personal_records pr
 using public.workout_sessions ws
 where ws.id = pr.session_id and not ws.is_valid;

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
  v_workout_xp int := 0;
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

  select p.home_gym_id, p.weekly_goal into v_gym, v_goal from public.profiles p where p.id = v_uid;

  update public.workout_sessions set finished_at = now(), is_valid = v_valid, gym_id = v_gym where id = s.id;

  if v_valid then
    v_workout_xp := public.grant_xp(v_uid, 30, 'workout', v_day::text, v_gym);
    v_xp := v_workout_xp;

    select count(distinct (ws.started_at at time zone 'America/Sao_Paulo')::date) into v_days
      from public.workout_sessions ws
     where ws.user_id = v_uid and ws.is_valid
       and (ws.started_at at time zone 'America/Sao_Paulo')::date >= v_week_start;
    if v_days >= v_goal then
      v_xp := v_xp + public.grant_xp(v_uid, 50, 'weekly_goal', v_week_start::text, v_gym);
    end if;

    -- Recordes: maior carga por exercício, comparada só com marcas de treinos válidos
    for r in
      select distinct on (exercise_id) exercise_id, weight_kg, reps
        from public.workout_sets where session_id = s.id and weight_kg > 0
       order by exercise_id, weight_kg desc, reps desc
    loop
      select max(weight_kg) into v_prev from public.personal_records
       where user_id = v_uid and exercise_id = r.exercise_id and not suspicious;
      if v_prev is null or r.weight_kg > v_prev then
        v_susp := v_prev is not null and r.weight_kg > v_prev * 1.5;
        insert into public.personal_records (user_id, exercise_id, weight_kg, reps, session_id, suspicious)
        values (v_uid, r.exercise_id, r.weight_kg, r.reps, s.id, v_susp);
        v_got := 0;
        if v_prev is not null and not v_susp then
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
  end if;

  update public.workout_sessions set xp_awarded = v_xp > 0 where id = s.id;

  return jsonb_build_object('valid', v_valid, 'sets', v_sets, 'minutes', round(v_minutes),
    'xp', v_xp, 'workout_xp', v_workout_xp, 'records', v_prs);
end $$;

-- ---------------------------------------------------------------------------
-- Ranking e resumo pela academia da temporada (só academias aprovadas)
-- ---------------------------------------------------------------------------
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
  select rank() over (order by coalesce(pts.xp, 0) desc, sg.created_at) as rank,
         p.id, p.display_name, p.title_pref, g.name, coalesce(pts.xp, 0), p.id = auth.uid()
    from public.season_gyms sg
    join public.profiles p on p.id = sg.user_id
    join public.gyms g on g.id = sg.gym_id
    left join pts on pts.user_id = sg.user_id
   where sg.season_id = v_season and g.status = 'approved'
     and ((p_scope = 'gym' and sg.gym_id = p_gym_id)
       or (p_scope = 'city' and g.city = p_city and coalesce(g.state, '') = coalesce(p_state, '')))
   order by 1
   limit 100;
end $$;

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
  v_gym := public.season_gym(v_uid, v_season);
  select coalesce(sum(amount), 0) into v_career from public.xp_transactions where user_id = v_uid;
  select coalesce(sum(amount), 0) into v_xp from public.xp_transactions where user_id = v_uid and season_id = v_season;
  select count(*) into v_month from public.workout_sessions
   where user_id = v_uid and is_valid
     and started_at >= (date_trunc('month', public.local_today()) at time zone 'America/Sao_Paulo');
  if v_gym is not null then
    select l.rank into v_rank from public.leaderboard('gym', v_gym) l where l.is_me;
    select min(l.xp) into v_ahead from public.leaderboard('gym', v_gym) l where l.xp > v_xp;
  end if;
  return jsonb_build_object('season_id', v_season, 'season_xp', v_xp, 'career_xp', v_career,
    'workouts_month', v_month, 'gym_rank', v_rank, 'season_gym_id', v_gym,
    'xp_to_next', case when v_ahead is null then null else v_ahead - v_xp + 1 end);
end $$;

-- Busca de academias: sem coordenada/criador, com status
drop function public.gyms_near(double precision, double precision, int);
create function public.gyms_near(p_lat double precision, p_lng double precision, p_radius_m int default 5000)
returns table (id uuid, name text, city text, state text, status text, distance_m int)
language sql stable security definer set search_path = '' as $$
  select g.id, g.name, g.city, g.state, g.status,
         round(extensions.st_distance(g.location, pt.geo))::int as distance_m
    from public.gyms g,
         (select extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography as geo) pt
   where extensions.st_dwithin(g.location, pt.geo, least(greatest(p_radius_m, 100), 10000))
   order by distance_m
   limit 50
$$;

-- Cadastro de academia pelo usuário: checagens e gravação na mesma transação,
-- com trava por criador (só a Edge Function chama, com a chave de serviço).
create function public.create_user_gym(p_user uuid, p_name text, p_lat double precision, p_lng double precision)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_pt extensions.geography;
  v_name text := btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'));
  v_id uuid; v_gname text; v_city text; v_state text; v_status text;
  v_count int;
begin
  if p_user is null then raise exception 'not_authenticated'; end if;
  if char_length(v_name) not between 3 and 80 then return jsonb_build_object('error', 'invalid_name'); end if;
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    return jsonb_build_object('error', 'invalid_location');
  end if;
  v_pt := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  perform pg_advisory_xact_lock(hashtextextended('create_user_gym:' || p_user::text, 0));

  select g.id, g.name, g.city, g.state, g.status into v_id, v_gname, v_city, v_state, v_status
    from public.gyms g where extensions.st_dwithin(g.location, v_pt, 60)
   order by g.location operator(extensions.<->) v_pt limit 1;
  if v_id is not null then
    return jsonb_build_object('existed', true, 'gym', jsonb_build_object('id', v_id, 'name', v_gname,
      'city', v_city, 'state', v_state, 'status', v_status));
  end if;

  select count(*) into v_count from public.gyms where created_by = p_user;
  if v_count >= 3 then return jsonb_build_object('error', 'limit_reached'); end if;

  insert into public.gyms (source, external_id, name, location, created_by, status)
  values ('user', gen_random_uuid()::text, v_name, v_pt, p_user, 'pending')
  returning id, name, city, state, status into v_id, v_gname, v_city, v_state, v_status;
  return jsonb_build_object('existed', false, 'gym', jsonb_build_object('id', v_id, 'name', v_gname,
    'city', v_city, 'state', v_state, 'status', v_status));
end $$;

-- ---------------------------------------------------------------------------
-- Permissões das funções
-- ---------------------------------------------------------------------------
revoke execute on function public.season_gym(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.create_user_gym(uuid, text, double precision, double precision) from public, anon, authenticated;
grant execute on function public.create_user_gym(uuid, text, double precision, double precision) to service_role;
revoke execute on function public.current_season() from public, anon, authenticated;
revoke execute on function public.local_today() from public, anon, authenticated;
revoke execute on function public.set_home_gym(uuid) from public, anon;
revoke execute on function public.gyms_near(double precision, double precision, int) from public, anon;
grant execute on function public.set_home_gym(uuid) to authenticated;
grant execute on function public.gyms_near(double precision, double precision, int) to authenticated, service_role;

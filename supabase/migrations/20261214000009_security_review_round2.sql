-- Segunda rodada da revisão de segurança do PR #1.
-- Decisões de produto (Tech Lead):
--  * Temporada encerrada não muda: uma academia só aparece no ranking das
--    temporadas que terminaram depois da aprovação dela. Se ela for aprovada
--    durante a temporada atual, a temporada atual inteira passa a contar.
--  * O ranking não expõe o identificador da conta de outros atletas.

-- ---------------------------------------------------------------------------
-- Quando a academia passou a valer
-- ---------------------------------------------------------------------------
alter table public.gyms add column approved_at timestamptz;
update public.gyms set approved_at = created_at where status = 'approved';
alter table public.gyms add constraint gyms_approved_at_chk
  check ((status = 'approved') = (approved_at is not null));
alter table public.gyms alter column approved_at set default now();

-- Academia de usuário nasce pendente e sem data de aprovação.
create or replace function public.gyms_pending_defaults()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'pending' then new.approved_at := null; end if;
  return new;
end $$;
create trigger gyms_pending_defaults before insert on public.gyms
  for each row execute function public.gyms_pending_defaults();
revoke execute on function public.gyms_pending_defaults() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Check-in: validação de academia pendente uma de cada vez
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

  -- Academia pendente: trava a linha antes de gravar e contar, para que
  -- check-ins simultâneos sejam processados em fila.
  if v_status = 'pending' then
    select g.status into v_status from public.gyms g where g.id = p_gym_id for update;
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
    update public.gyms set status = 'approved', approved_at = now() where id = p_gym_id;
  end if;

  v_xp := public.grant_xp(v_uid, 20, 'check_in', v_day::text, p_gym_id);
  return jsonb_build_object('ok', true, 'xp', v_xp, 'distance_m', round(v_dist)::int);
end $$;

-- ---------------------------------------------------------------------------
-- Ranking: respeita a data de aprovação e não devolve o id da conta
-- ---------------------------------------------------------------------------
drop function public.leaderboard(text, uuid, text, text, uuid);
create function public.leaderboard(p_scope text, p_gym_id uuid default null,
  p_city text default null, p_state text default null, p_season_id uuid default null)
returns table (rank bigint, entry bigint, display_name text, title_pref text, gym_name text, xp bigint, is_me boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  v_season uuid := coalesce(p_season_id, public.current_season());
  v_end timestamptz;
begin
  if auth.uid() is null then raise exception 'not_authenticated'; end if;
  if p_scope not in ('gym', 'city') then raise exception 'invalid_scope'; end if;
  select ((s.ends_on + 1)::timestamp at time zone 'America/Sao_Paulo') into v_end
    from public.seasons s where s.id = v_season;
  if v_end is null then raise exception 'season_not_found'; end if;
  return query
  with pts as (
    select t.user_id, sum(t.amount)::bigint as xp
      from public.xp_transactions t where t.season_id = v_season group by t.user_id
  )
  select rank() over (order by coalesce(pts.xp, 0) desc, sg.created_at) as rank,
         row_number() over (order by coalesce(pts.xp, 0) desc, sg.created_at) as entry,
         p.display_name, p.title_pref, g.name, coalesce(pts.xp, 0), p.id = auth.uid()
    from public.season_gyms sg
    join public.profiles p on p.id = sg.user_id
    join public.gyms g on g.id = sg.gym_id
    left join pts on pts.user_id = sg.user_id
   where sg.season_id = v_season
     and g.status = 'approved' and g.approved_at < v_end
     and ((p_scope = 'gym' and sg.gym_id = p_gym_id)
       or (p_scope = 'city' and g.city = p_city and coalesce(g.state, '') = coalesce(p_state, '')))
   order by 1, 2
   limit 100;
end $$;
revoke execute on function public.leaderboard(text, uuid, text, text, uuid) from public, anon;
grant execute on function public.leaderboard(text, uuid, text, text, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Cadastro de academia: trava compartilhada (duplicada de 60 m entre pessoas)
-- ---------------------------------------------------------------------------
create or replace function public.create_user_gym(p_user uuid, p_name text, p_lat double precision, p_lng double precision)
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
  -- MVP: um cadastro manual por vez no sistema todo (volume baixo).
  perform pg_advisory_xact_lock(hashtextextended('create_user_gym', 0));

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
revoke execute on function public.create_user_gym(uuid, text, double precision, double precision) from public, anon, authenticated;
grant execute on function public.create_user_gym(uuid, text, double precision, double precision) to service_role;

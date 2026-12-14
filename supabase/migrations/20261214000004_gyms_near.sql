-- Academias próximas de um ponto (raio em metros, máx. 10 km)
create or replace function public.gyms_near(p_lat double precision, p_lng double precision, p_radius_m int default 5000)
returns table (id uuid, name text, city text, state text, distance_m int)
language sql stable security invoker set search_path = '' as $$
  select g.id, g.name, g.city, g.state,
         round(extensions.st_distance(g.location, pt.geo))::int as distance_m
    from public.gyms g,
         (select extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography as geo) pt
   where extensions.st_dwithin(g.location, pt.geo, least(greatest(p_radius_m, 100), 10000))
   order by distance_m
   limit 50
$$;
revoke execute on function public.gyms_near(double precision, double precision, int) from public, anon;
grant execute on function public.gyms_near(double precision, double precision, int) to authenticated, service_role;

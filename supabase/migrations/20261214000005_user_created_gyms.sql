-- Academias cadastradas pelo usuário quando não aparecem no OpenStreetMap
alter table public.gyms drop constraint gyms_source_check;
alter table public.gyms add constraint gyms_source_check check (source in ('osm', 'google', 'user'));
alter table public.gyms add column created_by uuid references public.profiles(id) on delete set null;
create index gyms_created_by_idx on public.gyms (created_by);

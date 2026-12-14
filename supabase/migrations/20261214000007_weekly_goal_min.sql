-- Meta semanal mínima de 3 treinos: com meta 1, um único treino por semana
-- renderia o bônus de +50 XP, o que facilita demais o farm de XP.
update public.profiles set weekly_goal = 3 where weekly_goal < 3;
alter table public.profiles drop constraint if exists profiles_weekly_goal_check;
alter table public.profiles add constraint profiles_weekly_goal_check check (weekly_goal between 3 and 7);

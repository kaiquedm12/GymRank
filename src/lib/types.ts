export type Profile = {
  id: string;
  display_name: string;
  title_pref: 'rei' | 'rainha';
  home_gym_id: string | null;
  weekly_goal: number;
  created_at: string;
};

export type Gym = {
  id: string;
  name: string;
  city: string | null;
  state: string | null;
  status?: 'approved' | 'pending';
  distance_m?: number;
};

export type Exercise = { id: string; name: string; muscle_group: string };

export type WorkoutSet = {
  id: string;
  session_id: string;
  exercise_id: string;
  set_number: number;
  weight_kg: number;
  reps: number;
};

export type Summary = {
  season_id: string;
  season_xp: number;
  career_xp: number;
  workouts_month: number;
  gym_rank: number | null;
  season_gym_id: string | null; // academia que vale nesta temporada
  xp_to_next: number | null;
};

export type LeaderboardRow = {
  rank: number;
  entry: number; // posição na lista; o ranking não expõe o id da conta
  display_name: string;
  title_pref: 'rei' | 'rainha';
  gym_name: string;
  xp: number;
  is_me: boolean;
};

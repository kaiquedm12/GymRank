insert into public.exercises (name, muscle_group) values
  ('Supino reto', 'Peito'), ('Supino inclinado com halteres', 'Peito'), ('Crucifixo', 'Peito'),
  ('Agachamento livre', 'Pernas'), ('Leg press', 'Pernas'), ('Cadeira extensora', 'Pernas'),
  ('Mesa flexora', 'Pernas'), ('Levantamento terra', 'Costas'), ('Puxada frontal', 'Costas'),
  ('Remada curvada', 'Costas'), ('Remada baixa', 'Costas'), ('Desenvolvimento militar', 'Ombros'),
  ('Elevação lateral', 'Ombros'), ('Rosca direta', 'Bíceps'), ('Rosca martelo', 'Bíceps'),
  ('Tríceps na polia', 'Tríceps'), ('Tríceps testa', 'Tríceps'), ('Panturrilha em pé', 'Pernas'),
  ('Stiff', 'Pernas'), ('Barra fixa', 'Costas')
on conflict (name) do nothing;

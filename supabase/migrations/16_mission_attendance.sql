-- Mission attendance is tracked separately from regular Sunday-class
-- attendance (the `attendance` table) so one never distorts the other's
-- counts. Same member base, same name-matching rules, independent log.

CREATE TABLE IF NOT EXISTS mission_attendance (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   UUID REFERENCES members(id) ON DELETE SET NULL,
  member_name TEXT NOT NULL,
  attended_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE mission_attendance ENABLE ROW LEVEL SECURITY;

-- Public: anyone can log mission attendance (same policy shape as `attendance`)
CREATE POLICY "anon_log_mission_attendance" ON mission_attendance
  FOR INSERT WITH CHECK (true);

-- Authenticated admins: full access
CREATE POLICY "admin_all_mission_attendance" ON mission_attendance
  FOR ALL USING (auth.role() = 'authenticated');

CREATE INDEX IF NOT EXISTS idx_mission_attendance_attended_at ON mission_attendance(attended_at);
CREATE INDEX IF NOT EXISTS idx_mission_attendance_member_id ON mission_attendance(member_id);

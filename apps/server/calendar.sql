-- One published calendar for the school's current timetable. Optimistic
-- revisions start at one. The unconfigured calendar has revision zero.
CREATE TABLE IF NOT EXISTS term_calendars (
    school_id bigint PRIMARY KEY REFERENCES schools,
    version bigint NOT NULL CHECK (version > 0),
    calendar jsonb NOT NULL,
    author text NOT NULL REFERENCES accounts,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

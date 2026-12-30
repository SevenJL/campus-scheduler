-- Keep the explicit assignment history independently of the 30 retained plans.
-- A split lesson keeps its original series, even if its generated child ID changes.
CREATE TABLE IF NOT EXISTS teaching_covers (
    id bigserial PRIMARY KEY,
    school_id bigint NOT NULL REFERENCES schools,
    department_id bigint NOT NULL REFERENCES departments,
    series_id text NOT NULL,
    week integer NOT NULL CHECK (week BETWEEN 1 AND 32),
    course text NOT NULL,
    original text NOT NULL,
    teacher text NOT NULL CHECK (teacher <> original),
    assigned_by text NOT NULL REFERENCES accounts,
    assigned_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz,
    closed_by text REFERENCES accounts
);
CREATE UNIQUE INDEX IF NOT EXISTS current_cover ON teaching_covers(department_id,series_id,week)
    WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS covers_school ON teaching_covers(school_id) WHERE closed_at IS NULL;

-- Reversals retain the original snapshot, even after a room/teacher/date change.
CREATE TABLE IF NOT EXISTS cover_settlements (
    id bigserial PRIMARY KEY,
    school_id bigint NOT NULL REFERENCES schools,
    cover_id bigint NOT NULL REFERENCES teaching_covers,
    department_id bigint NOT NULL REFERENCES departments,
    series_id text NOT NULL,
    week integer NOT NULL CHECK (week BETWEEN 1 AND 32),
    term text NOT NULL,
    meeting jsonb NOT NULL,
    minutes_per_hour integer NOT NULL CHECK (minutes_per_hour BETWEEN 1 AND 180),
    rate_cents integer NOT NULL CHECK (rate_cents BETWEEN 0 AND 10000000),
    amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
    settled_by text NOT NULL REFERENCES accounts,
    settled_at timestamptz NOT NULL DEFAULT now(),
    reversed_at timestamptz,
    reversed_by text REFERENCES accounts,
    reason text NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS active_settlement ON cover_settlements(department_id,series_id,week)
    WHERE reversed_at IS NULL;
CREATE INDEX IF NOT EXISTS settlements_school ON cover_settlements(school_id,id DESC);

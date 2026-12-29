-- Executed in one transaction on startup. Advisory lock serializes first-time setup.
SELECT pg_advisory_xact_lock(34271150);
CREATE TABLE IF NOT EXISTS schools (
    id bigserial PRIMARY KEY,
    name text UNIQUE NOT NULL
);
-- Existing v0.4 schools keep independent schedules until a joint plan is confirmed.
ALTER TABLE schools ADD COLUMN IF NOT EXISTS joint_protected boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS departments (
    id bigserial PRIMARY KEY,
    school_id bigint NOT NULL REFERENCES schools,
    name text NOT NULL,
    UNIQUE(school_id, name)
);
CREATE TABLE IF NOT EXISTS accounts (
    username text PRIMARY KEY,
    password_hash bytea NOT NULL,
    role text NOT NULL CHECK(role IN ('admin','editor','viewer')),
    school_id bigint REFERENCES schools,
    CHECK((role='admin') = (school_id IS NULL))
);
CREATE TABLE IF NOT EXISTS sessions (
    digest bytea PRIMARY KEY,
    username text NOT NULL REFERENCES accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS plans (
    id bigserial PRIMARY KEY,
    department_id bigint NOT NULL REFERENCES departments,
    author text NOT NULL REFERENCES accounts,
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    school jsonb NOT NULL,
    assignments jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS department_plans ON plans(department_id, id DESC);
CREATE TABLE IF NOT EXISTS jobs (
    id bigserial PRIMARY KEY,
    department_id bigint NOT NULL REFERENCES departments,
    author text NOT NULL REFERENCES accounts,
    status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','succeeded','failed')),
    base_version bigint,
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    attempt integer NOT NULL DEFAULT 0,
    request jsonb,
    result jsonb,
    error text
);
CREATE INDEX IF NOT EXISTS pending_jobs ON jobs(id) WHERE status IN ('queued','running');
CREATE INDEX IF NOT EXISTS department_jobs ON jobs(department_id, id DESC);
CREATE TABLE IF NOT EXISTS joint_previews (
    id text PRIMARY KEY,
    school_id bigint NOT NULL REFERENCES schools,
    author text NOT NULL REFERENCES accounts,
    versions jsonb NOT NULL,
    placements jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes')
);
CREATE INDEX IF NOT EXISTS joint_previews_school ON joint_previews(school_id,author,expires_at DESC);
CREATE INDEX IF NOT EXISTS joint_previews_expiry ON joint_previews(expires_at);

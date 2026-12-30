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
    role text NOT NULL,
    school_id bigint REFERENCES schools,
    CHECK((role='admin') = (school_id IS NULL))
);
-- A scoped account must name a department at the same school.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS binding text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS department_id bigint;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_role_check;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS account_identity;
CREATE UNIQUE INDEX IF NOT EXISTS department_school ON departments(id,school_id);
DO $account_scope$
BEGIN
    IF NOT EXISTS(SELECT FROM pg_constraint WHERE conrelid='accounts'::regclass AND conname='account_scope') THEN
        ALTER TABLE accounts ADD CONSTRAINT account_scope CHECK (
            (role IN ('admin','editor','viewer') AND binding IS NULL AND department_id IS NULL)
            OR (role IN ('teacher','student') AND binding IS NOT NULL AND btrim(binding)<>'' AND department_id IS NULL)
            OR (role IN ('department','department_viewer') AND department_id IS NOT NULL AND binding IS NULL)
        );
        ALTER TABLE accounts ADD CONSTRAINT department_scope FOREIGN KEY (department_id,school_id)
            REFERENCES departments(id,school_id);
    END IF;
END $account_scope$;
CREATE INDEX IF NOT EXISTS department_accounts ON accounts(department_id,role) WHERE department_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS personal_identity ON accounts(school_id,role,binding) WHERE binding IS NOT NULL;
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
CREATE TABLE IF NOT EXISTS schedule_requests (
    id bigserial PRIMARY KEY,
    school_id bigint NOT NULL REFERENCES schools,
    teacher text NOT NULL,
    author text NOT NULL REFERENCES accounts,
    status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','withdrawn')),
    temporary jsonb NOT NULL,
    baseline jsonb NOT NULL,
    note text NOT NULL DEFAULT '',
    summary text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    reviewed_at timestamptz,
    reviewer text REFERENCES accounts,
    decision_note text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS requests_school ON schedule_requests(school_id,status,id DESC);
CREATE INDEX IF NOT EXISTS requests_author ON schedule_requests(author,id DESC);
CREATE TABLE IF NOT EXISTS notifications (
    id bigserial PRIMARY KEY,
    username text NOT NULL REFERENCES accounts ON DELETE CASCADE,
    title text NOT NULL,
    body text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz
);
CREATE INDEX IF NOT EXISTS inbox_owner ON notifications(username,id DESC);
CREATE TABLE IF NOT EXISTS joint_previews (
    id text PRIMARY KEY,
    school_id bigint NOT NULL REFERENCES schools,
    author text NOT NULL REFERENCES accounts,
    versions jsonb NOT NULL,
    placements jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes')
);
-- Tickets issued before v0.7 only contain placements. They remain usable
-- until their normal expiry and must never replace a department's roster.
ALTER TABLE joint_previews ADD COLUMN IF NOT EXISTS enrollment_changes jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE joint_previews ADD COLUMN IF NOT EXISTS temporary_request jsonb;
ALTER TABLE joint_previews ADD COLUMN IF NOT EXISTS request_id bigint REFERENCES schedule_requests;
CREATE INDEX IF NOT EXISTS joint_previews_school ON joint_previews(school_id,author,expires_at DESC);
CREATE INDEX IF NOT EXISTS joint_previews_expiry ON joint_previews(expires_at);

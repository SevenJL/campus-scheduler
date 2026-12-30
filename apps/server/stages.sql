-- Freeze the route at submission. Disabling the last reviewer must not
-- silently convert an outstanding approval into an exemption.
CREATE TABLE IF NOT EXISTS request_stages (
    request_id bigint NOT NULL REFERENCES schedule_requests ON DELETE CASCADE,
    department_id bigint NOT NULL REFERENCES departments,
    summary text NOT NULL,
    status text NOT NULL CHECK(status IN ('pending','approved','rejected','skipped','cancelled')),
    reviewer text REFERENCES accounts,
    reviewed_at timestamptz,
    decision_note text NOT NULL DEFAULT '',
    PRIMARY KEY (request_id, department_id),
    CHECK ((status IN ('approved','rejected')) = (reviewer IS NOT NULL)),
    CHECK ((status IN ('approved','rejected','cancelled')) = (reviewed_at IS NOT NULL)),
    CHECK (status <> 'rejected' OR btrim(decision_note) <> '')
);
CREATE INDEX IF NOT EXISTS stage_queue ON request_stages(department_id, status, request_id DESC);

-- NULL marks a legacy request made before teaching dates were tracked.
ALTER TABLE schedule_requests ADD COLUMN IF NOT EXISTS teaching_dates text[];

// The migrations live in strings so they survive bundling into the job image.
// Grants are not set here. The bootstrap script sets default privileges for tables the job role
// creates, so a table that a migration makes is readable by the page role.

/** Applied in order, once each. Every step is safe to run on a database made before steps were counted. */
export const migrations: Array<{ version: number; sql: string }> = [
    {
        version: 1,
        sql: `
CREATE TABLE IF NOT EXISTS current_state (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    model jsonb,
    report_run_id bigint,
    last_success_at timestamptz,
    last_error text,
    last_error_at timestamptz
);

INSERT INTO current_state (id) VALUES (true) ON CONFLICT (id) DO NOTHING;
`,
    },
    {
        // Runs now come from pods in the cluster, not from GitHub Actions. The old history is dropped.
        version: 2,
        sql: `
DROP TABLE IF EXISTS runs;

CREATE TABLE runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pod_name text NOT NULL UNIQUE,
    dry_run boolean NOT NULL,
    started_at timestamptz NOT NULL,
    finished_at timestamptz NOT NULL,
    exit_code integer,
    conclusion text NOT NULL CHECK (conclusion IN ('success', 'failure')),
    report jsonb,
    report_error text
);

CREATE INDEX runs_started_at_idx ON runs (started_at DESC);

ALTER TABLE current_state DROP COLUMN IF EXISTS report_run_id;
ALTER TABLE current_state ADD COLUMN report_run_id uuid REFERENCES runs (id) ON DELETE SET NULL;
UPDATE current_state SET model = NULL, last_success_at = NULL, last_error = NULL, last_error_at = NULL;
`,
    },
];

export const migrationTableSql = `
CREATE TABLE IF NOT EXISTS schema_migrations (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);
`;

/** Every job takes this lock while it migrates, so a refresh and an ingest never migrate at once. */
export const MIGRATION_LOCK = 7_310_442;

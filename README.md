# tumogroup-monitor

A private web page that shows the state of Renovate across all repositories, including open pull requests, cooldowns and the next planned run. It is a Next.js app that ships as a Docker image. The same image holds the jobs that feed it.

## How Renovate runs

Renovate runs in Kubernetes. On each schedule a CronJob starts one pod:

1. The init container `token` runs `node job/token.mjs`. It creates a GitHub App installation token and writes it to a file. When that fails it logs a short reason, writes no file and still exits 0, so the run is recorded as failed with exit code 78.
2. The init container `renovate` runs Renovate with that token. It writes `started-at`, `finished-at`, `exit-code` and `report.json` to a shared directory.
3. The main container `ingest` runs `node job/ingest.mjs`. It records the run and, for a real run that succeeded with a valid report, makes that report the current one.

A dry run is recorded but never becomes the current report. A missing exit code, a non-zero exit code, a missing or wrong start or finish time, or a report that fails the checks or is larger than 32 MiB counts as a failed run. Each pod is recorded once, so a second ingest of the same pod changes nothing. The `ingest` job exits with the exit code of Renovate, or 1 when that code is missing, the report was not used, or the run could not be recorded.

The `refresh` CronJob runs `node job/refresh.mjs` every 15 minutes. It builds the page model from the current report and the open pull requests and their checks. The page reads only the database.

The jobs apply their database migrations themselves, in order and one job at a time. The migration that moved the runs to the cluster dropped the run history of the GitHub Actions version.

## Environment variables

The page needs these:

- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`: the OAuth app used for sign-in.
- `NEXTAUTH_SECRET`: the key that signs the session cookie.
- `NEXTAUTH_URL`: the public address of the page. In production it must start with `https://`, or every page except `/health` stays closed.
- `ALLOWED_GITHUB_USER_ID`: the numeric GitHub user ID of the one account that may sign in. If it is missing or not only digits, nobody gets in.
- `DATABASE_URL`: the connection string for a read-only database login.
- `RENOVATE_SCHEDULES`: the Renovate schedules as a JSON array of 5 field cron strings, such as `["30 21-23 * * 0","30 22 * * 1-6"]`. At least one must fall on a Sunday.
- `RENOVATE_TIME_ZONE`: the time zone of the schedules, such as `Europe/Oslo`. If either schedule setting is missing or wrong, the page shows only an error.
- `GRAFANA_URL`: optional. When set, each run in the run history links to its pod logs in Grafana Explore.
- `GRAFANA_LOKI_DATASOURCE_UID`: the UID of the Loki data source for those links.
- `RENOVATE_LOG_NAMESPACE`: the namespace of the Renovate pods, used in the log query.

A run counts for a planned slot by its start time, so a run started by hand counts like a planned one. In the run history a real run belongs to a slot when it starts within 15 minutes after it. A dry run never does.

The refresh job needs these:

- `DATABASE_URL`: the connection string for a read-write database login.
- `GITHUB_APP_ID` and `GITHUB_PRIVATE_KEY`: the GitHub App that reads the repositories.
- `GITHUB_API_URL`: optional, defaults to the public GitHub API.
- `GITHUB_TIMEOUT_MS`: optional, the timeout for each GitHub request.

The token job needs these:

- `RENOVATE_GITHUB_CLIENT_ID` and `RENOVATE_GITHUB_PRIVATE_KEY`: the GitHub App that Renovate acts as.
- `RENOVATE_TOKEN_FILE`: where to write the token. The file is readable by its owner and group only.
- `GITHUB_API_URL` and `GITHUB_TIMEOUT_MS`: optional, as for the refresh job.

The ingest job needs these:

- `DATABASE_URL`: the connection string for a read-write database login.
- `REPORT_DIR`: optional, the directory the Renovate container wrote to. Defaults to `/report`.
- `POD_NAME` and `POD_NAMESPACE`: the pod the run took place in.
- `RENOVATE_DRY_RUN`: `full` for a dry run. Empty or unset means a real run.

## Checks

- `npm test`: unit and component tests.
- `npm run test:db`: store tests against Postgres in Docker.
- `npm run test:e2e`: Playwright checks against the production build and the job bundles, with Postgres in Docker and a fake GitHub. Run `npm run build` and `npm run build:job` first. `PLAYWRIGHT_OUTPUT_DIR` sets where Playwright writes its output, and `E2E_SCREENSHOT_DIR` turns on screenshots.

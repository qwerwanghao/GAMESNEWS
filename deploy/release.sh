#!/usr/bin/env bash
set -euo pipefail
umask 077

# Verifiable single-command release pipeline:
#   CI check -> worktree candidate build (baked GAMESNEWS_RELEASE) -> drain & backup ->
#   detach checkout & .env release stamp -> migrate/seed -> image cutover ->
#   health/image/smoke/MCP verification -> Pages publish & timer restore.

usage() {
  cat <<'EOF'
Usage: deploy/release.sh [commit-sha-or-ref] [--skip-ci-check] [--skip-pages|--stage-only] [--expect-pages-head=SHA]

  --stage-only             Keep live writers and Pages stopped. Verify on a private
                           restore, without running live setup or automatic rollback.
  --expect-pages-head=SHA  Bind the first Pages push to the verified previous SHA
                           and leave the timer paused for public verification.

Environment overrides:
  LIVE_DIR       Live git checkout directory (default: $HOME/apps/gamesnews)
  BACKUP_ROOT    Release backup directory (default: $HOME/apps/gamesnews-backups)
  GITHUB_REPO    GitHub repository for CI check-runs (default: qwerwanghao/GAMESNEWS)
  HEALTH_URL     Health endpoint to verify (default: http://127.0.0.1:3000/api/health)
  SITE_BASE_URL  Base URL for smoke and MCP checks (default: http://127.0.0.1:3000)
  NPM_REGISTRY   npm registry for the candidate image build (default: npm's own; a mirror in mainland China)

Backups are checked for archive readability, including data streams. A restore
into an isolated database and verification of its contents are separate steps.
EOF
}

TARGET_REF=""
SKIP_CI_CHECK=0
SKIP_PAGES=0
STAGE_ONLY=0
stage_db=""
stage_app=""
EXPECTED_PAGES_HEAD=""

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      usage
      exit 0
      ;;
    --skip-ci-check)
      SKIP_CI_CHECK=1
      ;;
    --stage-only)
      STAGE_ONLY=1
      ;;
    --skip-pages)
      SKIP_PAGES=1
      ;;
    --expect-pages-head=*)
      EXPECTED_PAGES_HEAD=${arg#*=}
      if [[ ! $EXPECTED_PAGES_HEAD =~ ^[0-9a-f]{40}$ ]]; then
        printf '%s\n' 'Expected a full Pages commit SHA.' >&2
        exit 2
      fi
      ;;
    -*)
      printf 'Unknown option: %s\n' "$arg" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -n "$TARGET_REF" ]]; then
        printf 'Unexpected extra argument: %s\n' "$arg" >&2
        usage >&2
        exit 2
      fi
      TARGET_REF="$arg"
      ;;
  esac
done
if (( STAGE_ONLY )) && { [[ -n "$EXPECTED_PAGES_HEAD" ]] || (( SKIP_PAGES )); }; then
  printf '%s\n' '--stage-only cannot be combined with Pages options.' >&2
  exit 2
fi
if [[ -n "$EXPECTED_PAGES_HEAD" ]] && (( SKIP_PAGES == 1 )); then
  printf '%s\n' '--expect-pages-head requires the Pages publish step.' >&2
  exit 2
fi

TARGET_REF="${TARGET_REF:-origin/main}"
LIVE_DIR="${LIVE_DIR:-$HOME/apps/gamesnews}"
BACKUP_ROOT="${BACKUP_ROOT:-$HOME/apps/gamesnews-backups}"
GITHUB_REPO="${GITHUB_REPO:-qwerwanghao/GAMESNEWS}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
SITE_BASE_URL="${SITE_BASE_URL:-http://127.0.0.1:3000}"
RELEASE_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)

for cmd in git docker python3 curl flock gzip tar; do
  command -v "$cmd" >/dev/null || { printf 'Missing required command: %s\n' "$cmd" >&2; exit 1; }
done
if (( SKIP_CI_CHECK == 0 )); then
  command -v gh >/dev/null || { printf 'Missing required command for CI check: gh\n' >&2; exit 1; }
fi

git -C "$LIVE_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || {
  printf 'LIVE_DIR is not a git checkout: %s\n' "$LIVE_DIR" >&2
  exit 1
}
LIVE_DIR=$(cd -- "$LIVE_DIR" && pwd -P)
# The script, Compose project, image tags and Pages unit target the same GAMESNEWS instance
# even when an operator invokes it with a different checkout path.
STATE_DIR="$HOME/.local/state/gamesnews"
install -d -m 700 "$STATE_DIR"
exec 8>"$STATE_DIR/release.lock"
flock -n 8 || { printf 'Another GAMESNEWS release is in progress\n' >&2; exit 1; }
EXPECTED_HEAD_FILE="$STATE_DIR/pages-expected-head"
if [[ -e "$EXPECTED_HEAD_FILE" ]]; then
  printf '%s\n' 'A controlled Pages release is awaiting public verification or recovery.' >&2
  exit 1
fi

[[ -f "$LIVE_DIR/.env" ]] || {
  printf 'Missing live .env file: %s/.env\n' "$LIVE_DIR" >&2
  exit 1
}

dirty=$(git -C "$LIVE_DIR" status --porcelain)
if [[ -n "$dirty" ]]; then
  printf 'LIVE_DIR has uncommitted changes; aborting release:\n%s\n' "$dirty" >&2
  exit 1
fi

printf '==> [1/8] Fetching origin and resolving %s\n' "$TARGET_REF"
case "$(git -C "$LIVE_DIR" remote get-url origin)" in
  git@github.com:qwerwanghao/GAMESNEWS.git|ssh://git@github.com/qwerwanghao/GAMESNEWS.git)
    GIT_SSH_COMMAND='ssh -p 443 -o HostName=ssh.github.com -o HostKeyAlias=github.com -o StrictHostKeyChecking=yes -o BatchMode=yes' \
      git -C "$LIVE_DIR" fetch --prune origin
    ;;
  *) git -C "$LIVE_DIR" fetch --prune origin ;;
esac
SHA=$(git -C "$LIVE_DIR" rev-parse --verify "${TARGET_REF}^{commit}")
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { printf 'Invalid commit SHA: %s\n' "$SHA" >&2; exit 1; }
printf 'Target commit: %s\n' "$SHA"

if (( SKIP_CI_CHECK == 0 )); then
  printf '==> [2/8] Verifying GitHub Actions check-runs for %s\n' "$SHA"
  CHECKS_JSON=""
  for attempt in 1 2 3 4; do
    # --paginate: commits with more than one page of check runs are not truncated;
    # decode concatenated JSON pages in Python so gh versions without --slurp (e.g. 2.46) work too.
    if CHECKS_JSON=$(gh api --paginate "repos/${GITHUB_REPO}/commits/${SHA}/check-runs" 2>/dev/null); then
      break
    fi
    if (( attempt == 4 )); then
      printf 'Failed to query GitHub check-runs for %s\n' "$SHA" >&2
      exit 1
    fi
    sleep 2
  done
  python3 - "$SHA" "$CHECKS_JSON" <<'PY'
import json, sys
sha, raw = sys.argv[1], sys.argv[2]
decoder = json.JSONDecoder()
pages = []
idx = 0
length = len(raw)
while idx < length:
    while idx < length and raw[idx].isspace():
        idx += 1
    if idx >= length:
        break
    obj, idx = decoder.raw_decode(raw, idx)
    if isinstance(obj, list):
        pages.extend(obj)
    else:
        pages.append(obj)
runs = [run for page in pages for run in page.get("check_runs") or []]
by_name = {}
for run in runs:
    name = run.get("name")
    if name not in by_name or run.get("id", 0) > by_name[name].get("id", 0):
        by_name[name] = run
missing = [name for name in ("check", "docker") if name not in by_name]
if missing:
    raise SystemExit(f"Missing CI check-runs for {sha}: {missing}")
bad = [
    f"{name}(status={by_name[name].get('status')}, conclusion={by_name[name].get('conclusion')})"
    for name in ("check", "docker")
    if by_name[name].get("status") != "completed" or by_name[name].get("conclusion") != "success"
]
if bad:
    raise SystemExit(f"CI check-runs not green for {sha}: {', '.join(bad)}")
print("CI check-runs passed: check=success, docker=success")
PY
else
  printf '==> [2/8] Skipping CI check-runs (--skip-ci-check)\n'
fi

WT_DIR=$(mktemp -d)
BUILDER_TAG="gamesnews-builder:$SHA"
CANDIDATE_TAG="gamesnews-candidate:$SHA"
ROLLBACK_TAG="gamesnews-app:rollback-pre-$SHA"
PAGES_TIMER_PAUSED=0
PUBLISH_LOCK_HELD=0
PAGES_TIMER_WAS_ENABLED=0
PAGES_TIMER_WAS_ACTIVE=0
CUTOVER_STARTED=0
RELEASE_VERIFIED=0
ROLLBACK_OK=0
MIGRATION_STARTED=0
PAUSED_MARKER="$STATE_DIR/pages-paused"
PAGES_PREVIOUSLY_PAUSED=0
[[ ! -e "$PAUSED_MARKER" ]] || PAGES_PREVIOUSLY_PAUSED=1
ENV_TMP=""
PREV_HEAD=""
BACKUP_DIR=""
compose_profile_args=()
compose_services=(api worker web)

compose() { docker compose -p gamesnews "$@"; }

backup_client() {
  GAMESNEWS_BACKUP_IMAGE="$CANDIDATE_TAG" docker compose -p gamesnews --project-directory "$LIVE_DIR" \
    --env-file "$LIVE_DIR/.env" -f "$BACKUP_DIR/release-compose.yml" run --rm --no-deps -T "$@"
}

database_snapshot() {
  local client=$1 service=$2 include_ledger=$3
  {
    printf '%s\n' "SELECT concat_ws('|', current_database(), (SELECT oid FROM pg_database WHERE datname = current_database()), extract(epoch FROM pg_postmaster_start_time()));"
    if (( include_ledger )); then
      printf '%s\n' "SELECT 'SELECT name FROM schema_migrations ORDER BY name' WHERE to_regclass('schema_migrations') IS NOT NULL" '\gexec'
    fi
  } | "$client" --entrypoint sh "$service" -ec 'exec psql -XAtq -v ON_ERROR_STOP=1 --dbname="$DATABASE_URL"'
}

setup_client() { compose run --rm --no-deps -T "$@"; }

verify_services() {
  local expected_sha=$1 expected_image=$2 health
  for i in $(seq 1 60); do
    if health=$(curl --max-time 3 -fsS "$HEALTH_URL" 2>/dev/null) &&
      python3 - "$expected_sha" "$health" "$expected_image" <<'PY'
import json, subprocess, sys
sha, health_json, image = sys.argv[1:]
health = json.loads(health_json)
if health.get("ok") is not True or health.get("db") != "ok" or health.get("release") != sha:
    raise SystemExit(f"Health does not match {sha}: {health}")
containers = ("gamesnews-api-1", "gamesnews-worker-1", "gamesnews-web-1")
states = json.loads(subprocess.check_output(["docker", "inspect", *containers], text=True))
for container in states:
    state = container["State"]
    health_status = state.get("Health", {}).get("Status", "healthy")
    if container["Image"] != image or not state["Running"] or health_status != "healthy":
        raise SystemExit(f"{container['Name']}: image={container['Image']}, running={state['Running']}, health={health_status}")
print(f"Health and container images verified for {sha}: {image}")
PY
    then
      return 0
    fi
    sleep 2
  done
  printf 'Timed out verifying release %s at %s\n' "$expected_sha" "$HEALTH_URL" >&2
  return 1
}

compare_migrations() {
  docker run --rm --network none --user "$(id -u):$(id -g)" --entrypoint node \
    -v "$BACKUP_DIR:/backup:ro" "$CANDIDATE_TAG" \
    /backup/migration-safety.ts /app /backup/migrations.before /backup/migrations.after 2>&1 |
    tee "$BACKUP_DIR/migrations.rollback-check"
}

check_migration_state() {
  database_snapshot backup_client backup 1 > "$BACKUP_DIR/migrations.after" || return 1
  compare_migrations
}

report_manual_restore() {
  printf 'Automatic rollback paused. Pages stays disabled. Backup: %s\n' "$BACKUP_DIR" >&2
  printf '%s\n' \
    '1. Keep api, worker and web stopped. Consult migrations.before and migrations.after in the backup.' \
    '2. Restore database.dump into an isolated empty database with pg_restore and check the data and schema.' \
    '3. If restoring to production, repoint the configured database roles to the verified restore (or restore the original database during maintenance); restore files.tar.gz to the data volume if needed.' \
    "4. Restore the checkout at $PREV_HEAD, the saved .env/override and the $ROLLBACK_TAG image. Start the prior services and verify /api/health release and smoke." \
    "5. After verifying the recovered site, remove $PAUSED_MARKER and restore gamesnews-pages.timer (docs/deploy.md)." >&2
}

rollback_release() {
  if [[ -z "$BACKUP_DIR" || ! -d "$BACKUP_DIR" ]]; then
    printf 'Rollback needs the release backup, which was not taken yet; repair the site by hand\n' >&2
    return 0
  fi
  # Stop candidate processes before deciding whether the old code may use this database.
  if ! compose stop worker || ! compose stop api web; then
    printf 'Could not stop all services; inspect docker compose ps\n' >&2
    report_manual_restore
    return
  fi
  if (( MIGRATION_STARTED == 1 )) && ! check_migration_state; then
    report_manual_restore
    return
  fi
  printf 'Rolling back to %s using the database and saved release configuration\n' "$PREV_HEAD" >&2
  if ! git -C "$LIVE_DIR" checkout --detach --force --quiet "$PREV_HEAD"; then
    printf 'Rollback could not check out %s\n' "$PREV_HEAD" >&2
    return 0
  fi
  if ! ENV_TMP=$(mktemp "$LIVE_DIR/.env.release.XXXXXX") ||
    ! cp -p "$BACKUP_DIR/.env" "$ENV_TMP" || ! mv -fT -- "$ENV_TMP" "$LIVE_DIR/.env"; then
    printf 'Rollback could not restore .env\n' >&2
    return
  fi
  ENV_TMP=""
  if [[ -f "$BACKUP_DIR/docker-compose.override.yml" ]]; then
    cp -p "$BACKUP_DIR/docker-compose.override.yml" "$LIVE_DIR/docker-compose.override.yml" || return
  fi
  if [[ -n "$PREV_IMAGE" ]] &&
    docker tag "$ROLLBACK_TAG" gamesnews-app:latest &&
    compose "${compose_profile_args[@]}" up -d --no-deps --no-build "${compose_services[@]}" &&
    [[ "$(git -C "$LIVE_DIR" rev-parse HEAD)" == "$PREV_HEAD" ]] &&
    verify_services "$PREV_HEAD" "$PREV_IMAGE"; then
    ROLLBACK_OK=1
    printf 'Rolled back to %s; check %s before releasing again\n' "$PREV_HEAD" "$HEALTH_URL" >&2
  else
    printf 'Previous services could not be verified; Pages stays disabled. Check docker compose ps\n' >&2
  fi
}
cleanup() {
  local status=$? stop_failed=0
  set +e
  if [[ -n "$ENV_TMP" ]]; then
    rm -f -- "$ENV_TMP"
    ENV_TMP=""
  fi
  if [[ -n "$stage_app" ]]; then docker stop "$stage_app" >/dev/null || stop_failed=1; fi
  if [[ -n "$stage_db" ]]; then docker stop "$stage_db" >/dev/null || stop_failed=1; fi
  if (( STAGE_ONLY && CUTOVER_STARTED )); then
    # Never start either generation on a partially verified database.
    compose stop worker || stop_failed=1
    compose stop api web || stop_failed=1
    printf 'Keep writers and Pages paused pending operator checks. Backup: %s\n' "$BACKUP_DIR" >&2
  elif (( CUTOVER_STARTED == 1 && RELEASE_VERIFIED == 0 )); then
    rollback_release
  fi
  if (( RELEASE_VERIFIED == 1 || (ROLLBACK_OK == 1 && PAGES_PREVIOUSLY_PAUSED == 0) )); then
    rm -f -- "$PAUSED_MARKER"
  fi
  if (( PUBLISH_LOCK_HELD == 1 )); then flock -u 9; fi
  if (( PAGES_TIMER_PAUSED == 1 )); then
    if ([[ -n "$EXPECTED_PAGES_HEAD" ]] && (( CUTOVER_STARTED == 1 ))) || (( SKIP_PAGES == 1 && RELEASE_VERIFIED == 1 )); then
      printf '%s\n' 'Pages timer remains paused for post-release steps, public verification, or recovery.'
    elif (( RELEASE_VERIFIED == 1 )); then
      systemctl --user enable --now gamesnews-pages.timer >/dev/null 2>&1 || true
    elif (( PAGES_PREVIOUSLY_PAUSED == 0 && (CUTOVER_STARTED == 0 || ROLLBACK_OK == 1) )); then
      if (( PAGES_TIMER_WAS_ENABLED == 1 )); then
        systemctl --user enable gamesnews-pages.timer >/dev/null 2>&1 || true
      fi
      if (( PAGES_TIMER_WAS_ACTIVE == 1 )); then
        systemctl --user start gamesnews-pages.timer >/dev/null 2>&1 || true
      fi
    fi
  fi
  if [[ -n "$ENV_TMP" ]]; then rm -f -- "$ENV_TMP"; fi
  git -C "$LIVE_DIR" worktree remove --force "$WT_DIR" >/dev/null 2>&1 || true
  git -C "$LIVE_DIR" worktree prune >/dev/null 2>&1 || true
  rm -rf -- "$WT_DIR"
  docker image rm -f "$BUILDER_TAG" >/dev/null 2>&1 || true
  # Returning from an EXIT trap cannot turn a successful script into a failure.
  if (( STAGE_ONLY && CUTOVER_STARTED )); then
    if (( stop_failed )); then
      printf 'Staging cleanup incomplete. Verify all containers are stopped before proceeding.\n' >&2
      if (( status == 0 )); then status=1; fi
    elif (( status == 0 )); then
      printf 'Isolated validation passed for %s. Live setup and startup still pending.\n' "$SHA"
    fi
    exit "$status"
  fi
  return "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf '==> [3/8] Building candidate image %s from clean detached worktree\n' "$CANDIDATE_TAG"
git -C "$LIVE_DIR" worktree add --detach --quiet "$WT_DIR" "$SHA"
registry_args=()
if [[ -n "${NPM_REGISTRY:-}" ]]; then
  registry_args=(--build-arg "NPM_REGISTRY=$NPM_REGISTRY")
fi
docker build --target build --build-arg "GAMESNEWS_RELEASE=$SHA" "${registry_args[@]}" -t "$BUILDER_TAG" "$WT_DIR"
docker build --build-arg "GAMESNEWS_RELEASE=$SHA" "${registry_args[@]}" -t "$CANDIDATE_TAG" "$WT_DIR"
CANDIDATE_ID=$(docker image inspect "$CANDIDATE_TAG" --format '{{.Id}}')
printf 'Candidate image ID: %s\n' "$CANDIDATE_ID"

PAGES_TIMER_INSTALLED=0
if [[ -f "$HOME/.config/systemd/user/gamesnews-pages.timer" ]] ||
  systemctl --user list-unit-files gamesnews-pages.timer --no-legend 2>/dev/null | grep -q "gamesnews-pages.timer"; then
  PAGES_TIMER_INSTALLED=1
fi
if [[ -n "$EXPECTED_PAGES_HEAD" ]] && (( PAGES_TIMER_INSTALLED == 0 )); then
  printf '%s\n' 'The Pages timer must be installed for a controlled release.' >&2
  exit 1
fi

printf '==> [4/8] Pausing Pages timer and draining active publish job\n'
if (( PAGES_TIMER_INSTALLED == 1 )); then
  if systemctl --user is-enabled --quiet gamesnews-pages.timer; then PAGES_TIMER_WAS_ENABLED=1; fi
  if systemctl --user is-active --quiet gamesnews-pages.timer; then PAGES_TIMER_WAS_ACTIVE=1; fi
  PAGES_TIMER_PAUSED=1
  # A reboot must not resume scheduled publication while the replacement is unverified.
  systemctl --user disable --now gamesnews-pages.timer
  for i in $(seq 1 90); do
    state=$(systemctl --user show gamesnews-pages.service -p ActiveState --value)
    if [[ "$state" == "inactive" || "$state" == "failed" ]]; then
      break
    fi
    if (( i == 90 )); then
      printf 'Timed out waiting for gamesnews-pages.service to finish (state=%s)\n' "$state" >&2
      exit 1
    fi
    sleep 10
  done
fi

printf '==> [5/8] Tagging rollback image, draining services, and checking backup archive readability\n'
cd "$LIVE_DIR"
PREV_HEAD=$(git -C "$LIVE_DIR" rev-parse HEAD)
PREV_IMAGE=$(docker inspect gamesnews-api-1 --format '{{.Image}}' 2>/dev/null || true)
if [[ -n "$PREV_IMAGE" ]]; then
  docker tag "$PREV_IMAGE" "$ROLLBACK_TAG"
fi

install -d -m 700 "$BACKUP_ROOT"
BACKUP_ROOT=$(cd -- "$BACKUP_ROOT" && pwd -P)
BACKUP_DIR=$(mktemp -d "$BACKUP_ROOT/$(date -u +%Y-%m-%d)-${SHA:0:7}-$(date -u +%H%M%SZ)-XXXXXX")
printf '%s\n' "$PREV_HEAD" > "$BACKUP_DIR/previous-head.txt"
docker inspect gamesnews-api-1 gamesnews-worker-1 gamesnews-web-1 --format '{{.Name}} {{.Image}}' > "$BACKUP_DIR/previous-images.txt" 2>/dev/null || true
cp -p "$LIVE_DIR/.env" "$BACKUP_DIR/.env"
cp "$RELEASE_ROOT/docker-compose.yml" "$BACKUP_DIR/release-compose.yml"
cp "$RELEASE_ROOT/scripts/migration-safety.ts" "$BACKUP_DIR/migration-safety.ts"
if [[ -f "$LIVE_DIR/docker-compose.override.yml" ]]; then
  cp -p "$LIVE_DIR/docker-compose.override.yml" "$BACKUP_DIR/docker-compose.override.yml"
fi

compose up -d --no-recreate db
for i in $(seq 1 30); do
  if compose exec -T db pg_isready -U gamesnews -d gamesnews >/dev/null 2>&1; then
    break
  fi
  (( i < 30 )) || { printf 'Database did not become ready\n' >&2; exit 1; }
  sleep 2
done

# Retain HTTPS when the operator enabled the profile or the proxy is already running.
if docker inspect gamesnews-caddy-1 --format '{{.State.Running}}' 2>/dev/null | grep -qx true ||
  [[ ",${COMPOSE_PROFILES:-}," == *",https,"* ]]; then
  compose_profile_args=(--profile https)
  compose_services+=(caddy)
fi

exec 9>"$STATE_DIR/pages-publish.lock"
flock -w 900 9
PUBLISH_LOCK_HELD=1
: > "$PAUSED_MARKER"
CUTOVER_STARTED=1
compose stop worker
compose stop api web

database_snapshot backup_client backup 1 > "$BACKUP_DIR/migrations.before"
test -s "$BACKUP_DIR/migrations.before"
if [[ -n "$PREV_IMAGE" ]]; then
  database_snapshot setup_client api 0 > "$BACKUP_DIR/database.previous-runtime"
  if [[ "$(head -n 1 "$BACKUP_DIR/migrations.before")" != "$(cat "$BACKUP_DIR/database.previous-runtime")" ]]; then
    printf 'The previous runtime connection does not match the backup database\n' >&2
    exit 1
  fi
fi
backup_client --entrypoint sh backup -ec 'exec pg_dump -Fc --dbname="$DATABASE_URL"' > "$BACKUP_DIR/database.dump"
test -s "$BACKUP_DIR/database.dump"
restore_args=(--user "$(id -u):$(id -g)" --volume "$BACKUP_DIR:/backup:ro" --entrypoint pg_restore backup)
backup_client "${restore_args[@]}" --list /backup/database.dump > "$BACKUP_DIR/database.list"
test -s "$BACKUP_DIR/database.list"
backup_client "${restore_args[@]}" --file=/dev/null /backup/database.dump

# Stream attachments from the read-only volume. ls failures abort instead of declaring a
# directory empty, and tar failures propagate even when it produced some output.
backup_client --user 0:0 --entrypoint sh backup -ec '
  ls -A /data >/dev/null
  set --
  for d in uploads feedback-screenshots; do
    if [ -e "/data/$d" ] || [ -L "/data/$d" ]; then
      if [ ! -d "/data/$d" ] || [ -L "/data/$d" ]; then
        printf "Unexpected attachment path: /data/%s\n" "$d" >&2
        exit 1
      fi
      entries=$(ls -Ab "/data/$d")
      if [ -n "$entries" ]; then set -- "$@" "$d"; fi
    fi
  done
  if [ "$#" -gt 0 ]; then
    exec tar -czf - -C /data "$@"
  fi
' > "$BACKUP_DIR/files.tar.gz"
if [[ -s "$BACKUP_DIR/files.tar.gz" ]]; then
  gzip -t "$BACKUP_DIR/files.tar.gz"
  tar -tzf "$BACKUP_DIR/files.tar.gz" > "$BACKUP_DIR/files.list"
else
  rm -f -- "$BACKUP_DIR/files.tar.gz"
fi
printf 'Backup archives passed readability checks at %s. An isolated restore is a separate exercise.\n' "$BACKUP_DIR"

printf '==> [6/8] Checking out %s, stamping GAMESNEWS_RELEASE, running setup and cutting over\n' "$SHA"
git -C "$LIVE_DIR" checkout --detach --force --quiet "$SHA"
[[ "$(git -C "$LIVE_DIR" rev-parse HEAD)" == "$SHA" ]]
[[ -z "$(git -C "$LIVE_DIR" status --porcelain)" ]]

ENV_TMP=$(mktemp "$LIVE_DIR/.env.release.XXXXXX")
python3 - "$LIVE_DIR/.env" "$ENV_TMP" "$SHA" <<'PY'
import pathlib, re, stat, sys
env_path, tmp_path = map(pathlib.Path, sys.argv[1:3])
sha = sys.argv[3]
text = env_path.read_text(encoding="utf-8")
lines = text.splitlines(keepends=True)
replaced = False
out = []
for line in lines:
    if re.match(r"^\s*#?\s*(?:export\s+)?GAMESNEWS_RELEASE\s*=", line):
        if not replaced:
            newline = "\n" if line.endswith("\n") else ""
            out.append(f"GAMESNEWS_RELEASE={sha}{newline}")
            replaced = True
    else:
        out.append(line)
if not replaced:
    if out and not out[-1].endswith("\n"):
        out[-1] += "\n"
    out.append(f"GAMESNEWS_RELEASE={sha}\n")
tmp_path.write_text("".join(out), encoding="utf-8")
tmp_path.chmod(stat.S_IMODE(env_path.stat().st_mode))
PY
mv -fT -- "$ENV_TMP" "$LIVE_DIR/.env"
ENV_TMP=""

if (( STAGE_ONLY )); then
  # Only the restored DB and verification processes share this loopback namespace.
  # No production mounts, env files, published ports, worker or external network.
  stage_db=$(docker run --detach --rm --network none --pull=never -e POSTGRES_HOST_AUTH_METHOD=trust \
    -e POSTGRES_DB=stage_test postgres:17)
  for i in $(seq 1 45); do
    if docker exec "$stage_db" pg_isready -h 127.0.0.1 -U postgres -d stage_test >/dev/null; then break; fi
    (( i < 45 )) || exit 1
    sleep 1
  done
  docker exec -i "$stage_db" pg_restore --exit-on-error --no-owner --no-privileges -U postgres -d stage_test < "$BACKUP_DIR/database.dump"
  stage_app=$(docker run --detach --rm --network "container:$stage_db" -e NODE_ENV=development \
    -e DATABASE_URL=postgres://postgres@127.0.0.1/stage_test -e GAMESNEWS_DATA_DIR=/data \
    -e COLLECT_ENABLED=false -e MODEL_CALLS_ENABLED=false -e IMG_PROXY_SIGN_SECRET=isolated-stage-only \
    --entrypoint sh "$CANDIDATE_ID" -ec '
      node scripts/migrate.ts
      node scripts/seed.ts
      node apps/api/src/main.ts &
      NODE_ENV=production exec node apps/web/server.ts
    ')
  for i in $(seq 1 90); do
    if docker exec "$stage_app" node -e '
      fetch("http://127.0.0.1:3000/api/health", { signal: AbortSignal.timeout(3000) })
        .then(r => r.json()).then(h => process.exit(h.ok === true && h.db === "ok" && h.release === process.argv[1] ? 0 : 1))
        .catch(() => process.exit(1))' "$SHA"; then break; fi
    (( i < 90 )) || exit 1
    sleep 1
  done
  docker exec "$stage_app" node scripts/smoke.ts --base http://127.0.0.1:3000
  docker run --rm --network "container:$stage_db" --entrypoint node "$BUILDER_TAG" scripts/mcp-check.ts http://127.0.0.1:3000/api/mcp >/dev/null
  docker tag "$CANDIDATE_ID" gamesnews-app:latest
else
  docker tag "$CANDIDATE_TAG" gamesnews-app:latest
fi
database_snapshot setup_client setup 1 > "$BACKUP_DIR/migrations.setup-target"
if ! cmp -s "$BACKUP_DIR/migrations.before" "$BACKUP_DIR/migrations.setup-target"; then
  printf 'Migration connection does not see the backed-up database and migration ledger\n' >&2
  # A mismatch can also mean that another session changed the live ledger since backup.
  MIGRATION_STARTED=1
  exit 1
fi
database_snapshot setup_client api 0 > "$BACKUP_DIR/database.runtime-target"
if [[ "$(head -n 1 "$BACKUP_DIR/migrations.before")" != "$(cat "$BACKUP_DIR/database.runtime-target")" ]]; then
  printf 'The candidate runtime connection does not match the backup database\n' >&2
  exit 1
fi
if (( STAGE_ONLY )); then exit 0; fi
MIGRATION_STARTED=1
setup_client setup
database_snapshot backup_client backup 1 > "$BACKUP_DIR/migrations.after"
test -s "$BACKUP_DIR/migrations.after"
if compare_migrations; then
  printf 'Schema is compatible with the previous release\n'
else
  printf 'Schema rollback requires operator review if the release fails\n' >&2
fi
compose "${compose_profile_args[@]}" up -d --no-deps --no-build "${compose_services[@]}"

printf '==> [7/8] Verifying /api/health release, container images, smoke and MCP checks\n'
verify_services "$SHA" "$CANDIDATE_ID"

docker run --rm --network host --entrypoint node "$CANDIDATE_TAG" scripts/smoke.ts --base "$SITE_BASE_URL"
docker run --rm --network host --entrypoint node "$BUILDER_TAG" scripts/mcp-check.ts "$SITE_BASE_URL/api/mcp"
RELEASE_VERIFIED=1

# Only a verified release installs the units: a unit loaded from a failed candidate would run the publish
# script from a checkout that was rolled back.
if [[ -d "$HOME/.config/systemd/user" || "$PAGES_TIMER_INSTALLED" -eq 1 ]]; then
  install -d "$HOME/.config/systemd/user"
  python3 - "$LIVE_DIR" "$HOME/.config/systemd/user" <<'PY'
import pathlib, re, sys
live, units = map(pathlib.Path, sys.argv[1:])
unit = "gamesnews-pages.service"
runner = str(live / "deploy/pages/publish.sh")
runner = (runner.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")
          .replace("\r", "\\r").replace("\t", "\\t").replace("%", "%%").replace("$", "$$"))
template = (live / "deploy/pages" / unit).read_text()
rendered, count = re.subn(r"^ExecStart=.*$", lambda _: f'ExecStart=/usr/bin/bash "{runner}"', template, flags=re.M)
if count != 1:
    raise SystemExit(f"Expected one ExecStart in {unit}")
(units / unit).write_text(rendered)
(units / unit).chmod(0o644)
PY
  install -m 644 "$LIVE_DIR/deploy/pages/gamesnews-pages.timer" "$HOME/.config/systemd/user/"
  systemctl --user daemon-reload
fi

# Keep the disk bounded: the three newest candidate and rollback images cover a retry and a rollback.
for pattern in 'gamesnews-candidate:*' 'gamesnews-app:rollback-pre-*'; do
  docker images --filter "reference=$pattern" --format '{{.CreatedAt}} {{.Repository}}:{{.Tag}}' 2>/dev/null |
    sort -r | tail -n +4 | awk '{print $NF}' |
    while read -r image; do
      if [[ -n "$image" ]]; then docker image rm -f "$image" >/dev/null 2>&1 || true; fi
    done || true
done

printf '==> [8/8] Publishing Pages snapshot\n'
if [[ -n "$EXPECTED_PAGES_HEAD" ]]; then
  (set -o noclobber; printf '%s\n' "$EXPECTED_PAGES_HEAD" > "$EXPECTED_HEAD_FILE")
fi
rm -f -- "$PAUSED_MARKER"
flock -u 9
PUBLISH_LOCK_HELD=0
if (( SKIP_PAGES == 0 )); then
  if systemctl --user list-unit-files gamesnews-pages.service --no-legend 2>/dev/null | grep -q "gamesnews-pages.service"; then
    systemctl --user start gamesnews-pages.service
  elif [[ -n "$EXPECTED_PAGES_HEAD" ]]; then
    printf '%s\n' 'The Pages service is missing during the controlled release.' >&2
    exit 1
  else
    printf 'gamesnews-pages.service is not installed; skipping Pages publish\n'
  fi
else
  printf 'Skipping Pages publish (--skip-pages)\n'
fi

if (( SKIP_PAGES == 0 )) && [[ -z "$EXPECTED_PAGES_HEAD" ]] && (( PAGES_TIMER_INSTALLED == 1 )); then
  systemctl --user enable --now gamesnews-pages.timer
  PAGES_TIMER_PAUSED=0
fi

printf 'Release %s completed successfully. Backup: %s\n' "$SHA" "$BACKUP_DIR"

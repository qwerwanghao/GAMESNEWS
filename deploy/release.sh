#!/usr/bin/env bash
set -euo pipefail

# Verifiable single-command release pipeline:
#   CI check -> worktree candidate build (baked AIHOT_RELEASE) -> drain & backup ->
#   detach checkout & .env release stamp -> migrate/seed -> image cutover ->
#   health/image/smoke/MCP verification -> Pages publish & timer restore.

usage() {
  cat <<'EOF'
Usage: deploy/release.sh [commit-sha-or-ref] [--skip-ci-check] [--skip-pages]

Environment overrides:
  LIVE_DIR       Live git checkout directory (default: $HOME/apps/gamehot)
  BACKUP_ROOT    Release backup directory (default: $HOME/apps/gamehot-backups)
  GITHUB_REPO    GitHub repository for CI check-runs (default: qwerwanghao/GAMEHOT)
  HEALTH_URL     Health endpoint to verify (default: http://127.0.0.1:3000/api/health)
  SITE_BASE_URL  Base URL for smoke and MCP checks (default: http://127.0.0.1:3000)
  NPM_REGISTRY   npm registry for the candidate image build (default: npm's own; a mirror in mainland China)
EOF
}

TARGET_REF=""
SKIP_CI_CHECK=0
SKIP_PAGES=0

for arg in "$@"; do
  case "$arg" in
    -h|--help)
      usage
      exit 0
      ;;
    --skip-ci-check)
      SKIP_CI_CHECK=1
      ;;
    --skip-pages)
      SKIP_PAGES=1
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

TARGET_REF="${TARGET_REF:-origin/main}"
LIVE_DIR="${LIVE_DIR:-$HOME/apps/gamehot}"
BACKUP_ROOT="${BACKUP_ROOT:-$HOME/apps/gamehot-backups}"
GITHUB_REPO="${GITHUB_REPO:-qwerwanghao/GAMEHOT}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
SITE_BASE_URL="${SITE_BASE_URL:-http://127.0.0.1:3000}"

for cmd in git docker python3 curl; do
  command -v "$cmd" >/dev/null || { printf 'Missing required command: %s\n' "$cmd" >&2; exit 1; }
done
if (( SKIP_CI_CHECK == 0 )); then
  command -v gh >/dev/null || { printf 'Missing required command for CI check: gh\n' >&2; exit 1; }
fi

git -C "$LIVE_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || {
  printf 'LIVE_DIR is not a git checkout: %s\n' "$LIVE_DIR" >&2
  exit 1
}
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
git -C "$LIVE_DIR" fetch --prune origin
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
BUILDER_TAG="gamehot-builder:$SHA"
CANDIDATE_TAG="gamehot-candidate:$SHA"
ROLLBACK_TAG="gamehot-app:rollback-pre-$SHA"
PAGES_TIMER_PAUSED=0
PAGES_TIMER_WAS_ENABLED=0
PAGES_TIMER_WAS_ACTIVE=0
CUTOVER_STARTED=0
RELEASE_VERIFIED=0
ROLLBACK_OK=0
PREV_HEAD=""
BACKUP_DIR=""
compose_profile_args=()
# A cutover that fails before verification must not leave the site on a half-released image: put the
# previous checkout, .env and image back and start the services again. Every step reports its own failure
# instead of aborting the trap, so the exit status of the failed release is what the caller sees.
rollback_release() {
  if [[ -z "$BACKUP_DIR" || ! -d "$BACKUP_DIR" ]]; then
    printf 'Rollback needs the release backup, which was not taken yet; repair the site by hand\n' >&2
    return 0
  fi
  printf 'Rolling back to %s from %s\n' "$PREV_HEAD" "$BACKUP_DIR" >&2
  if ! git -C "$LIVE_DIR" checkout --detach --force --quiet "$PREV_HEAD"; then
    printf 'Rollback could not check out %s\n' "$PREV_HEAD" >&2
    return 0
  fi
  if [[ -f "$BACKUP_DIR/.env" ]]; then
    cp -p "$BACKUP_DIR/.env" "$LIVE_DIR/.env"
  fi
  if [[ -f "$BACKUP_DIR/docker-compose.override.yml" ]]; then
    cp -p "$BACKUP_DIR/docker-compose.override.yml" "$LIVE_DIR/docker-compose.override.yml"
  fi
  if docker image inspect "$ROLLBACK_TAG" >/dev/null 2>&1; then
    docker tag "$ROLLBACK_TAG" gamehot-app:latest
  fi
  if docker compose up -d --remove-orphans ${compose_profile_args[@]+"${compose_profile_args[@]}"}; then
    ROLLBACK_OK=1
    printf 'Rolled back to %s; check %s before releasing again\n' "$PREV_HEAD" "$HEALTH_URL" >&2
  else
    printf 'Rollback started the previous image but the services did not come up; check docker compose ps\n' >&2
  fi
}
cleanup() {
  if (( CUTOVER_STARTED == 1 && RELEASE_VERIFIED == 0 )); then
    rollback_release
  fi
  if (( PAGES_TIMER_PAUSED == 1 )); then
    if (( RELEASE_VERIFIED == 1 )); then
      systemctl --user enable --now gamehot-pages.timer >/dev/null 2>&1 || true
    elif (( CUTOVER_STARTED == 0 || ROLLBACK_OK == 1 )); then
      if (( PAGES_TIMER_WAS_ENABLED == 1 )); then
        systemctl --user enable gamehot-pages.timer >/dev/null 2>&1 || true
      fi
      if (( PAGES_TIMER_WAS_ACTIVE == 1 )); then
        systemctl --user start gamehot-pages.timer >/dev/null 2>&1 || true
      fi
    fi
  fi
  git -C "$LIVE_DIR" worktree remove --force "$WT_DIR" >/dev/null 2>&1 || true
  git -C "$LIVE_DIR" worktree prune >/dev/null 2>&1 || true
  rm -rf -- "$WT_DIR"
  docker image rm -f "$BUILDER_TAG" >/dev/null 2>&1 || true
}
trap cleanup EXIT

printf '==> [3/8] Building candidate image %s from clean detached worktree\n' "$CANDIDATE_TAG"
git -C "$LIVE_DIR" worktree add --detach --quiet "$WT_DIR" "$SHA"
registry_args=()
if [[ -n "${NPM_REGISTRY:-}" ]]; then
  registry_args=(--build-arg "NPM_REGISTRY=$NPM_REGISTRY")
fi
docker build --target build --build-arg "AIHOT_RELEASE=$SHA" "${registry_args[@]}" -t "$BUILDER_TAG" "$WT_DIR"
docker build --build-arg "AIHOT_RELEASE=$SHA" "${registry_args[@]}" -t "$CANDIDATE_TAG" "$WT_DIR"
CANDIDATE_ID=$(docker image inspect "$CANDIDATE_TAG" --format '{{.Id}}')
printf 'Candidate image ID: %s\n' "$CANDIDATE_ID"

PAGES_TIMER_INSTALLED=0
if [[ -f "$HOME/.config/systemd/user/gamehot-pages.timer" ]] ||
  systemctl --user list-unit-files gamehot-pages.timer --no-legend 2>/dev/null | grep -q "gamehot-pages.timer"; then
  PAGES_TIMER_INSTALLED=1
fi

printf '==> [4/8] Pausing Pages timer and draining active publish job\n'
if (( PAGES_TIMER_INSTALLED == 1 )); then
  if systemctl --user is-enabled --quiet gamehot-pages.timer; then PAGES_TIMER_WAS_ENABLED=1; fi
  if systemctl --user is-active --quiet gamehot-pages.timer; then PAGES_TIMER_WAS_ACTIVE=1; fi
  PAGES_TIMER_PAUSED=1
  # A reboot must not resume scheduled publication while the replacement is unverified.
  systemctl --user disable --now gamehot-pages.timer
  for i in $(seq 1 90); do
    state=$(systemctl --user show gamehot-pages.service -p ActiveState --value)
    if [[ "$state" == "inactive" || "$state" == "failed" ]]; then
      break
    fi
    if (( i == 90 )); then
      printf 'Timed out waiting for gamehot-pages.service to finish (state=%s)\n' "$state" >&2
      exit 1
    fi
    sleep 10
  done
fi

printf '==> [5/8] Tagging rollback image, draining services, and taking verified backup\n'
cd "$LIVE_DIR"
PREV_HEAD=$(git -C "$LIVE_DIR" rev-parse HEAD)
PREV_IMAGE=$(docker inspect gamehot-api-1 --format '{{.Image}}' 2>/dev/null || true)
if [[ -n "$PREV_IMAGE" ]]; then
  docker tag "$PREV_IMAGE" "$ROLLBACK_TAG"
fi

BACKUP_DIR="$BACKUP_ROOT/$(date -u +%Y-%m-%d)-${SHA:0:7}-$(date -u +%H%M%SZ)"
install -d -m 700 "$BACKUP_DIR"
printf '%s\n' "$PREV_HEAD" > "$BACKUP_DIR/previous-head.txt"
docker inspect gamehot-api-1 gamehot-worker-1 gamehot-web-1 --format '{{.Name}} {{.Image}}' > "$BACKUP_DIR/previous-images.txt" 2>/dev/null || true
cp -p "$LIVE_DIR/.env" "$BACKUP_DIR/.env"
if [[ -f "$LIVE_DIR/docker-compose.override.yml" ]]; then
  cp -p "$LIVE_DIR/docker-compose.override.yml" "$BACKUP_DIR/docker-compose.override.yml"
fi

docker compose up -d db
for i in $(seq 1 30); do
  if docker compose exec -T db pg_isready -U aihot -d aihot >/dev/null 2>&1; then
    break
  fi
  (( i < 30 )) || { printf 'Database did not become ready\n' >&2; exit 1; }
  sleep 2
done

# `up --remove-orphans` removes a container of a disabled profile, which would take the HTTPS proxy
# down with the old release. The profile is parsed from the operator's environment or from Caddy itself.
if docker inspect gamehot-caddy-1 --format '{{.State.Running}}' 2>/dev/null | grep -qx true ||
  [[ ",${COMPOSE_PROFILES:-}," == *",https,"* ]]; then
  compose_profile_args=(--profile https)
fi

CUTOVER_STARTED=1
docker compose stop worker
docker compose stop api web

docker compose exec -T db pg_dump -U aihot -d aihot -Fc > "$BACKUP_DIR/database.dump"
test -s "$BACKUP_DIR/database.dump"
# The backup directory belongs to the operator's user, and the image runs as node (1000): read and write
# it as the host user so a server whose operator is not uid 1000 does not hit Permission denied.
docker compose run --rm --no-deps -T --user "$(id -u):$(id -g)" --entrypoint pg_restore -v "$BACKUP_DIR:/backup:ro" setup --list /backup/database.dump > "$BACKUP_DIR/database.list"
test -s "$BACKUP_DIR/database.list"

docker run --rm --network none --user "$(id -u):$(id -g)" --entrypoint sh -v gamehot_data:/data:ro -v "$BACKUP_DIR:/backup" "$CANDIDATE_TAG" -c '
  dirs=""
  for d in uploads feedback-screenshots; do
    if [ -d "/data/$d" ] && [ -n "$(ls -A "/data/$d" 2>/dev/null)" ]; then
      dirs="$dirs $d"
    fi
  done
  if [ -n "$dirs" ]; then
    tar -czf /backup/files.tar.gz -C /data $dirs
  fi
'
printf 'Backup verified at %s\n' "$BACKUP_DIR"

printf '==> [6/8] Checking out %s, stamping AIHOT_RELEASE, running setup and cutting over\n' "$SHA"
git -C "$LIVE_DIR" checkout --detach --force --quiet "$SHA"
[[ "$(git -C "$LIVE_DIR" rev-parse HEAD)" == "$SHA" ]]
[[ -z "$(git -C "$LIVE_DIR" status --porcelain)" ]]

python3 - "$LIVE_DIR/.env" "$SHA" <<'PY'
import os, pathlib, re, stat, sys
env_path = pathlib.Path(sys.argv[1])
sha = sys.argv[2]
text = env_path.read_text(encoding="utf-8")
lines = text.splitlines(keepends=True)
replaced = False
out = []
for line in lines:
    if re.match(r"^\s*#?\s*AIHOT_RELEASE=", line):
        if not replaced:
            newline = "\n" if line.endswith("\n") else ""
            out.append(f"AIHOT_RELEASE={sha}{newline}")
            replaced = True
    else:
        out.append(line)
if not replaced:
    if out and not out[-1].endswith("\n"):
        out[-1] += "\n"
    out.append(f"AIHOT_RELEASE={sha}\n")
tmp_path = env_path.with_name(".env.release.tmp")
fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as fh:
    fh.writelines(out)
os.chmod(tmp_path, stat.S_IMODE(env_path.stat().st_mode))
os.replace(tmp_path, env_path)
PY

docker tag "$CANDIDATE_TAG" gamehot-app:latest
docker compose run --rm setup
docker compose up -d --remove-orphans ${compose_profile_args[@]+"${compose_profile_args[@]}"}

printf '==> [7/8] Verifying /api/health release, container images, smoke and MCP checks\n'
HEALTH_JSON=""
for i in $(seq 1 60); do
  if HEALTH_JSON=$(curl -fsS "$HEALTH_URL" 2>/dev/null); then
    break
  fi
  (( i < 60 )) || { printf 'Health check timed out at %s\n' "$HEALTH_URL" >&2; exit 1; }
  sleep 2
done

python3 - "$SHA" "$HEALTH_JSON" "$CANDIDATE_ID" <<'PY'
import json, subprocess, sys
sha, health_raw, expected_id = sys.argv[1], sys.argv[2], sys.argv[3]
health = json.loads(health_raw)
print("Health:", json.dumps(health))
assert health.get("ok") is True, health
assert health.get("db") == "ok", health
assert health.get("release") == sha, (health.get("release"), sha)
for container in ("gamehot-api-1", "gamehot-worker-1", "gamehot-web-1"):
    actual = subprocess.check_output(["docker", "inspect", container, "--format", "{{.Image}}"], text=True).strip()
    assert actual == expected_id, (container, actual, expected_id)
    running = subprocess.check_output(["docker", "inspect", container, "--format", "{{.State.Running}}"], text=True).strip()
    assert running == "true", (container, running)
print("Container images and running states match candidate:", expected_id)
PY

docker run --rm --network host --entrypoint node "$CANDIDATE_TAG" scripts/smoke.ts --base "$SITE_BASE_URL"
docker run --rm --network host --entrypoint node "$BUILDER_TAG" scripts/mcp-check.ts "$SITE_BASE_URL/api/mcp"
RELEASE_VERIFIED=1

# Only a verified release installs the units: a unit loaded from a failed candidate would run the publish
# script from a checkout that was rolled back.
if [[ -d "$HOME/.config/systemd/user" || "$PAGES_TIMER_INSTALLED" -eq 1 ]]; then
  install -d "$HOME/.config/systemd/user"
  install -m 644 "$LIVE_DIR/deploy/pages/gamehot-pages.service" "$LIVE_DIR/deploy/pages/gamehot-pages.timer" "$HOME/.config/systemd/user/"
  systemctl --user daemon-reload
fi

# Keep the disk bounded: the three newest candidate and rollback images cover a retry and a rollback.
for pattern in 'gamehot-candidate:*' 'gamehot-app:rollback-pre-*'; do
  docker images --filter "reference=$pattern" --format '{{.CreatedAt}} {{.Repository}}:{{.Tag}}' 2>/dev/null |
    sort -r | tail -n +4 | awk '{print $NF}' |
    while read -r image; do
      if [[ -n "$image" ]]; then docker image rm -f "$image" >/dev/null 2>&1 || true; fi
    done || true
done

printf '==> [8/8] Publishing Pages snapshot and restoring timer\n'
if (( SKIP_PAGES == 0 )); then
  if systemctl --user list-unit-files gamehot-pages.service --no-legend 2>/dev/null | grep -q "gamehot-pages.service"; then
    systemctl --user start gamehot-pages.service
  else
    printf 'gamehot-pages.service is not installed; skipping Pages publish\n'
  fi
else
  printf 'Skipping Pages publish (--skip-pages)\n'
fi

if (( PAGES_TIMER_INSTALLED == 1 )); then
  systemctl --user enable --now gamehot-pages.timer
  PAGES_TIMER_PAUSED=0
fi

printf 'Release %s completed successfully. Backup: %s\n' "$SHA" "$BACKUP_DIR"

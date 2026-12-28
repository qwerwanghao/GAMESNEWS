#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${GAMESNEWS_PAGES_REPO:?Set the Pages output repository as OWNER/NAME}"
: "${GAMESNEWS_PAGES_URL:?Set the project Pages URL}"
: "${GAMESNEWS_PAGES_KEY:?Set the path to the repository deploy key}"
: "${GAMESNEWS_PAGES_KNOWN_HOSTS:?Set the path to the verified GitHub SSH host key}"
: "${GAMESNEWS_PAGES_AUTHOR_EMAIL:?Set a verified GitHub commit email}"

if [[ ! $GAMESNEWS_PAGES_REPO =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$ ]]; then
  printf '%s\n' 'Invalid Pages repository name' >&2
  exit 1
fi

command -v python3 >/dev/null || { printf '%s\n' 'python3 is required for Pages publication' >&2; exit 1; }
expected_cname=$(python3 -c '
import ipaddress, re, sys
from urllib.parse import urlsplit

raw_url, raw_cname = sys.argv[1], sys.argv[2]
if any(c.isspace() for c in raw_url):
    sys.exit("GAMESNEWS_PAGES_URL must not contain whitespace")
parsed = urlsplit(raw_url)
if parsed.scheme != "https" or parsed.username is not None or parsed.password is not None or parsed.query or parsed.fragment or "?" in raw_url or "#" in raw_url or not parsed.hostname:
    sys.exit("GAMESNEWS_PAGES_URL must be an HTTPS URL without credentials, query, or fragment")
is_root = parsed.path in ("", "/")
url_host = parsed.hostname.lower()

def normalize_domain(raw: str) -> str:
    if not raw or any(c.isspace() for c in raw):
        raise ValueError(f"Invalid GAMESNEWS_PAGES_CNAME {raw!r}: whitespace and newlines are not allowed")
    if "://" in raw or "/" in raw or ":" in raw or "@" in raw:
        raise ValueError(f"Invalid GAMESNEWS_PAGES_CNAME {raw!r}: must be a bare hostname")
    host = raw.lower()
    if len(host) > 253 or not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+", host):
        raise ValueError(f"Invalid GAMESNEWS_PAGES_CNAME {raw!r}: invalid DNS hostname")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        pass
    else:
        raise ValueError(f"Invalid GAMESNEWS_PAGES_CNAME {raw!r}: IP addresses are not allowed")
    if host == "localhost" or host.endswith(".localhost"):
        raise ValueError(f"Invalid GAMESNEWS_PAGES_CNAME {raw!r}: localhost is not allowed")
    if host == "github.io" or host.endswith(".github.io"):
        raise ValueError(f"Invalid GAMESNEWS_PAGES_CNAME {raw!r}: github.io hosts do not use CNAME")
    return host

if raw_cname:
    try:
        cname = normalize_domain(raw_cname)
    except ValueError as err:
        sys.exit(str(err))
    if not is_root:
        sys.exit(f"GAMESNEWS_PAGES_CNAME {cname!r} cannot be used with non-root path {parsed.path!r}")
    if parsed.port is not None or url_host != cname:
        sys.exit(f"GAMESNEWS_PAGES_CNAME {cname!r} must match GAMESNEWS_PAGES_URL host {url_host!r}")
    print(cname)
elif is_root and parsed.port is None:
    try:
        print(normalize_domain(url_host))
    except ValueError:
        print("")
else:
    print("")
' "$GAMESNEWS_PAGES_URL" "${GAMESNEWS_PAGES_CNAME:-}")

verify_cname_invariant() {
  local allow_create=${1:-0}
  local cname_file="$scratch/site/CNAME"
  if [[ -L "$cname_file" ]]; then
    printf '%s\n' 'Refusing symlink CNAME in Pages snapshot.' >&2
    exit 1
  fi
  if [[ -n "$expected_cname" ]]; then
    if [[ -e "$cname_file" ]]; then
      if [[ ! -f "$cname_file" ]]; then
        printf '%s\n' 'CNAME in Pages snapshot must be a regular file.' >&2
        exit 1
      fi
      python3 -c '
import sys
from pathlib import Path
p = Path(sys.argv[1])
exp = (sys.argv[2] + "\n").encode("ascii")
data = p.read_bytes()
if data != exp:
    sys.exit(f"Invalid CNAME file content: expected {exp!r}, got {data!r}")
' "$cname_file" "$expected_cname"
    elif [[ "$allow_create" == "1" ]]; then
      printf '%s\n' "$expected_cname" > "$cname_file"
    else
      printf '%s\n' 'CNAME disappeared during Pages retention.' >&2
      exit 1
    fi
  elif [[ -e "$cname_file" ]]; then
    printf '%s\n' 'Unexpected CNAME file present for non-custom-domain Pages publish.' >&2
    exit 1
  fi
}

project=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
# The timer and a manual run must never publish at the same time: both would clone, replace and push the
# same branch. The second run leaves the work to the first one.
command -v flock >/dev/null || { printf '%s\n' 'flock from util-linux is required to serialise Pages publishes' >&2; exit 1; }
state_dir="$HOME/.local/state/gamesnews"
install -d -m 700 "$state_dir"
exec 9>"$state_dir/pages-publish.lock"
if ! flock -n 9; then
  if [[ -e "$state_dir/pages-expected-head" ]]; then
    printf '%s\n' 'Another Pages publish holds the lock during a controlled release.' >&2
    exit 1
  fi
  printf '%s\n' 'Another Pages publish is already running; leaving the snapshot to it.' >&2
  exit 0
fi
if [[ -e "$state_dir/pages-paused" ]]; then
  printf '%s\n' 'Pages publication is paused until the GAMESNEWS release or recovery is verified.' >&2
  exit 1
fi
expected_head=
if [[ -e "$state_dir/pages-expected-head" ]]; then
  expected_head=$(cat "$state_dir/pages-expected-head")
  if [[ ! $expected_head =~ ^[0-9a-f]{40}$ ]]; then
    printf '%s\n' 'Invalid expected Pages head for the controlled release.' >&2
    exit 1
  fi
fi

# Use the publisher's filesystem by default so a large snapshot cannot exhaust the OS tmpfs.
scratch=$(mktemp -d "${TMPDIR:-$state_dir}/gamesnews-pages.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/site"
mib=1024
site_limit=$((700 * mib))
pack_limit=$((800 * mib))
# Checkout + new tree + Git pack, with room for Git metadata and copies.
require_space() {
  local directory=$1 required=$2 phase=$3 available
  available=$(df -Pk -- "$directory" | awk 'NR == 2 { print $4 }')
  if [[ ! $available =~ ^[0-9]+$ ]] || (( available < required )); then
    printf '%s\n' "Pages $phase disk gate: need ${required} KiB, available ${available:-unknown} KiB." >&2
    exit 1
  fi
  printf '%s\n' "Pages disk $phase: ${available} KiB free, ${required} KiB required."
}
require_space "$scratch" "$((2 * site_limit + 128 * mib))" preflight

ssh_options=(
  ssh -F /dev/null -p 443 -o HostName=ssh.github.com -o HostKeyAlias=github.com
  -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=30
  -o ConnectionAttempts=3 -o ServerAliveInterval=30 -o ServerAliveCountMax=4
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$GAMESNEWS_PAGES_KNOWN_HOSTS"
  -i "$GAMESNEWS_PAGES_KEY"
)
printf -v GIT_SSH_COMMAND '%q ' "${ssh_options[@]}"
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_COUNT GIT_CONFIG_PARAMETERS GIT_TEMPLATE_DIR
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_SSH_COMMAND GIT_TERMINAL_PROMPT=0
remote="ssh://git@github.com/$GAMESNEWS_PAGES_REPO.git"
checkout="$scratch/checkout"
# Retry one interrupted transport, never an authentication, policy or lease rejection.
pages_git_transfer() {
  local phase=$1 log="$scratch/git-transfer.log" current
  shift
  if LC_ALL=C git "$@" 2>"$log"; then
    cat "$log" >&2
    return 0
  fi
  cat "$log" >&2
  grep -Eqi 'Temporary failure in name resolution|early EOF|unexpected disconnect|remote end hung up|connection (closed|reset|timed out)|broken pipe' "$log" || return 1
  printf 'Pages %s transport interrupted, checking before one retry.\n' "$phase" >&2
  sleep 2
  if [[ $phase == push ]]; then
    # The remote may have committed before SSH lost the reply. Never change the original lease.
    current=$(git -C "$checkout" ls-remote --exit-code origin refs/heads/main) || return 1
    current=${current%%[[:space:]]*}
    if [[ $current == "$next" ]]; then return 0; fi
    [[ $current == "$old_head" ]] || { echo 'Pages head changed, refusing to retry push.' >&2; return 1; }
  elif [[ $phase == clone && -d "$checkout" ]]; then
    rm -rf -- "$scratch/checkout"
  fi
  git "$@"
}
pages_git_transfer clone clone --quiet --template= --filter=blob:none --no-checkout --single-branch --branch main "$remote" "$checkout"
old_head=$(git -C "$checkout" rev-parse HEAD)
if [[ -n "$expected_head" && "$old_head" != "$expected_head" ]]; then
  printf 'Pages head mismatch: expected %s, read %s. No snapshot was pushed.\n' "$expected_head" "$old_head" >&2
  exit 1
fi
pages_git_transfer checkout -C "$checkout" checkout --quiet HEAD
old_tree=$(git -C "$checkout" rev-parse 'HEAD^{tree}')
old_kib=$(du -sk --exclude=.git "$checkout" | awk '{print $1}')
require_space "$scratch" "$((site_limit + old_kib + 128 * mib))" before-export

# The exporter and the bundles it reads come from the verified release image, never from the checkout this
# script happens to live in. The previous snapshot is mounted read-only so export-pages.ts can read
# .pages-asset-history.json for media retention hysteresis.
runtime_args=(
  --rm --read-only --cap-drop ALL --security-opt no-new-privileges
  --env MEDIA_BASE_URL
  --env INDEXNOW_KEY
  --env BAIDU_SITE_VERIFICATION
  --env BING_SITE_VERIFICATION
  --env GOOGLE_SITE_VERIFICATION
  --env CF_WEB_ANALYTICS_TOKEN
  --network gamesnews_default --user "$(id -u):$(id -g)" --workdir /app
  --mount "type=bind,source=$scratch/site,target=/snapshot"
  --mount "type=bind,source=$checkout,target=/previous,readonly"
)
export_args=(--source http://web:3000 --url "$GAMESNEWS_PAGES_URL" --output /snapshot --previous /previous)
external_media=0
if [[ -n "${MEDIA_BASE_URL:-}" && -n "${PAGES_MEDIA_STORE_BUCKET:-}" ]]; then
  external_media=1
  mkdir "$scratch/external-media"
  install -d -m 700 "$state_dir/media-sync"
  runtime_args+=(--mount "type=bind,source=$scratch/external-media,target=/external-media")
  export_args+=(--external-media-dir /external-media)
fi
if [[ -n "$expected_cname" ]]; then
  export_args+=(--cname "$expected_cname")
fi
docker run "${runtime_args[@]}" gamesnews-app node scripts/export-pages.ts "${export_args[@]}"
test -s "$scratch/site/index.html"
if (( external_media == 1 )); then
  sync_args=(
    --rm --read-only --cap-drop ALL --security-opt no-new-privileges
    --env PAGES_MEDIA_STORE_SECRET_ID
    --env PAGES_MEDIA_STORE_SECRET_KEY
    --env PAGES_MEDIA_STORE_BUCKET
    --env PAGES_MEDIA_STORE_REGION
    --env PAGES_MEDIA_STORE_DOMAIN
    --env PAGES_MEDIA_STORE_PATH_STYLE
    --env PAGES_MEDIA_STORE_PREFIX
    --user "$(id -u):$(id -g)" --workdir /app
    --mount "type=bind,source=$scratch/external-media,target=/external-media,readonly"
    --mount "type=bind,source=$state_dir/media-sync,target=/media-state"
  )
  docker run "${sync_args[@]}" gamesnews-app node scripts/pages-media-sync.ts --dir /external-media --manifest /media-state/manifest.json
fi
cp "$project/deploy/pages/output-README.md" "$scratch/site/README.md"
verify_cname_invariant 1

python3 "$project/deploy/pages/retain-assets.py" "$scratch/site" "$checkout"
verify_cname_invariant 0
site_kib=$(du -sk "$scratch/site" | awk '{print $1}')
# The published tree is bounded at 700 MiB of allocation. GitHub Pages refuses a site over 1 GiB,
# and the brief keeps the rest as working headroom for Git checkout, packing and push.
if (( site_kib > site_limit )); then
  printf '%s\n' "Snapshot and retained assets exceed the 700 MiB publishing ceiling ($site_kib KiB); the previous site remains published." >&2
  exit 1
fi
printf '%s\n' "Pages overlap: old checkout $old_kib KiB; new site with retained assets $site_kib KiB; site limit $site_limit KiB."
require_space "$scratch" "$((site_kib + old_kib + 128 * mib))" before-packing
# Stage directly from the snapshot using Git's checkout index and object database.
# The previous tree remains on disk for the duration of the run.
git -C "$scratch/site" --git-dir="$checkout/.git" --work-tree="$scratch/site" add --all
new_tree=$(git -C "$checkout" write-tree)
if [[ $new_tree == "$old_tree" ]]; then
  printf '%s\n' 'Pages snapshot is current.'
  exit 0
fi

# Bounded rolling history: the previous published tree becomes a parentless root and the new
# snapshot its only child, so the branch never carries more than two commits. That rewrite is why
# the push below uses --force-with-lease against the exact commit this run read, never bare --force.
stamp=$(date -u +%Y%m%dT%H%M%SZ)
previous=$(git -C "$checkout" -c user.name='GAMESNEWS Publisher' -c "user.email=$GAMESNEWS_PAGES_AUTHOR_EMAIL" \
  commit-tree "$old_tree" -m "GAMESNEWS snapshot $stamp")
next=$(git -C "$checkout" -c user.name='GAMESNEWS Publisher' -c "user.email=$GAMESNEWS_PAGES_AUTHOR_EMAIL" \
  commit-tree "$new_tree" -p "$previous" -m 'Update GAMESNEWS news')
git -C "$checkout" update-ref refs/heads/main "$next" "$old_head"

# Make a standalone copy of the previously published tree. Bundling the clone's refs
# would fetch its entire history during the first transition from an unbounded repository.
backup_dir="$state_dir/backups"
install -d -m 700 "$backup_dir"
require_space "$backup_dir" "$((old_kib + 128 * mib))" before-bundle
git -C "$checkout" update-ref refs/heads/pages-rollback "$previous"
bundle=$(mktemp "$backup_dir/.pages-bundle.XXXXXXXX")
trap 'rm -f -- "${bundle:-}"; rm -rf -- "$scratch"' EXIT
git -C "$checkout" bundle create "$bundle" refs/heads/pages-rollback
git -C "$checkout" bundle verify "$bundle"
backup="$backup_dir/pages-$stamp-${old_head:0:12}.bundle"
mv -- "$bundle" "$backup"
bundle=
printf '%s\n' "$old_head $old_tree" > "$backup.source"
sha256sum "$backup" > "$backup.sha256"
ls -1t "$backup_dir"/pages-*.bundle | tail -n +25 | while IFS= read -r expired; do
  rm -f -- "$expired" "$expired.source" "$expired.sha256"
done

# Measure an independent two-tree pack to give a conservative local pack size.
# The bundle can share the scratch filesystem, so check the remaining space again.
require_space "$scratch" "$((site_kib + old_kib + 128 * mib))" before-pack-file
printf '%s\n' "$next" | git -C "$checkout" pack-objects --revs --stdout > "$scratch/push.pack"
pack_kib=$(du -sk "$scratch/push.pack" | awk '{print $1}')
printf '%s\n' "Pages pack: $pack_kib KiB; pack limit $pack_limit KiB."
if (( pack_kib > pack_limit )); then
  printf '%s\n' 'Pages pack exceeds its publishing ceiling.' >&2
  exit 1
fi
rm -f -- "$scratch/push.pack"
require_space "$scratch" "$((pack_kib + 128 * mib))" before-push

# An unavailable repository size is a closed gate. No push has occurred at this point.
repo_kib=$(python3 "$project/deploy/pages/repository-size.py" "$GAMESNEWS_PAGES_REPO" "$pack_kib") || {
  printf '%s\n' 'Cannot verify the published repository size; refusing to push.' >&2
  exit 1
}
if (( repo_kib >= 3 * 1024 * mib )); then
  printf '%s\n' "Warning: published repository is $((repo_kib / mib)) MiB, at or above the 3 GiB warning line." >&2
fi

pages_git_transfer push -C "$checkout" push --quiet --no-thin --force-with-lease=refs/heads/main:"$old_head" origin HEAD:refs/heads/main
printf '%s\n' "$next" > "$state_dir/last-published-sha"

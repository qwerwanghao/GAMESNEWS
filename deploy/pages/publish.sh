#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${GAMEHOT_PAGES_REPO:?Set the Pages output repository as OWNER/NAME}"
: "${GAMEHOT_PAGES_URL:?Set the project Pages URL}"
: "${GAMEHOT_PAGES_KEY:?Set the path to the repository deploy key}"
: "${GAMEHOT_PAGES_KNOWN_HOSTS:?Set the path to the verified GitHub SSH host key}"
: "${GAMEHOT_PAGES_AUTHOR_EMAIL:?Set a verified GitHub commit email}"

if [[ ! $GAMEHOT_PAGES_REPO =~ ^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$ ]]; then
  printf '%s\n' 'Invalid Pages repository name' >&2
  exit 1
fi

project=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
# The timer and a manual run must never publish at the same time: both would clone, replace and push the
# same branch. The second run leaves the work to the first one.
command -v flock >/dev/null || { printf '%s\n' 'flock from util-linux is required to serialise Pages publishes' >&2; exit 1; }
state_dir="$HOME/.local/state/gamehot"
install -d -m 700 "$state_dir"
exec 9>"$state_dir/pages-publish.lock"
if ! flock -n 9; then
  printf '%s\n' 'Another Pages publish is already running; leaving the snapshot to it.' >&2
  exit 0
fi
if [[ -e "$state_dir/pages-paused" ]]; then
  printf '%s\n' 'Pages publication is paused until the GAMEHOT release or recovery is verified.' >&2
  exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/site"

# The exporter and the bundles it reads come from the verified release image, never from the checkout this
# script happens to live in: only the empty snapshot directory is mounted in.
runtime_args=(
  --rm --read-only --cap-drop ALL --security-opt no-new-privileges
  --network gamehot_default --user "$(id -u):$(id -g)" --workdir /app
  --mount "type=bind,source=$scratch/site,target=/snapshot"
)
docker run "${runtime_args[@]}" gamehot-app node scripts/export-pages.ts \
  --source http://web:3000 --url "$GAMEHOT_PAGES_URL" --output /snapshot
test -s "$scratch/site/index.html"
cp "$project/deploy/pages/output-README.md" "$scratch/site/README.md"

ssh_options=(
  ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o ConnectTimeout=30
  -o ConnectionAttempts=3 -o ServerAliveInterval=30 -o ServerAliveCountMax=4
  -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$GAMEHOT_PAGES_KNOWN_HOSTS"
  -i "$GAMEHOT_PAGES_KEY"
)
printf -v GIT_SSH_COMMAND '%q ' "${ssh_options[@]}"
export GIT_SSH_COMMAND GIT_TERMINAL_PROMPT=0
remote="ssh://git@github.com/$GAMEHOT_PAGES_REPO.git"
checkout="$scratch/checkout"
git clone --quiet --depth=2 --filter=blob:none --no-checkout --single-branch --branch main "$remote" "$checkout"
python3 "$project/deploy/pages/retain-assets.py" "$scratch/site" "$checkout"
site_kib=$(du -sk "$scratch/site" | awk '{print $1}')
if (( site_kib > 900 * 1024 )); then
  printf '%s\n' 'Snapshot and retained assets exceed the safe Pages publishing size; the previous site remains published.' >&2
  exit 1
fi
git -C "$checkout" rm -qr --cached --ignore-unmatch -- .
find "$checkout" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf -- {} +
cp -a "$scratch/site/." "$checkout/"
git -C "$checkout" add --all
if git -C "$checkout" diff --cached --quiet; then
  printf '%s\n' 'Pages snapshot is current.'
  exit 0
fi
git -C "$checkout" -c user.name='GAMEHOT Publisher' -c "user.email=$GAMEHOT_PAGES_AUTHOR_EMAIL" \
  commit --quiet -m 'Update GAMEHOT news'
git -C "$checkout" push --no-thin origin HEAD:refs/heads/main

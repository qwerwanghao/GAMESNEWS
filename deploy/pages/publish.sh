#!/usr/bin/env bash
set -euo pipefail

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
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/site"

runtime_args=(
  --rm --read-only --cap-drop ALL --security-opt no-new-privileges
  --network gamehot_default --user "$(id -u):$(id -g)" --workdir /app
  --mount "type=bind,source=$project/scripts/export-pages.ts,target=/app/scripts/export-pages.ts,readonly"
  --mount "type=bind,source=$project/deploy/pages,target=/app/deploy/pages,readonly"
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

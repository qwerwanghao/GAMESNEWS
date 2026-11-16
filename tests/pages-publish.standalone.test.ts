import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

// Run the real publisher against an isolated snapshot and simulated external commands.
// No Docker service, Git repository, network, or production credentials are used.
test("Pages publishes the repository README on every replacement of the snapshot", () => {
  const script = String.raw`
set -euo pipefail
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/project/deploy/pages" "$fixture/bin" "$fixture/published"
cp deploy/pages/publish.sh "$fixture/project/deploy/pages/publish.sh"
printf 'old output README\n' > "$fixture/published/README.md"
printf 'obsolete\n' > "$fixture/published/obsolete.html"

cat > "$fixture/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do
  if [[ $arg == type=bind,source=*,target=/snapshot ]]; then
    snapshot=${"$"}{arg#type=bind,source=}
    snapshot=${"$"}{snapshot%,target=/snapshot}
    printf 'new site\n' > "$snapshot/index.html"
    exit 0
  fi
done
exit 1
DOCKER
cat > "$fixture/bin/git" <<'GIT'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == clone ]]; then
  checkout=${"$"}{!#}
  mkdir -p "$checkout"
  cp -a "$PUBLISHED/." "$checkout/"
  exit 0
fi
[[ $1 == -C ]]
checkout=$2
shift 2
case $1 in
  rm) rm -rf "$checkout"; mkdir "$checkout" ;;
  add) ;;
  diff) exit 1 ;;
  -c) ;;
  push) rm -rf "$PUBLISHED"; mkdir "$PUBLISHED"; cp -a "$checkout/." "$PUBLISHED/" ;;
  *) exit 1 ;;
esac
GIT
cat > "$fixture/bin/python3" <<'PYTHON'
#!/usr/bin/env bash
# Asset retention is outside this test; the fixture contains no assets.
exit 0
PYTHON
chmod +x "$fixture/bin/docker" "$fixture/bin/git" "$fixture/bin/python3"
export PATH="$fixture/bin:$PATH" PUBLISHED="$fixture/published"
export GAMEHOT_PAGES_REPO=example/test GAMEHOT_PAGES_URL=https://example.invalid/
export GAMEHOT_PAGES_KEY=unused GAMEHOT_PAGES_KNOWN_HOSTS=unused GAMEHOT_PAGES_AUTHOR_EMAIL=test@example.invalid

for version in first second; do
  printf '%s README from source\n' "$version" > "$fixture/project/deploy/pages/output-README.md"
  bash "$fixture/project/deploy/pages/publish.sh"
  if ! cmp -s "$fixture/project/deploy/pages/output-README.md" "$fixture/published/README.md"; then
    printf 'published README does not match source (%s publication)\n' "$version" >&2
    exit 1
  fi
  test -s "$fixture/published/index.html"
  test ! -e "$fixture/published/obsolete.html"
done
`;
  const result = spawnSync(process.env.PAGES_TEST_BASH ?? "bash", ["-c", script], { encoding: "utf8" });
  assert.equal(result.status, 0, `${result.error ?? ""}\n${result.stdout}\n${result.stderr}`);
});

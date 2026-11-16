#!/usr/bin/env python3
"""Keep recently published immutable assets while cached Pages HTML expires."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

LIFETIME = 2 * 60 * 60  # Pages HTML is cached for ten minutes; leave ample margin.
HISTORY = ".pages-asset-history.json"


def safe_asset(name: str) -> bool:
    p = Path(name)
    return len(p.parts) == 2 and p.parts[0] in {"assets", "media"} and p.name not in {"", ".", ".."}


def files(root: Path):
    for directory in ("assets", "media"):
        folder = root / directory
        if folder.is_dir():
            for entry in folder.iterdir():
                if entry.is_file() and not entry.is_symlink():
                    yield entry.relative_to(root).as_posix()


def retain(snapshot: Path, checkout: Path, now: int | None = None) -> None:
    now = int(time.time()) if now is None else now
    history_path = checkout / HISTORY
    had_history = history_path.is_file()
    try:
        old = json.loads(history_path.read_text()) if had_history else {"current": [], "retired": {}}
        if not isinstance(old, dict) or not isinstance(old.get("current"), list) or not isinstance(old.get("retired"), dict):
            raise ValueError("invalid asset history")
    except (OSError, ValueError, json.JSONDecodeError) as error:
        raise RuntimeError("Cannot read the previous Pages asset history") from error

    current = set(files(snapshot))
    retired: dict[str, int] = {}
    for name in files(checkout):
        if name in current or not safe_asset(name):
            continue
        last_seen = old["retired"].get(name, now)
        if not isinstance(last_seen, int) or last_seen > now:
            last_seen = now
        if now - last_seen > LIFETIME:
            continue
        destination = snapshot / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(checkout / name, destination)
        retired[name] = last_seen

    if not had_history:
        # The first rollout may already have cached pages from the parent commit.
        # Bootstrap its assets once; subsequent runs age them using the manifest.
        listing = subprocess.run(
            ["git", "-C", str(checkout), "ls-tree", "-r", "--name-only", "HEAD^", "--", "assets", "media"],
            capture_output=True, text=True, check=False,
        )
        if listing.returncode == 0:
            for name in listing.stdout.splitlines():
                if not safe_asset(name) or name in current or name in retired:
                    continue
                content = subprocess.run(
                    ["git", "-C", str(checkout), "show", f"HEAD^:{name}"], capture_output=True, check=True,
                ).stdout
                if len(content) > 1_000_000:
                    continue
                destination = snapshot / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(content)
                retired[name] = now

    history = {"current": sorted(current), "retired": retired}
    (snapshot / HISTORY).write_text(json.dumps(history, sort_keys=True, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: retain-assets.py SNAPSHOT CHECKOUT")
    retain(Path(sys.argv[1]), Path(sys.argv[2]))

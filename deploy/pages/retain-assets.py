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


def is_git_checkout(checkout: Path) -> bool:
    return (checkout / ".git").exists()


def head_files(checkout: Path, *paths: str) -> list[str]:
    result = subprocess.run(
        ["git", "-C", str(checkout), "ls-tree", "-r", "--name-only", "HEAD", "--", *paths],
        capture_output=True, text=True, check=False,
    )
    if result.returncode != 0:
        return []
    return [line for line in result.stdout.splitlines() if line]


def checkout_paths(checkout: Path, paths: list[str]) -> None:
    if not paths:
        return
    payload = ("\0".join(paths) + "\0").encode("utf-8")
    subprocess.run(
        ["git", "-C", str(checkout), "checkout", "--quiet", "HEAD", "--pathspec-from-file=-", "--pathspec-file-nul"],
        input=payload, check=True,
    )


def retain(snapshot: Path, checkout: Path, now: int | None = None) -> None:
    now = int(time.time()) if now is None else now
    history_path = checkout / HISTORY
    git_checkout = is_git_checkout(checkout)
    if not history_path.is_file() and git_checkout and HISTORY in head_files(checkout, HISTORY):
        checkout_paths(checkout, [HISTORY])
    had_history = history_path.is_file()
    try:
        old = json.loads(history_path.read_text()) if had_history else {"current": [], "retired": {}}
        if not isinstance(old, dict) or not isinstance(old.get("current"), list) or not isinstance(old.get("retired"), dict):
            raise ValueError("invalid asset history")
    except (OSError, ValueError, json.JSONDecodeError) as error:
        raise RuntimeError("Cannot read the previous Pages asset history") from error

    current = set(files(snapshot))
    retired: dict[str, int] = {}
    previous_files = head_files(checkout, "assets", "media") if git_checkout else list(files(checkout))
    to_keep: list[tuple[str, int]] = []
    for name in previous_files:
        if name in current or not safe_asset(name):
            continue
        last_seen = old["retired"].get(name, now)
        if not isinstance(last_seen, int) or last_seen > now:
            last_seen = now
        if now - last_seen > LIFETIME:
            continue
        to_keep.append((name, last_seen))

    if git_checkout:
        missing = [name for name, _ in to_keep if not (checkout / name).is_file()]
        checkout_paths(checkout, missing)

    for name, last_seen in to_keep:
        source = checkout / name
        if not source.is_file():
            continue
        destination = snapshot / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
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

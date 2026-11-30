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


def head_blobs(checkout: Path, ref: str, *paths: str) -> dict[str, str]:
    result = subprocess.run(
        ["git", "-C", str(checkout), "ls-tree", "-r", "-z", ref, "--", *paths],
        capture_output=True, check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", errors="replace").strip() or f"exit {result.returncode}"
        raise RuntimeError(f"Failed to read git tree for {ref}: {detail}")
    blobs: dict[str, str] = {}
    for entry in result.stdout.split(b"\0"):
        if not entry:
            continue
        meta, _, raw_path = entry.partition(b"\t")
        parts = meta.split()
        if len(parts) >= 3 and parts[1] == b"blob":
            blobs[raw_path.decode("utf-8")] = parts[2].decode("ascii")
    return blobs


def has_parent_commit(checkout: Path) -> bool:
    result = subprocess.run(
        ["git", "-C", str(checkout), "rev-list", "--parents", "-n", "1", "HEAD"],
        capture_output=True, text=True, check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.strip() or f"exit {result.returncode}"
        raise RuntimeError(f"Failed to inspect git HEAD parents: {detail}")
    commits = result.stdout.strip().split()
    if not commits:
        raise RuntimeError("Failed to inspect git HEAD parents: empty rev-list output")
    return len(commits) > 1


def prefetch_blobs(checkout: Path, oids: list[str]) -> None:
    unique = sorted({oid for oid in oids if oid})
    if not unique:
        return
    remote = subprocess.run(
        ["git", "-C", str(checkout), "config", "--get", "remote.origin.promisor"],
        capture_output=True, text=True, check=False,
    )
    if remote.returncode != 0 or remote.stdout.strip().lower() != "true":
        return
    subprocess.run(
        [
            "git", "-C", str(checkout), "-c", "fetch.negotiationAlgorithm=noop",
            "fetch", "origin", "--quiet", "--no-tags", "--no-write-fetch-head",
            "--recurse-submodules=no", "--filter=blob:none", "--stdin",
        ],
        input=("\n".join(unique) + "\n").encode("ascii"),
        check=True,
    )


def checkout_paths(checkout: Path, paths: list[str], blobs: dict[str, str]) -> None:
    if not paths:
        return
    prefetch_blobs(checkout, [blobs.get(path, "") for path in paths])
    payload = ("\0".join(paths) + "\0").encode("utf-8")
    subprocess.run(
        ["git", "-C", str(checkout), "checkout", "--quiet", "HEAD", "--pathspec-from-file=-", "--pathspec-file-nul"],
        input=payload, check=True,
    )


def retain(snapshot: Path, checkout: Path, now: int | None = None) -> None:
    now = int(time.time()) if now is None else now
    history_path = checkout / HISTORY
    git_checkout = is_git_checkout(checkout)
    head_tree = head_blobs(checkout, "HEAD", HISTORY, "assets", "media") if git_checkout else {}
    if not history_path.is_file() and git_checkout and HISTORY in head_tree:
        checkout_paths(checkout, [HISTORY], head_tree)
    had_history = history_path.is_file()
    old = {"current": [], "retired": {}}
    if had_history:
        try:
            loaded = json.loads(history_path.read_text())
            if not isinstance(loaded, dict) or not isinstance(loaded.get("current"), list) or not isinstance(loaded.get("retired"), dict):
                raise ValueError("invalid asset history")
            old = loaded
        except (OSError, ValueError, json.JSONDecodeError) as error:
            print(f"Warning: resetting unreadable Pages asset history ({error})", file=sys.stderr)
            old = {"current": [], "retired": {}}

    current = set(files(snapshot))
    retired: dict[str, int] = {}
    previous_files = [name for name in head_tree if name != HISTORY] if git_checkout else list(files(checkout))
    to_keep: list[tuple[str, int]] = []
    for name in previous_files:
        if name in current or not safe_asset(name):
            continue
        last_seen = old["retired"].get(name, now)
        if not (isinstance(last_seen, int) and not isinstance(last_seen, bool)) or last_seen > now:
            last_seen = now
        if now - last_seen > LIFETIME:
            continue
        to_keep.append((name, last_seen))

    if git_checkout:
        missing = [name for name, _ in to_keep if not (checkout / name).is_file()]
        checkout_paths(checkout, missing, head_tree)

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
        parent_tree = head_blobs(checkout, "HEAD^", "assets", "media") if (git_checkout and has_parent_commit(checkout)) else {}
        parent_candidates = [
            name for name in parent_tree
            if safe_asset(name) and name not in current and name not in retired
        ]
        if parent_candidates:
            prefetch_blobs(checkout, [parent_tree[name] for name in parent_candidates])
            for name in parent_candidates:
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

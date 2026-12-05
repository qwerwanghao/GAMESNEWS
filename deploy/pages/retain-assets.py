#!/usr/bin/env python3
"""Keep recently published immutable assets while cached Pages HTML expires.

The published repository may be squashed down to a single commit by the publisher's bounded
history policy, so this script never reads HEAD^: the previous published snapshot is HEAD itself
(its tree lists every asset currently live) plus the asset manifest that the last publish committed.
Assets that left the snapshot are aged out of the manifest, capped at two hours, 60 MiB and 1,500
files, with scripts and timeline chunks kept ahead of images because a cached old homepage needs
those first.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

LIFETIME = 2 * 60 * 60  # Pages HTML is cached for ten minutes; leave ample margin.
MAX_FILES = 1_500
MAX_BYTES = 60 * 1024 * 1024
MAX_SITE_FILES = 12_000
MAX_SITE_BYTES = 700 * 1024 * 1024
HISTORY = ".pages-asset-history.json"


def safe_asset(name: str) -> bool:
    parts = name.split("/")
    if any(not part or part in {".", ".."} or not part.isascii() for part in parts):
        return False
    return (len(parts) == 2 and parts[0] in {"assets", "media", "groups", "report-data"}
            or len(parts) == 4 and parts[:2] == ["assets", "timeline"])


def files(root: Path):
    for directory in ("assets", "media", "groups", "report-data"):
        folder = root / directory
        if folder.is_dir() and not folder.is_symlink():
            for entry in folder.rglob("*"):
                name = entry.relative_to(root).as_posix()
                if safe_asset(name) and entry.is_file() and not entry.is_symlink():
                    yield name


def is_git_checkout(checkout: Path) -> bool:
    return (checkout / ".git").exists()


def head_blobs(checkout: Path, *paths: str) -> dict[str, str]:
    result = subprocess.run(
        ["git", "-C", str(checkout), "ls-tree", "-r", "-z", "HEAD", "--", *paths],
        capture_output=True, check=False,
    )
    if result.returncode != 0:
        detail = result.stderr.decode("utf-8", errors="replace").strip() or f"exit {result.returncode}"
        raise RuntimeError(f"Failed to read git tree for HEAD: {detail}")
    blobs: dict[str, str] = {}
    for entry in result.stdout.split(b"\0"):
        if not entry:
            continue
        meta, _, raw_path = entry.partition(b"\t")
        parts = meta.split()
        if len(parts) >= 3 and parts[0] in {b"100644", b"100755"} and parts[1] == b"blob":
            blobs[raw_path.decode("utf-8")] = parts[2].decode("ascii")
    return blobs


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


def read_history(path: Path) -> dict:
    fallback = {"current": [], "retired": {}}
    if not path.is_file() or path.is_symlink():
        return fallback
    try:
        loaded = json.loads(path.read_text())
        if not isinstance(loaded, dict) or not isinstance(loaded.get("current"), list) or not isinstance(loaded.get("retired"), dict):
            raise ValueError("invalid asset history")
        return loaded
    except (OSError, ValueError, json.JSONDecodeError) as error:
        print(f"Warning: resetting unreadable Pages asset history ({error})", file=sys.stderr)
        return fallback


def priority(name: str) -> int:
    """A cached old page needs scripts and timeline chunks before it needs their images."""
    if not name.startswith("media/"):
        return 0
    return 1


def blocks(size: int) -> int:
    return (size + 4095) // 4096 * 4096


def compact_json(value: dict) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def tree_usage(snapshot: Path) -> tuple[int, int, set[Path]]:
    # du(tmpfs) omits directory blocks. Keep the same floor on both publishing filesystems.
    allocated = 0
    count = 0
    directories: set[Path] = set()
    for root, dirs, entries in os.walk(snapshot):
        directory = Path(root)
        directories.add(directory.relative_to(snapshot))
        allocated += 4096
        for name in (*dirs, *entries):
            if (directory / name).is_symlink():
                raise RuntimeError(f"Symlink in generated Pages output: {directory / name}")
        for name in entries:
            allocated += blocks((directory / name).stat().st_size)
            count += 1
    return count, allocated, directories


def check_site(count: int, allocated: int) -> None:
    if count > MAX_SITE_FILES or allocated > MAX_SITE_BYTES:
        raise RuntimeError(f"Snapshot and retained assets exceed the publishing ceiling: {count} files, {allocated} bytes")


def retain(snapshot: Path, checkout: Path, now: int | None = None) -> None:
    now = int(time.time()) if now is None else now
    git_checkout = is_git_checkout(checkout)
    # The previous published snapshot is HEAD. Its tree is the live asset set even when the history
    # was squashed to one commit; there is deliberately no HEAD^ fallback. An unborn HEAD is a
    # publisher bug, not an empty site, so reading it must fail loudly.
    head_tree = head_blobs(checkout) if git_checkout else {}
    previous_files = [
        name for name in head_tree if name != HISTORY and safe_asset(name)
    ] if git_checkout else [name for name in files(checkout)]

    history_path = checkout / HISTORY
    if not history_path.is_file() and HISTORY in head_tree:
        checkout_paths(checkout, [HISTORY], head_tree)
    old = read_history(history_path)

    current = set(files(snapshot))
    retired: dict[str, int] = {}
    candidates: list[tuple[str, int]] = []
    for name in previous_files:
        if name in current:
            continue
        last_seen = old["retired"].get(name, now)
        if not (isinstance(last_seen, int) and not isinstance(last_seen, bool)) or last_seen > now:
            last_seen = now
        if now - last_seen > LIFETIME:
            continue
        candidates.append((name, last_seen))

    # Materialise every candidate in one batched fetch, then measure locally. Sizes come from the
    # working tree rather than one promisor fetch per blob.
    if git_checkout:
        missing = [name for name, _ in candidates if not (checkout / name).is_file()]
        checkout_paths(checkout, missing, head_tree)

    # Scripts and timeline chunks first, then newest, then apply the file and byte ceilings.
    candidates.sort(key=lambda item: (priority(item[0]), -item[1], item[0]))
    to_keep: list[tuple[str, int]] = []
    kept_bytes = 0
    directories: set[Path] = set()
    site_files, site_bytes, site_dirs = tree_usage(snapshot)
    history_path = snapshot / HISTORY
    history = {"current": sorted(current), "retired": retired}
    history_size = len(compact_json(history)) + 1  # JSON is ASCII; include the final newline.
    if history_path.is_file():
        site_bytes -= blocks(history_path.stat().st_size)
    else:
        site_files += 1
    check_site(site_files, site_bytes + blocks(history_size))
    new_files = site_files
    required_count = optional_count = omitted_optional = 0
    for name, last_seen in candidates:
        source = checkout / name
        if not source.is_file():
            continue
        if any(path.is_symlink() for path in [source, *source.parents] if path != checkout and checkout in path.parents):
            raise RuntimeError(f"Symlink in previous Pages asset path: {name}")
        parents = {p for p in Path(name).parents if p != Path(".")}
        size = blocks(source.stat().st_size)
        overlap_size = size + len(parents - directories) * 4096
        final_size = size + len(parents - site_dirs) * 4096
        next_history_size = history_size + len(compact_json({name: last_seen})) - 2 + bool(to_keep)
        if (len(to_keep) >= MAX_FILES or kept_bytes + overlap_size > MAX_BYTES
                or site_files + len(to_keep) + 1 > MAX_SITE_FILES
                or site_bytes + final_size + blocks(next_history_size) > MAX_SITE_BYTES):
            if priority(name) == 0:
                raise RuntimeError(f"Mandatory cached Pages assets exceed the two-hour overlap budget: {name}")
            omitted_optional += 1
            continue
        directories.update(parents)
        site_dirs.update(parents)
        to_keep.append((name, last_seen))
        kept_bytes += overlap_size
        site_bytes += final_size
        history_size = next_history_size
        if priority(name) == 0:
            required_count += 1
        else:
            optional_count += 1

    for name, last_seen in to_keep:
        source = checkout / name
        if not source.is_file():
            continue
        destination = snapshot / name
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        retired[name] = last_seen

    history_path.write_text(compact_json(history) + "\n")
    file_count, allocated, _ = tree_usage(snapshot)
    check_site(file_count, allocated)
    print(f"Pages retention: {len(retired)} retired files, {kept_bytes} allocated bytes; final total {file_count} files, {allocated} allocated bytes.")
    print(f"Pages retention files: {new_files} new and metadata, {required_count} required cached assets, "
          f"{optional_count} optional old media, {omitted_optional} omitted, "
          f"{MAX_SITE_FILES - file_count} final slots left, {MAX_FILES - len(retired)} overlap slots left.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: retain-assets.py SNAPSHOT CHECKOUT")
    retain(Path(sys.argv[1]), Path(sys.argv[2]))

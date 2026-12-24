"""Read public metadata only. Never retry the push or expose response text."""
import json
import os
import re
import shutil
import subprocess
import sys
import time

repo, pack = sys.argv[1:]
if not re.fullmatch(r"[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+", repo) or not re.fullmatch(r"[0-9]{1,16}", pack):
    sys.exit("Invalid repository or pack size")
if not shutil.which("curl"):
    sys.exit("curl is required for repository metadata")
version = subprocess.run(["curl", "--disable", "--version"], capture_output=True)
match = re.match(rb"curl (\d+)\.(\d+)\.", version.stdout)
if version.returncode or not match or tuple(map(int, match.groups())) < (7, 84):
    sys.exit("Repository metadata requires curl 7.84 or later")

token = os.environ.get("GITHUB_TOKEN", "")
auth_args = []
auth_input = None
auth_env = None
if token:
    if not re.fullmatch(r"[A-Za-z0-9._-]+", token):
        sys.exit("Invalid GITHUB_TOKEN")
    # Pass the token through curl's stdin config so it never appears in argv, logs, or errors,
    # and keep it out of curl's environment.
    auth_args = ["--config", "-"]
    auth_input = f'header = "Authorization: Bearer {token}"\n'.encode()
    auth_env = {key: value for key, value in os.environ.items() if key != "GITHUB_TOKEN"}

for attempt in (1, 2):
    result = subprocess.run([
        "curl", "--disable", "--proto", "=https", "--silent", "--max-time", "10", "--max-filesize", "1048576",
        "--write-out", "\\n%{http_code}\\n%header{retry-after}\\n%header{x-ratelimit-remaining}",
        *auth_args,
        f"https://api.github.com/repos/{repo}",
    ], input=auth_input, env=auth_env, capture_output=True)
    if result.returncode:
        reason = f"curl={result.returncode}"
        delay = 2 if result.returncode in (6, 7, 18, 28, 52, 55, 56) else None
    else:
        fields = result.stdout.rsplit(b"\n", 3)
        if len(fields) != 4:
            sys.exit("Invalid metadata response")
        body, status, retry, remaining = fields
        if status == b"200":
            try:
                size = json.loads(body)["size"]
            except (ValueError, TypeError, KeyError, RecursionError):
                sys.exit("Missing repository size")
            if type(size) is not int or not 0 <= size < 2**53:
                sys.exit("Invalid repository size")
            if size + int(pack) >= 4 * 1024 * 1024:
                sys.exit("Repository plus pack reaches the 4 GiB ceiling")
            print(size)
            break
        if len(status) != 3 or not status.isdigit():
            sys.exit("Invalid HTTP status")
        reason = f"HTTP {status.decode()}"
        delay = 2 if status in (b"500", b"502", b"503", b"504") else None
        if retry:
            delay = (max(1, int(retry)) if status in (b"403", b"429", b"503")
                     and retry.isdigit() and len(retry) == 1 and int(retry) <= 5 else None)
        if remaining == b"0":
            reason += " rate limit exhausted"
            delay = None
    if attempt == 2 or delay is None:
        sys.exit(f"Repository metadata unavailable ({reason}, attempt {attempt})")
    print(f"Repository metadata {reason}, retrying once in {delay}s", file=sys.stderr)
    time.sleep(delay)

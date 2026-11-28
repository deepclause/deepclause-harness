#!/usr/bin/env python3
"""Small byte/path helpers for the DML harness. JSON stdout; errors on stderr.

No model API, credentials, daemon, task scheduler, or Python tool registration.
Invoked through exec(bash(argv:["python3", ...])). This path checking is defense
in depth for these helpers, not a replacement for the shell's OS sandbox.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re
import sys
import uuid

# The host sets cwd to the execution workspace, including published asset copies.
ROOT = Path.cwd().resolve()
MAX_FILE = 8 * 1024 * 1024
MAX_SKILL = 16 * 1024


def workspace_path(value: str, *, existing: bool = True) -> Path:
    if not value or "\x00" in value or Path(value).is_absolute():
        raise ValueError("Expected a nonempty workspace-relative path")
    parts = Path(value).parts
    if ".." in parts or parts[:3] == (".pi", "deepclause", "serve"):
        raise ValueError("Traversal and private serve state are not allowed")
    candidate = ROOT / value
    # Refuse symlinks, including intermediate components. The OS backend is the
    # authority for adversarial concurrent filesystem changes.
    current = ROOT
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise ValueError("Symlinks are not supported by workspace helpers")
    resolved = candidate.resolve(strict=existing)
    resolved.relative_to(ROOT)
    return resolved


def bounded_bytes(path: Path, maximum: int) -> bytes:
    if not path.is_file():
        raise ValueError("Expected a regular file")
    with path.open("rb") as stream:
        data = stream.read(maximum + 1)
    if len(data) > maximum:
        raise ValueError(f"File exceeds {maximum} bytes")
    return data


def dispatch(args: list[str]) -> dict:
    if args == ["new-id"]:
        return {"id": "job_" + uuid.uuid4().hex}
    if len(args) == 3 and args[0] == "save-result":
        if not re.fullmatch(r"job_[0-9a-f]{32}_[0-9]+", args[1]):
            raise ValueError("Invalid result job ID")
        data = args[2].encode("utf-8")
        if len(data) > 64 * 1024:
            raise ValueError("Result artifact exceeds 64 KiB")
        directory = workspace_path(f".pi/deepclause/artifacts/{args[1]}", existing=False)
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / ("result-" + uuid.uuid4().hex + ".txt")
        with path.open("xb") as stream:
            stream.write(data)
        return {"path": path.relative_to(ROOT).as_posix()}
    if len(args) == 3 and args[0] == "read-skill":
        path = workspace_path(args[1])
        skills = ROOT / ".pi/deepclause/skills"
        path.relative_to(skills)
        if path.name != "SKILL.md":
            raise ValueError("Expected an installed SKILL.md")
        data = bounded_bytes(path, MAX_SKILL)
        if hashlib.sha256(data).hexdigest() != args[2]:
            raise ValueError("Skill changed since assembly; explicitly assemble and load a new harness")
        text = data.decode("utf-8").replace("\r\n", "\n")
        if text.startswith("---\n"):
            text = text.split("\n---\n", 1)[1]
        return {"text": text}
    if len(args) == 2 and args[0] == "validate-file":
        path = workspace_path(args[1])
        if not path.is_file():
            raise ValueError("Expected an existing regular file")
        return {"path": path.relative_to(ROOT).as_posix()}
    if len(args) == 2 and args[0] == "fingerprint":
        path = workspace_path(args[1], existing=False)
        if not path.exists():
            return {"exists": False}
        data = bounded_bytes(path, MAX_FILE)
        return {"exists": True, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
    raise ValueError("Unknown helper operation or wrong argument count")


def main() -> int:
    try:
        value = dispatch(sys.argv[1:])
        print(json.dumps(value, ensure_ascii=False, separators=(",", ":")))
        return 0
    except (ValueError, OSError, UnicodeError, IndexError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

#!/usr/bin/env python3
"""Read-only UTF-8 statistics. Linked by script_file and run through bash."""
import json
from pathlib import Path
import sys

ROOT = Path.cwd().resolve()
# Import the captured helper beside this bundle, not mutable workspace code.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from harness_io import bounded_bytes, workspace_path  # noqa: E402


def main():
    try:
        if len(sys.argv) != 2:
            raise ValueError("Expected one workspace-relative UTF-8 file")
        path = workspace_path(sys.argv[1])
        data = bounded_bytes(path, 8 * 1024 * 1024)
        text = data.decode("utf-8")
        print(json.dumps({"path": path.relative_to(ROOT).as_posix(), "bytes": len(data),
                          "characters": len(text), "lines": len(text.splitlines()),
                          "words": len(text.split())}, ensure_ascii=False))
        return 0
    except (ValueError, OSError, UnicodeError) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())

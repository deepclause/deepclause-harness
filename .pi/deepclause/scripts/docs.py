#!/usr/bin/env python3
"""Bounded, read-only document helpers for the harness (stdlib only).

Prints one JSON object on stdout; exits 0 for handled results, including a
refused or invalid file (`ok: false`). The deterministic numbers here are the
only numbers a workflow may report as measured facts.

    stats FILE
    text FILE [--max-chars N]
    csv FILE [--max-rows N] [--top N]

Paths are workspace-relative, resolved against the current directory (the
workspace in every backend), and refuse traversal, symlinks and private serve
state. Files are read, never written.
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
import sys
import time
from pathlib import Path

MAX_FILE = 8 * 1024 * 1024
MAX_CHARS = 60_000
MAX_ROWS = 50_000
MAX_COLUMNS = 64


class UsageError(Exception):
    pass


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False))
    sys.exit(0)


def fail(message: str, **extra: object) -> None:
    emit({"ok": False, "error": message, **extra})


def workspace_path(value: str) -> Path:
    if not value or "\x00" in value or Path(value).is_absolute():
        raise UsageError("Expected a nonempty workspace-relative path")
    parts = Path(value).parts
    if ".." in parts or parts[:3] == (".pi", "deepclause", "serve"):
        raise UsageError("Traversal and private serve state are not allowed")
    root = Path.cwd().resolve()
    current = root
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise UsageError("Symlinks are not supported by document helpers")
    resolved = (root / value).resolve(strict=True)
    resolved.relative_to(root)
    return resolved


def read_bytes(path: Path) -> bytes:
    if not path.is_file():
        raise UsageError("Expected a regular file")
    with path.open("rb") as stream:
        data = stream.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise UsageError(f"File exceeds {MAX_FILE} bytes")
    return data


def decode(data: bytes) -> tuple[str, bool]:
    try:
        return data.decode("utf-8"), False
    except UnicodeDecodeError:
        return data.decode("utf-8", errors="replace"), True


def stats(path: Path) -> dict:
    data = read_bytes(path)
    text, invalid = decode(data)
    lines = text.splitlines()
    words = re.findall(r"\S+", text)
    paragraphs = [block for block in re.split(r"\n\s*\n", text) if block.strip()]
    headings = []
    for line in lines:
        match = re.match(r"^(#{1,6})\s+(.+?)\s*$", line)
        if match:
            headings.append({"level": len(match.group(1)), "text": match.group(2)[:200]})
    title = headings[0]["text"] if headings else (lines[0].strip()[:200] if lines else "")
    return {
        "ok": True,
        "path": str(path),
        "bytes": len(data),
        "characters": len(text),
        "lines": len(lines),
        "words": len(words),
        "paragraphs": len(paragraphs),
        "headings": headings[:40],
        "readingMinutes": max(1, round(len(words) / 200)) if words else 0,
        "title": title,
        "invalidUtf8": invalid,
    }


def text_of(path: Path, max_chars: int) -> dict:
    data = read_bytes(path)
    text, invalid = decode(data)
    clipped = text[:max_chars]
    return {
        "ok": True,
        "path": str(path),
        "text": clipped,
        "truncated": len(text) > len(clipped),
        "characters": len(text),
        "words": len(text.split()),
        "invalidUtf8": invalid,
    }


def infer_type(values: list[str]) -> str:
    if not values:
        return "empty"
    if all(re.fullmatch(r"[+-]?\d+", value) for value in values):
        return "integer"
    try:
        for value in values:
            float(value.replace(",", ""))
        return "number"
    except ValueError:
        pass
    if all(value.lower() in ("true", "false", "yes", "no") for value in values):
        return "boolean"
    if all(re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[T ].*)?", value) for value in values):
        return "date"
    return "string"


def numeric(values: list[str]) -> list[float]:
    numbers = []
    for value in values:
        try:
            numbers.append(float(value.replace(",", "")))
        except ValueError:
            return []
    return numbers


def column_summary(name: str, cells: list[str], top_n: int) -> dict:
    present = [cell.strip() for cell in cells if cell is not None and cell.strip() != ""]
    kind = infer_type(present)
    summary = {
        "name": name[:120],
        "type": kind,
        "nonNull": len(present),
        "nulls": len(cells) - len(present),
        "unique": len(set(present)),
    }
    numbers = numeric(present) if kind in ("integer", "number") else []
    if numbers:
        ordered = sorted(numbers)
        middle = len(ordered) // 2
        median = ordered[middle] if len(ordered) % 2 else (ordered[middle - 1] + ordered[middle]) / 2
        summary.update({
            "min": min(numbers),
            "max": max(numbers),
            "mean": round(sum(numbers) / len(numbers), 4),
            "median": round(median, 4),
        })
    counts: dict[str, int] = {}
    for value in present:
        counts[value[:200]] = counts.get(value[:200], 0) + 1
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:top_n]
    summary["top"] = [{"value": value, "count": count} for value, count in ranked]
    return summary


def markdown_table(columns: list[dict], top_n: int) -> str:
    header = "| column | type | non-null | nulls | unique | min | median | max | top values |"
    rule = "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |"
    lines = [header, rule]
    for column in columns:
        def number(key: str) -> str:
            value = column.get(key)
            if value is None:
                return ""
            return f"{value:g}" if isinstance(value, float) else str(value)
        top = ", ".join(f"{item['value']} ({item['count']})" for item in column["top"][:top_n])
        lines.append("| {name} | {type} | {nonNull} | {nulls} | {unique} | {min} | {median} | {max} | {top} |".format(
            name=column["name"].replace("|", "\\|"), type=column["type"],
            nonNull=number("nonNull"), nulls=number("nulls"), unique=number("unique"),
            min=number("min"), median=number("median"), max=number("max"), top=top.replace("|", "\\|") or "—"))
    return "\n".join(lines)


def csv_profile(path: Path, max_rows: int, top_n: int) -> dict:
    data = read_bytes(path)
    text, invalid = decode(data)
    try:
        dialect = csv.Sniffer().sniff(text[:8192], delimiters=",;\t|")
    except csv.Error:
        dialect = csv.excel
    reader = csv.reader(io.StringIO(text), dialect)
    try:
        header = next(reader)
    except StopIteration:
        fail("CSV file is empty")
    if not header or len(header) > MAX_COLUMNS:
        fail(f"CSV needs 1..{MAX_COLUMNS} columns")
    names, seen = [], set()
    for index, raw in enumerate(header):
        name = raw.strip()[:120] or f"column_{index + 1}"
        while name in seen:
            name = name + "_"
        seen.add(name)
        names.append(name)
    rows, scanned, malformed, truncated = [], 0, 0, False
    for record in reader:
        if not any(cell.strip() for cell in record):
            continue
        scanned += 1
        if len(record) != len(names):
            malformed += 1
            if malformed > 50:
                fail("Too many malformed rows (wrong field count)")
            continue
        if len(rows) < max_rows:
            rows.append(record)
        elif not truncated:
            truncated = True
    columns = []
    for index, name in enumerate(names):
        columns.append(column_summary(name, [row[index] for row in rows], top_n))
    return {
        "ok": True,
        "path": str(path),
        "rowsScanned": scanned,
        "rowsUsed": len(rows),
        "truncated": truncated,
        "malformedRows": malformed,
        "columns": columns[:MAX_COLUMNS],
        "markdown": markdown_table(columns[:MAX_COLUMNS], top_n),
        "invalidUtf8": invalid,
    }


def list_documents(value: str, maximum: int, extension: str) -> dict:
    path = workspace_path(value)
    if not path.is_dir():
        fail(f"Not a directory: {value}")
    files, truncated = [], False
    for child in sorted(path.iterdir(), key=lambda item: item.name):
        if child.is_symlink() or not child.is_file():
            continue
        if extension and child.suffix.lower() != "." + extension:
            continue
        if len(files) >= maximum:
            truncated = True
            break
        stat = child.stat()
        files.append({
            "name": child.name,
            "path": str(child.relative_to(Path.cwd().resolve())),
            "bytes": stat.st_size,
            "modified": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(stat.st_mtime)),
        })
    return {"ok": True, "directory": value, "files": files, "truncated": truncated}


def portfolio(value: str) -> dict:
    """Normalize a portfolio list from inline JSON or a workspace-relative file."""
    text = value.strip()
    source = "inline"
    if not text.startswith("[") and not text.startswith("{"):
        path = workspace_path(text)
        text, _ = decode(read_bytes(path))
        source = str(path)
    try:
        raw = json.loads(text)
    except json.JSONDecodeError as error:
        fail(f"Items must be a JSON array (or a path to one): {error}")
    if isinstance(raw, dict):
        raw = raw.get("items")
    if not isinstance(raw, list) or not raw:
        fail("Provide a non-empty JSON array of items")
    if len(raw) > 20:
        fail("At most 20 items (the exact solver is exponential)")
    items, seen, mandatory_cost = [], set(), 0
    for index, entry in enumerate(raw):
        if not isinstance(entry, dict):
            fail(f"Item {index + 1} must be an object with name, cost and value")
        name = str(entry.get("name", "")).strip()
        if not name or len(name) > 120:
            fail(f"Item {index + 1} needs a name of 1..120 characters")
        if name.lower() in seen:
            fail(f"Duplicate item name: {name}")
        seen.add(name.lower())
        cost = entry.get("cost")
        value_ = entry.get("value")
        if isinstance(cost, bool) or isinstance(value_, bool):
            fail(f"{name}: cost and value must be numbers")
        for label, number in (("cost", cost), ("value", value_)):
            if isinstance(number, float) and not number.is_integer():
                fail(f"{name}: {label} must be an integer (got {number})")
        try:
            cost, value_ = int(cost), int(value_)
        except (TypeError, ValueError):
            fail(f"{name}: cost and value must be integers")
        if cost < 0 or value_ < 0:
            fail(f"{name}: cost and value must be >= 0")
        mandatory = entry.get("mandatory", False)
        if not isinstance(mandatory, bool):
            fail(f"{name}: mandatory must be true or false")
        if mandatory:
            mandatory_cost += cost
        items.append({"name": name, "cost": cost, "value": value_, "mandatory": mandatory})
    return {"ok": True, "source": source, "items": items, "itemCount": len(items),
            "mandatoryCost": mandatory_cost}


def option(argv: list[str], name: str, default: int) -> int:
    if name not in argv:
        return default
    index = argv.index(name)
    if index + 1 >= len(argv):
        raise UsageError(f"{name} needs a value")
    try:
        return int(argv[index + 1])
    except ValueError as error:
        raise UsageError(f"{name} must be an integer") from error


def main(argv: list[str]) -> None:
    if not argv:
        raise UsageError("Usage: docs.py stats|text|csv|list|portfolio TARGET ...")
    command = argv[0]
    positional = [item for item in argv[1:] if not item.startswith("--")]
    for option_name in ("--max-chars", "--max-rows", "--top", "--max", "--ext"):
        if option_name in argv:
            index = argv.index(option_name)
            if index + 1 < len(argv):
                positional = [item for item in positional if item != argv[index + 1]]
    if not positional:
        raise UsageError(f"{command} needs a file")
    if command == "list":
        maximum = option(argv, "--max", 5)
        if not (1 <= maximum <= 20):
            raise UsageError("--max must be 1..20")
        extension = "md"
        if "--ext" in argv:
            index = argv.index("--ext")
            extension = argv[index + 1] if index + 1 < len(argv) else "md"
            if not re.fullmatch(r"[a-z0-9]{1,10}", extension):
                raise UsageError("--ext must be a short lowercase extension")
        emit(list_documents(positional[0], maximum, extension))
        return
    if command == "portfolio":
        emit(portfolio(positional[0]))
        return
    path = workspace_path(positional[0])
    if command == "stats":
        emit(stats(path))
    if command == "text":
        max_chars = option(argv, "--max-chars", MAX_CHARS)
        if not (1000 <= max_chars <= MAX_CHARS):
            raise UsageError(f"--max-chars must be 1000..{MAX_CHARS}")
        emit(text_of(path, max_chars))
    if command == "csv":
        max_rows = option(argv, "--max-rows", 1000)
        top_n = option(argv, "--top", 5)
        if not (1 <= max_rows <= MAX_ROWS):
            raise UsageError(f"--max-rows must be 1..{MAX_ROWS}")
        if not (1 <= top_n <= 20):
            raise UsageError("--top must be 1..20")
        emit(csv_profile(path, max_rows, top_n))
    raise UsageError(f"Unknown command: {command}")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except UsageError as error:
        emit({"ok": False, "error": str(error), "kind": "usage"})
    except (OSError, ValueError) as error:
        emit({"ok": False, "error": str(error), "kind": "io"})

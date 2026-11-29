"""Unit tests for the document/data helpers (read-only, no network)."""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

BASE = pathlib.Path(__file__).resolve().parents[1]
DOCS = BASE / "scripts" / "docs.py"


def run(*args: str, cwd: pathlib.Path) -> dict:
    result = subprocess.run([sys.executable, str(DOCS), *args], capture_output=True,
                            text=True, cwd=cwd, timeout=60)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


class DocHelperTests(unittest.TestCase):
    def setUp(self):
        self.directory = pathlib.Path(tempfile.mkdtemp(prefix="dc-docs-"))
        (self.directory / "notes.md").write_text("# Title\n\nOne two three.\n\n## Next\n- item\n", encoding="utf-8")
        (self.directory / "sales.csv").write_text("region,units,renewal\nEMEA,42,true\nAMER,,false\nAMER,12,true\n", encoding="utf-8")
        (self.directory / "items.json").write_text('[{"name":"A","cost":5,"value":10},{"name":"B","cost":3,"value":9,"mandatory":true}]', encoding="utf-8")

    def test_stats_and_text(self):
        stats = run("stats", "notes.md", cwd=self.directory)
        self.assertTrue(stats["ok"])
        self.assertEqual(stats["words"], 9)  # Markdown markers count as tokens
        self.assertEqual(stats["title"], "Title")
        self.assertEqual(stats["headings"][1]["text"], "Next")
        text = run("text", "notes.md", cwd=self.directory)
        self.assertFalse(text["truncated"])
        self.assertIn("One two three.", text["text"])
        (self.directory / "long.md").write_text("word " * 1200, encoding="utf-8")
        clipped = run("text", "long.md", "--max-chars", "1000", cwd=self.directory)
        self.assertTrue(clipped["truncated"])
        self.assertEqual(len(clipped["text"]), 1000)

    def test_csv_profile_numbers_and_guard(self):
        profile = run("csv", "sales.csv", "--top", "2", cwd=self.directory)
        self.assertEqual(profile["rowsScanned"], 3)
        units = next(column for column in profile["columns"] if column["name"] == "units")
        self.assertEqual(units["nulls"], 1)
        self.assertEqual(units["median"], 27)
        self.assertIn("| units | integer |", profile["markdown"])
        self.assertFalse(run("csv", "../escape.csv", cwd=self.directory)["ok"])

    def test_portfolio_normalizes_and_rejects_fractional_cost(self):
        portfolio = run("portfolio", "items.json", cwd=self.directory)
        self.assertEqual(portfolio["itemCount"], 2)
        self.assertEqual(portfolio["mandatoryCost"], 3)
        self.assertTrue(portfolio["items"][1]["mandatory"])
        fractional = run("portfolio", '[{"name":"x","cost":1.5,"value":2}]', cwd=self.directory)
        self.assertFalse(fractional["ok"])
        self.assertIn("integer", fractional["error"])
        duplicate = run("portfolio", '[{"name":"a","cost":1,"value":1},{"name":"A","cost":2,"value":2}]', cwd=self.directory)
        self.assertFalse(duplicate["ok"])

    def tearDown(self):
        for child in self.directory.iterdir():
            child.unlink()
        self.directory.rmdir()


if __name__ == "__main__":
    unittest.main()

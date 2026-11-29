"""Unit tests for the bounded network helper (no external network).

Fixture mode (`BP_NET_FIXTURES`) serves URLs from local files; guard/usage
cases run against real URL parsing but never open a socket.
"""
from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys
import unittest

BASE = pathlib.Path(__file__).resolve().parents[1]
NET = BASE / "scripts" / "net.py"
FIXTURES = pathlib.Path(__file__).resolve().parent / "fixtures" / "feeds"


def run(*args: str, fixtures: bool = True) -> dict:
    env = dict(os.environ)
    env.pop("BP_NET_FIXTURES", None)
    if fixtures:
        env["BP_NET_FIXTURES"] = str(FIXTURES)
    result = subprocess.run([sys.executable, str(NET), *args], capture_output=True, text=True, env=env, timeout=60)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


class NetHelperTests(unittest.TestCase):
    def test_refuses_loopback_private_and_non_http_targets(self):
        loopback = run("fetch", "http://127.0.0.1:8080/", fixtures=False)
        self.assertFalse(loopback["ok"])
        self.assertIn("private/loopback", loopback["error"])
        self.assertFalse(run("fetch", "file:///etc/passwd", fixtures=False)["ok"])
        self.assertFalse(run("fetch", "http://user:secret@example.com/", fixtures=False)["ok"])
        self.assertEqual(run("fetch", "https://example.com/", "--timeout", "999", fixtures=False)["kind"], "usage")

    def test_fetch_extracts_readable_text_and_title(self):
        page = run("fetch", "https://fixture.test/article")
        self.assertTrue(page["ok"])
        self.assertEqual(page["title"], "Prolog and Constraint Logic")
        self.assertIn("Prolog is a logic programming language", page["text"])
        self.assertEqual(page["status"], 200)

    def test_feed_parses_rss_and_atom_and_rejects_http_errors(self):
        rss = run("feed", "https://fixture.test/rss.xml", "--max-items", "5")
        self.assertTrue(rss["ok"])
        self.assertEqual(rss["title"], "Fixture Wire")
        self.assertEqual([item["title"] for item in rss["items"]],
                         ["Older item & context", "Newer item"])
        atom = run("feed", "https://fixture.test/atom.xml")
        self.assertEqual(atom["title"], "Atom Fixture")
        self.assertEqual(atom["items"][0]["published"][:10], "2026-11-04")
        gone = run("feed", "https://fixture.test/gone.xml")
        self.assertFalse(gone["ok"])
        self.assertIn("HTTP 404", gone["error"])

    def test_links_extracts_and_checks_document_links(self):
        document = FIXTURES.parent / "links.md"
        document.write_text("[article](https://fixture.test/article)\n<img src=\"https://fixture.test/atom.xml\">\n",
                            encoding="utf-8")
        try:
            result = run("links", str(document))
        finally:
            document.unlink()
        self.assertTrue(result["ok"])
        self.assertEqual(result["checked"], 2)
        self.assertTrue(all(entry["ok"] for entry in result["links"]), result)


if __name__ == "__main__":
    unittest.main()

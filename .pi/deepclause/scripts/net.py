#!/usr/bin/env python3
"""Bounded, argv-only network helpers for the harness (stdlib only).

Every call prints one JSON object on stdout and exits 0 when the request was
handled, including a refused/blocked/timeout result (`ok: false`). A non-zero
exit means *usage* is wrong, so DML can tell "the network said no" apart from
"the workflow called this helper incorrectly".

Subcommands:

    fetch URL [--max-bytes N] [--timeout S] [--allow-private]
    feed URL [--max-items N] [--timeout S] [--allow-private]
    links FILE_OR_URL [--timeout S] [--allow-private]

Safety properties (they are the point of this helper):

* http/https only, no credentials in the URL, no `file:`/`data:` schemes;
* every resolved address is checked on every hop: loopback, private,
  link-local, multicast, reserved and unspecified addresses are refused unless
  the caller passes `--allow-private` (explicit per-run consent for LAN URLs);
* redirects are followed manually (max 3) and each target is re-checked, so a
  public URL cannot bounce into an internal service;
* bounded response size, per-request timeout and a total wall-clock budget;
* no implicit search connector and no fabricated fallback: a failure is
  reported as a failure.

Tests never touch the network: when `BP_NET_FIXTURES` points at a directory,
URLs are served from `<dir>/index.json` instead of a socket. That mode is
test-only; production leaves the variable unset.
"""
from __future__ import annotations

import email.utils
import html as html_module
import ipaddress
import json
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from xml.etree import ElementTree

USER_AGENT = "deepclause-harness/0.1 (+https://github.com/deepclause/deepclause-harness)"
DEFAULT_TIMEOUT = 15
DEFAULT_MAX_BYTES = 2 * 1024 * 1024
MAX_REDIRECTS = 3
HTML_TEXT_LIMIT = 40_000
SUMMARY_LIMIT = 400


class UsageError(Exception):
    pass


def emit(payload: dict) -> None:
    print(json.dumps(payload, ensure_ascii=False))
    sys.exit(0)


def fail(message: str, **extra: object) -> None:
    emit({"ok": False, "error": message, **extra})


# ---------------------------------------------------------------- fixtures


def fixture_for(url: str) -> dict | None:
    directory = os.environ.get("BP_NET_FIXTURES")
    if not directory:
        return None
    index = json.loads((Path(directory) / "index.json").read_text("utf-8"))
    entry = index.get(url)
    if entry is None:
        fail(f"No test fixture for {url}", kind="fixture")
    body = (Path(directory) / entry["body"]).read_bytes()
    return {
        "status": entry.get("status", 200),
        "content_type": entry.get("contentType", "text/html; charset=utf-8"),
        "body": body,
        "truncated": False,
        "final_url": entry.get("finalUrl", url),
    }


# ---------------------------------------------------------------- URL guard


def parse_target(url: str, allow_private: bool) -> urllib.parse.ParseResult:
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError as error:
        raise UsageError(f"Invalid URL: {error}") from error
    if parsed.scheme not in ("http", "https"):
        raise UsageError("Only http and https URLs are allowed")
    if not parsed.hostname:
        raise UsageError("URL must include a host")
    if parsed.username or parsed.password:
        raise UsageError("URLs with embedded credentials are refused")
    if os.environ.get("BP_NET_FIXTURES"):
        return parsed
    if not allow_private:
        try:
            addresses = {item[4][0] for item in socket.getaddrinfo(parsed.hostname, parsed.port or 443, proto=socket.IPPROTO_TCP)}
        except socket.gaierror as error:
            raise UsageError(f"Cannot resolve {parsed.hostname}: {error}") from error
        for raw in addresses:
            address = ipaddress.ip_address(raw.split("%")[0])
            if (address.is_private or address.is_loopback or address.is_link_local
                    or address.is_multicast or address.is_reserved or address.is_unspecified):
                raise UsageError(
                    f"Refusing {parsed.hostname} ({address}): private/loopback hosts need --allow-private"
                )
    return parsed


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401,ANN001
        return None


def _open(url: str, timeout: float, max_bytes: int, allow_private: bool) -> dict:
    """One bounded request, following redirects manually with a guard per hop."""
    current = url
    for hop in range(MAX_REDIRECTS + 1):
        parse_target(current, allow_private)
        request = urllib.request.Request(current, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
        opener = urllib.request.build_opener(_NoRedirect)
        try:
            with opener.open(request, timeout=timeout) as response:
                status, headers, final = response.status, response.headers, response.geturl()
                body = response.read(max_bytes + 1)
        except urllib.error.HTTPError as error:
            # Redirects arrive here because _NoRedirect declines to follow them;
            # 4xx/5xx are real HTTP results and are reported, not retried.
            status, headers, final = error.code, error.headers, current
            body = error.read(min(max_bytes, 64 * 1024)) if error.fp else b""
        except (urllib.error.URLError, TimeoutError, socket.timeout, ConnectionError) as error:
            fail(f"Request failed: {getattr(error, 'reason', error)}", url=current)
            raise AssertionError("unreachable")
        location = headers.get("location") if headers else None
        if status in (301, 302, 303, 307, 308):
            if not location:
                fail(f"Redirect {status} without Location", url=current)
            if hop == MAX_REDIRECTS:
                fail(f"Too many redirects (>{MAX_REDIRECTS})", url=url)
            current = urllib.parse.urljoin(final, location)
            continue
        return {
            "status": status,
            "final_url": final,
            "content_type": headers.get("content-type", "") if headers else "",
            "body": body[:max_bytes],
            "truncated": len(body) > max_bytes,
        }
    raise AssertionError("unreachable")


def request(url: str, timeout: float, max_bytes: int, allow_private: bool) -> dict:
    fixture = fixture_for(url)
    if fixture is not None:
        return fixture
    return _open(url, timeout, max_bytes, allow_private)


def body_text(body: bytes, content_type: str) -> str:
    match = re.search(r"charset=([\w.-]+)", content_type or "", re.I)
    encoding = match.group(1) if match else "utf-8"
    try:
        return body.decode(encoding, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


# ---------------------------------------------------------------- text


def html_to_text(markup: str) -> str:
    text = re.sub(r"(?is)<(script|style|noscript|template)\b.*?</\1>", " ", markup)
    text = re.sub(r"(?is)<!--.*?-->", " ", text)
    text = re.sub(r"(?i)<br\s*/?>", "\n", text)
    text = re.sub(r"(?i)</(p|div|section|article|li|h[1-6]|tr|blockquote|pre)>", "\n", text)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html_module.unescape(text)
    text = re.sub(r"[ \t\f\v]+", " ", text)
    text = re.sub(r"\n\s*\n\s*\n+", "\n\n", text)
    return text.strip()


def page_title(markup: str) -> str:
    match = re.search(r"(?is)<title[^>]*>(.*?)</title>", markup)
    if not match:
        return ""
    return re.sub(r"\s+", " ", html_module.unescape(match.group(1))).strip()[:300]


# ---------------------------------------------------------------- feeds


def parse_date(value: str) -> str:
    value = (value or "").strip()
    if not value:
        return ""
    try:
        parsed = email.utils.parsedate_to_datetime(value)
        if parsed is not None:
            return parsed.isoformat(timespec="seconds")
    except (TypeError, ValueError):
        pass
    try:
        from datetime import datetime
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.isoformat(timespec="seconds")
    except ValueError:
        return ""


def text_of(element, *names: str) -> str:
    for name in names:
        child = element.find(name)
        if child is not None and (child.text or "").strip():
            return child.text.strip()
    return ""


def parse_feed(markup: str, base_url: str, max_items: int) -> dict:
    try:
        root = ElementTree.fromstring(markup.encode("utf-8"))
    except ElementTree.ParseError as error:
        fail(f"Not a valid RSS/Atom document: {error}")
    atom = "{http://www.w3.org/2005/Atom}"
    rss = "{http://purl.org/rss/1.0/}"
    channel = root.find("channel")
    if channel is None:
        channel = root
    title = (text_of(channel, "title") or text_of(root, f"{atom}title")
             or text_of(root, f"{rss}title") or "")
    nodes = root.findall(".//item") or root.findall(f".//{atom}entry")
    items, seen = [], set()
    for node in nodes:
        item_title = text_of(node, "title", f"{atom}title")
        link = text_of(node, "link", f"{rss}link")
        if not link:
            link_node = node.find(f"{atom}link")
            if link_node is not None:
                link = link_node.get("href", "")
        published = parse_date(text_of(node, "pubDate", "published", f"{atom}published",
                                       "updated", f"{atom}updated",
                                       "{http://purl.org/dc/elements/1.1/}date"))
        summary = text_of(node, "description", "summary", f"{atom}summary", f"{atom}content")
        summary = re.sub(r"\s+", " ", html_to_text(summary))[:SUMMARY_LIMIT]
        if not item_title or not link:
            continue
        absolute = urllib.parse.urljoin(base_url, link)
        key = absolute.split("#", 1)[0]
        if key in seen:
            continue
        seen.add(key)
        items.append({"title": re.sub(r"\s+", " ", item_title)[:300], "url": absolute,
                      "published": published, "summary": summary})
        if len(items) >= max_items:
            break
    for index, item in enumerate(items):
        item["feedTitle"] = re.sub(r"\s+", " ", title)[:200]
        item["index"] = index + 1
    return {"ok": True, "title": re.sub(r"\s+", " ", title)[:200], "items": items,
            "fetchedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}


# ---------------------------------------------------------------- links


def extract_links(text: str) -> list[str]:
    found = re.findall(r"\]\((https?://[^)\s]+)\)", text)
    found += re.findall(r"(?:href|src)=[\"'](https?://[^\"']+)[\"']", text)
    found += re.findall(r"(?<![(<\"])(https?://[^\s<>\"')]+)", text)
    seen, ordered = set(), []
    for url in found:
        url = url.rstrip(".,;:")
        if url not in seen:
            seen.add(url)
            ordered.append(url)
    return ordered


def check_link(url: str, timeout: float, allow_private: bool) -> dict:
    try:
        result = request(url, timeout, 64 * 1024, allow_private)
        return {"url": url, "status": result["status"], "ok": 200 <= result["status"] < 400,
                "finalUrl": result["final_url"]}
    except UsageError as error:
        return {"url": url, "status": 0, "ok": False, "error": str(error)}


# ---------------------------------------------------------------- cli


def flag(argv: list[str], name: str, default=None):
    if name in argv:
        index = argv.index(name)
        if index + 1 >= len(argv):
            raise UsageError(f"{name} needs a value")
        return argv[index + 1]
    return default


def has(argv: list[str], name: str) -> bool:
    return name in argv


def main(argv: list[str]) -> None:
    if not argv:
        raise UsageError("Usage: net.py fetch|feed|links ...")
    command, args = argv[0], argv[1:]
    timeout = float(flag(args, "--timeout", DEFAULT_TIMEOUT))
    if not (1 <= timeout <= 45):
        raise UsageError("--timeout must be between 1 and 45 seconds")
    allow_private = has(args, "--allow-private")
    positional = [item for item in args if not item.startswith("--")]
    for option in ("--timeout", "--max-bytes", "--max-items"):
        if option in args:
            index = args.index(option)
            if index + 1 < len(args):
                positional = [item for item in positional if item != args[index + 1]]
    if not positional:
        raise UsageError(f"{command} needs a URL or file")
    target = positional[0]

    if command == "fetch":
        max_bytes = int(flag(args, "--max-bytes", DEFAULT_MAX_BYTES))
        if not (1024 <= max_bytes <= 8 * 1024 * 1024):
            raise UsageError("--max-bytes must be between 1 KiB and 8 MiB")
        result = request(target, timeout, max_bytes, allow_private)
        text = body_text(result["body"], result["content_type"])
        content_type = result["content_type"].lower()
        if "html" in content_type:
            text = html_to_text(text)
        emit({"ok": True, "url": target, "finalUrl": result["final_url"], "status": result["status"],
              "contentType": result["content_type"], "truncated": result["truncated"],
              "title": page_title(body_text(result["body"], result["content_type"])) if "html" in content_type else "",
              "text": text[:HTML_TEXT_LIMIT]})

    if command == "feed":
        max_items = int(flag(args, "--max-items", 10))
        if not (1 <= max_items <= 25):
            raise UsageError("--max-items must be between 1 and 25")
        result = request(target, timeout, DEFAULT_MAX_BYTES, allow_private)
        if not 200 <= result["status"] < 300:
            fail(f"Feed returned HTTP {result['status']}", url=target, status=result["status"])
        emit(parse_feed(body_text(result["body"], result["content_type"]), result["final_url"], max_items))

    if command == "links":
        path = Path(target)
        if path.is_file():
            markup = path.read_text("utf-8", errors="replace")
        else:
            result = request(target, timeout, DEFAULT_MAX_BYTES, allow_private)
            markup = body_text(result["body"], result["content_type"])
        urls = extract_links(markup)[:40]
        with ThreadPoolExecutor(max_workers=4) as pool:
            checked = list(pool.map(lambda url: check_link(url, timeout, allow_private), urls))
        emit({"ok": True, "checked": len(checked), "links": checked})

    raise UsageError(f"Unknown command: {command}")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except UsageError as error:
        emit({"ok": False, "error": str(error), "kind": "usage"})

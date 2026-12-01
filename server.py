"""Local web server and attributed RSS news API for Daily Rise."""

import argparse
import html
import json
import logging
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple


ROOT = Path(__file__).resolve().parent
FEEDS = {
    "technology": "https://feeds.bbci.co.uk/news/technology/rss.xml",
    "business": "https://feeds.bbci.co.uk/news/business/rss.xml",
    "world": "https://feeds.bbci.co.uk/news/world/rss.xml",
    "science": "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml",
}
CACHE_SECONDS = 300
MAX_FEED_BYTES = 1_000_000
STATIC_PATHS = {
    "/",
    "/index.html",
    "/app.js",
    "/literature.js",
    "/styles.css",
    "/service-worker.js",
    "/manifest.webmanifest",
    "/icon.svg",
}
_cache: Dict[str, Tuple[float, dict]] = {}
_cache_lock = threading.Lock()


class NewsUnavailable(Exception):
    """The configured news feed cannot provide usable items."""


class _TextOnly(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: List[str] = []

    def handle_data(self, data: str) -> None:
        self.parts.append(data)


def _plain_text(value: str) -> str:
    parser = _TextOnly()
    parser.feed(value)
    return re.sub(r"\s+", " ", html.unescape(" ".join(parser.parts))).strip()


def _bbc_link(value: str) -> bool:
    url = urllib.parse.urlsplit(value)
    return (
        url.scheme == "https"
        and url.hostname in ("www.bbc.co.uk", "www.bbc.com", "bbc.co.uk", "bbc.com")
        and not url.username
        and not url.password
    )


def parse_rss(xml_bytes: bytes, limit: int = 6) -> List[dict]:
    try:
        root = ET.fromstring(xml_bytes)
    except ET.ParseError as exc:
        raise NewsUnavailable("Invalid RSS response") from exc

    if root.tag != "rss":
        raise NewsUnavailable("Unexpected RSS format")

    items = []
    skipped = 0
    for item in root.findall("./channel/item"):
        title = _plain_text(item.findtext("title") or "")
        summary = _plain_text(item.findtext("description") or "")
        link = (item.findtext("link") or "").strip()
        published_text = item.findtext("pubDate")
        try:
            published = parsedate_to_datetime(published_text) if published_text else None
        except (TypeError, ValueError, IndexError):
            published = None

        if not title or not summary or not _bbc_link(link) or not published or not published.tzinfo:
            skipped += 1
            continue

        items.append(
            {
                "title": title,
                "summary": summary,
                "url": link,
                "publishedAt": published.astimezone(timezone.utc).isoformat(),
            }
        )

    if skipped:
        logging.warning("Skipped %d incomplete or invalid RSS items", skipped)
    if not items:
        raise NewsUnavailable("RSS response contains no usable news")
    items.sort(key=lambda item: item["publishedAt"], reverse=True)
    return items[:limit]


def fetch_feed(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "DailyRise/0.1"})
    with urllib.request.urlopen(request, timeout=8) as response:
        content = response.read(MAX_FEED_BYTES + 1)
    if len(content) > MAX_FEED_BYTES:
        raise NewsUnavailable("RSS response exceeds size limit")
    return content


def load_news(
    topic: str,
    fetch: Callable[[str], bytes] = fetch_feed,
    now: Optional[float] = None,
    refresh: bool = False,
) -> dict:
    if topic not in FEEDS:
        raise ValueError("Unsupported news topic")

    timestamp = time.monotonic() if now is None else now
    if not refresh:
        with _cache_lock:
            cached = _cache.get(topic)
            if cached and timestamp - cached[0] < CACHE_SECONDS:
                return cached[1]

    try:
        items = parse_rss(fetch(FEEDS[topic]))
    except (NewsUnavailable, OSError, urllib.error.URLError) as exc:
        logging.warning("Unable to load %s news: %s", topic, exc)
        raise NewsUnavailable("新闻暂时无法加载，请检查网络后重试。") from exc

    result = {
        "topic": topic,
        "source": "BBC News",
        "fetchedAt": datetime.now(timezone.utc).isoformat(),
        "items": items,
    }
    with _cache_lock:
        _cache[topic] = (timestamp, result)
    return result


class AppHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: object, **kwargs: object) -> None:
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; "
            "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
        )
        self.send_header("Permissions-Policy", "microphone=(self)")
        super().end_headers()

    def _json(self, status: int, data: dict) -> None:
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def do_GET(self) -> None:
        requested = urllib.parse.urlsplit(self.path)
        if requested.path == "/api/news":
            params = urllib.parse.parse_qs(requested.query, keep_blank_values=True)
            topics = params.get("topic", ["technology"])
            refresh = params.get("refresh", ["0"])
            if (
                len(topics) != 1
                or topics[0] not in FEEDS
                or len(refresh) != 1
                or refresh[0] not in ("0", "1")
            ):
                self._json(400, {"error": "请选择有效的新闻分类。"})
                return
            try:
                self._json(200, load_news(topics[0], refresh=refresh[0] == "1"))
            except NewsUnavailable as exc:
                self._json(503, {"error": str(exc)})
            return
        if requested.path.startswith("/api/"):
            self._json(404, {"error": "接口不存在。"})
            return
        if requested.path not in STATIC_PATHS:
            self.send_error(404)
            return
        super().do_GET()

    def do_HEAD(self) -> None:
        if urllib.parse.urlsplit(self.path).path not in STATIC_PATHS:
            self.send_error(404)
            return
        super().do_HEAD()


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Daily Rise on this computer")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Local port (default: 8765)")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    with ThreadingHTTPServer((args.host, args.port), AppHandler) as server:
        print(f"Daily Rise: http://{args.host}:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()

import io
import json
import sys
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import server


SAMPLE_RSS = b"""<?xml version="1.0"?>
<rss><channel>
  <item>
    <title>New &amp; useful discovery</title>
    <description>&lt;p&gt;A clear &lt;b&gt;English&lt;/b&gt; summary.&lt;/p&gt;</description>
    <link>https://www.bbc.co.uk/news/articles/example</link>
    <pubDate>Tue, 01 Dec 2026 00:21:48 GMT</pubDate>
  </item>
  <item>
    <title>Unsafe item</title>
    <description>Should not appear.</description>
    <link>https://bbc.co.uk.evil.example/story</link>
    <pubDate>Tue, 01 Dec 2026 00:21:48 GMT</pubDate>
  </item>
</channel></rss>"""


class NewsTests(unittest.TestCase):
    def setUp(self):
        server._cache.clear()

    def test_rss_extracts_plain_attributed_items_and_rejects_external_links(self):
        with self.assertLogs(level="WARNING"):
            items = server.parse_rss(SAMPLE_RSS)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["title"], "New & useful discovery")
        self.assertEqual(items[0]["summary"], "A clear English summary.")
        self.assertEqual(items[0]["url"], "https://www.bbc.co.uk/news/articles/example")
        self.assertEqual(items[0]["publishedAt"], "2026-12-01T00:21:48+00:00")

    def test_news_is_sorted_by_publication_time_before_limiting(self):
        rss = b"""<rss><channel>
          <item><title>Older</title><description>Older summary</description>
            <link>https://www.bbc.co.uk/news/older</link>
            <pubDate>Mon, 30 Nov 2026 10:00:00 GMT</pubDate></item>
          <item><title>Newer</title><description>Newer summary</description>
            <link>https://www.bbc.co.uk/news/newer</link>
            <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item>
        </channel></rss>"""
        self.assertEqual([item["title"] for item in server.parse_rss(rss, limit=1)], ["Newer"])

    def test_cache_expires_and_fetches_current_news_again(self):
        calls = []

        def fetch(url):
            calls.append(url)
            return SAMPLE_RSS

        with self.assertLogs(level="WARNING"):
            first = server.load_news("technology", fetch=fetch, now=100)
            cached = server.load_news("technology", fetch=fetch, now=399)
            updated = server.load_news("technology", fetch=fetch, now=400)
        self.assertIs(first, cached)
        self.assertIsNot(first, updated)
        self.assertEqual(calls, [server.FEEDS["technology"]] * 2)

    def test_manual_refresh_bypasses_cache(self):
        calls = []

        def fetch(url):
            calls.append(url)
            return SAMPLE_RSS

        with self.assertLogs(level="WARNING"):
            first = server.load_news("technology", fetch=fetch, now=100)
            refreshed = server.load_news("technology", fetch=fetch, now=101, refresh=True)
        self.assertIsNot(first, refreshed)
        self.assertEqual(len(calls), 2)

    def test_invalid_or_empty_feed_fails_explicitly(self):
        with self.assertRaises(server.NewsUnavailable):
            server.parse_rss(b"<html></html>")
        with self.assertRaises(server.NewsUnavailable):
            server.parse_rss(b"<rss><channel></channel></rss>")
        with self.assertLogs(level="WARNING"):
            with self.assertRaisesRegex(server.NewsUnavailable, "新闻暂时无法加载"):
                server.load_news("technology", fetch=lambda _: b"bad xml", now=100)


class ApiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.AppHandler)
        cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.http.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.thread.join()

    def test_invalid_topic_returns_json_error(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(self.base + "/api/news?topic=invalid")
        self.assertEqual(caught.exception.code, 400)
        self.assertIn("error", json.load(caught.exception))

    def test_invalid_refresh_returns_json_error(self):
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(self.base + "/api/news?topic=world&refresh=maybe")
        self.assertEqual(caught.exception.code, 400)

    def test_feed_outage_returns_503_instead_of_sample_news(self):
        with patch.object(server, "load_news", side_effect=server.NewsUnavailable("暂时不可用")):
            with self.assertRaises(urllib.error.HTTPError) as caught:
                urllib.request.urlopen(self.base + "/api/news?topic=world")
        self.assertEqual(caught.exception.code, 503)
        self.assertEqual(json.load(caught.exception), {"error": "暂时不可用"})

    def test_server_only_exposes_app_assets(self):
        for path in ("/server.py", "/tests/test_server.py"):
            with self.subTest(path=path):
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    urllib.request.urlopen(self.base + path)
                self.assertEqual(caught.exception.code, 404)
        request = urllib.request.Request(self.base + "/server.py", method="HEAD")
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request)
        self.assertEqual(caught.exception.code, 404)


class CommandLineTests(unittest.TestCase):
    def test_container_host_override_keeps_local_default(self):
        for arguments, address in (
            ([], ("127.0.0.1", 8765)),
            (["--host", "0.0.0.0", "--port", "0"], ("0.0.0.0", 0)),
        ):
            with self.subTest(arguments=arguments):
                with patch.object(sys, "argv", ["server.py", *arguments]):
                    with patch.object(server, "ThreadingHTTPServer") as http:
                        with patch("sys.stdout", new_callable=io.StringIO):
                            server.main()
                http.assert_called_once_with(address, server.AppHandler)


if __name__ == "__main__":
    unittest.main()

"""Dev server for Nine Jobs.

Plain `python -m http.server` lets the browser cache style.css / js/*.js, which
means an edit to the CSS can silently not show up while the freshly-reloaded
HTML does. That mismatch renders a broken layout that looks like a code bug.
This server sends no-store on everything so a plain reload is always truthful.

    python serve.py [port]
"""

import socket
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parent


def lan_ip():
    """This machine's address on the local network, for testing from a phone."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))     # no packets sent; just picks the route
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


class NoCacheHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    # Suppress conditional-GET 304s entirely.
    def send_head(self):
        self.headers.replace_header("If-Modified-Since", "") if "If-Modified-Since" in self.headers else None
        if "If-None-Match" in self.headers:
            del self.headers["If-None-Match"]
        if "If-Modified-Since" in self.headers:
            del self.headers["If-Modified-Since"]
        return super().send_head()

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8777
    handler = partial(NoCacheHandler, directory=str(ROOT))
    # Bind every interface, not just loopback, so a phone or iPad on the same
    # Wi-Fi can reach it. Dev only — this is not a server to expose anywhere.
    with ThreadingHTTPServer(("0.0.0.0", port), handler) as httpd:
        print(f"Nine Jobs dev server (no-store)")
        print(f"  this machine -> http://127.0.0.1:{port}")
        ip = lan_ip()
        if ip:
            print(f"  phone / iPad -> http://{ip}:{port}   (same Wi-Fi)")
        httpd.serve_forever()


if __name__ == "__main__":
    main()

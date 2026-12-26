"""Local Alpha Tross: the web app and the API on http://localhost:3000, with throwaway data.

    python dev/server.py

Sign-in is replaced by two test people. Never expose this server: anyone can be anyone.
"""
import json
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.parse import parse_qsl, urlsplit

sys.path.insert(0, str(Path(__file__).parent))
import local_aws  # noqa: E402  (sets the environment before boto3 loads)
from moto import mock_aws  # noqa: E402

PORT = 3000
WEB = local_aws.ROOT / "web/dist"
PEOPLE = {"minji": "Minji", "junho": "Junho"}
CONFIG = {
    "apiUrl": "/api",
    "mcpUrl": f"http://localhost:{PORT}/api/mcp",
    "mcpClientId": "local-dev",
    "devUsers": PEOPLE,
}
lock = Lock()


def claims_from(header: str | None) -> dict | None:
    name = (header or "").removeprefix("Bearer dev:")
    if name not in PEOPLE:
        return None
    return {"sub": f"dev-{name}", "name": PEOPLE[name], "email": f"{name}@example.com", "email_verified": "true"}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    def _send(self, status, headers, body: bytes):
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _api(self):
        url = urlsplit(self.path)
        if not url.path.startswith("/api/"):
            return self.send_error(404)
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode() or None
        with lock:
            result = local_aws.invoke(self.command, url.path[4:], claims_from(self.headers.get("Authorization")),
                                      dict(parse_qsl(url.query)), body)
        self._send(result["statusCode"], result.get("headers", {}), result["body"].encode())

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/config.js":
            script = f"window.ALPHA_TROSS = {json.dumps(CONFIG)};"
            return self._send(200, {"Content-Type": "text/javascript; charset=utf-8"}, script.encode())
        if path.startswith("/api/"):
            return self._api()
        super().do_GET()

    do_POST = do_PUT = _api

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    if not (WEB / "index.html").exists():
        sys.exit("Build the web app first: cd web && npm install && npm run build")
    with mock_aws():
        local_aws.create_storage()
        print(f"Alpha Tross: http://localhost:{PORT}", flush=True)
        ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()

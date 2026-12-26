"""Production adapter. Run behind an HTTPS proxy with one threaded worker."""

import os
from http import HTTPStatus
from ipaddress import ip_address
from urllib.parse import urlsplit

from server import Application, configure


class WSGIRequest(Application):
    secure_cookie = True

    def __init__(self, environ, start_response, origin, trusted_proxy=None):
        self.origin = origin
        self.start_response = start_response
        self.path = environ.get("PATH_INFO") or "/"
        if environ.get("QUERY_STRING"):
            self.path += "?" + environ["QUERY_STRING"]
        self.rfile = environ["wsgi.input"]
        self.headers = {
            "Host": environ.get("HTTP_HOST", ""),
            "Origin": environ.get("HTTP_ORIGIN", ""),
            "Cookie": environ.get("HTTP_COOKIE", ""),
            "Authorization": environ.get("HTTP_AUTHORIZATION", ""),
            "Content-Length": environ.get("CONTENT_LENGTH", ""),
            "Content-Type": environ.get("CONTENT_TYPE", ""),
            "Accept-Encoding": environ.get("HTTP_ACCEPT_ENCODING", ""),
            "If-None-Match": environ.get("HTTP_IF_NONE_MATCH", ""),
        }
        address = environ.get("REMOTE_ADDR", "")
        if trusted_proxy and address == trusted_proxy:
            try:
                address = str(ip_address(environ.get("HTTP_X_REAL_IP", "")))
            except ValueError:
                pass
        self.client_address = (address, 0)

    def hosts(self):
        return {urlsplit(self.origin).netloc}

    def origins(self):
        return {self.origin}

    def base_url(self):
        return self.origin

    def transmit(self, status, headers, body):
        self.start_response(f"{status} {HTTPStatus(status).phrase}", headers)
        self.response = [body]


def create_application(origin, *, trusted_proxy=None):
    """Create an adapter for the configured storefront origin."""
    parts = urlsplit(origin)
    if (parts.scheme != "https" or not parts.hostname or parts.username is not None
            or parts.password is not None or (parts.path, parts.query, parts.fragment) != ("", "", "")):
        raise ValueError("KIP_PUBLIC_ORIGIN must be an HTTPS origin without a trailing slash.")
    if trusted_proxy:
        trusted_proxy = str(ip_address(trusted_proxy))

    def app(environ, start_response):
        request = WSGIRequest(environ, start_response, origin, trusted_proxy)
        method = environ.get("REQUEST_METHOD", "GET")
        if method in ("GET", "HEAD", "POST"):
            request.handle_route(post=method == "POST")
        else:
            request.send_json({"error": "Метод не поддерживается."}, 405, {"Allow": "GET, HEAD, POST"})
        return [] if method == "HEAD" else request.response

    return app


def production():
    origin=os.environ["KIP_PUBLIC_ORIGIN"]
    database=os.environ["KIP_DB_PATH"]
    app=create_application(origin,trusted_proxy=os.getenv("KIP_TRUSTED_PROXY"))
    configure(db=database, plan=os.getenv("KIP_PLAN") or "plus")
    return app

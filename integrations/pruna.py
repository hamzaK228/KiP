"""HTTP adapter for the Pruna P-Image-Try-On API."""

import base64
import json
import time
import urllib.request
import uuid

from urllib.parse import urlsplit

from intake import safe_image

BASE = "https://api.pruna.ai"
IMAGE_LIMIT = 8 * 1024 * 1024
JSON_LIMIT = 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect())


def _url(value, prefix):
    if not isinstance(value, str) or len(value) > 2048:
        raise ValueError("Invalid Pruna URL")
    parts = urlsplit(value)
    if parts.scheme != "https" or parts.netloc != "api.pruna.ai" or not parts.path.startswith(prefix):
        raise ValueError("Unexpected Pruna URL")
    return value


def _read(path_or_url, key, data=None, *, headers=None, timeout=12, limit=JSON_LIMIT):
    url = BASE + path_or_url if path_or_url.startswith("/") else path_or_url
    _url(url, "/v1/")
    request = urllib.request.Request(url, data=data, headers={"apikey": key, **(headers or {})})
    with OPENER.open(request, timeout=timeout) as response:
        raw = response.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("Pruna response exceeded the size limit")
    return raw


def _upload(image, key):
    boundary = "kip-" + uuid.uuid4().hex
    head = f'--{boundary}\r\nContent-Disposition: form-data; name="content"; filename="photo.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'
    body = head.encode() + image + f"\r\n--{boundary}--\r\n".encode()
    payload = json.loads(_read("/v1/files", key, body, headers={"Content-Type": "multipart/form-data; boundary=" + boundary}))
    return _url(payload["urls"]["get"], "/v1/files/")


def generate(person, garment, key, *, turbo=True, prompt=None):
    person_url = _upload(person, key)
    sources = garment if isinstance(garment, list) else [garment]
    urls = [_upload(source, key) for source in sources]
    body = json.dumps({
        "input": {
            "person_image": person_url,
            "garment_images": urls,
            **({"prompt": prompt} if prompt else {}),
            "turbo": turbo,
            "output_format": "jpg",
        }
    }).encode()
    result = json.loads(_read("/v1/predictions", key, body, headers={
        "Content-Type": "application/json", "Model": "p-image-try-on", "Try-Sync": "true",
    }, timeout=30))
    deadline = time.monotonic() + 24
    if result.get("status") in (None, "starting", "processing") and result.get("get_url"):
        status_url = _url(result["get_url"], "/v1/predictions/status/")
        while result.get("status") in (None, "starting", "processing"):
            if time.monotonic() >= deadline:
                raise TimeoutError("Pruna result timed out")
            time.sleep(1)
            result = json.loads(_read(status_url, key, timeout=5))
    if result.get("status") != "succeeded":
        raise ValueError("Pruna could not produce a try-on")
    download = _url(result.get("generation_url"), "/v1/predictions/delivery/")
    raw = _read(download, key, limit=IMAGE_LIMIT)
    jpeg = safe_image(raw, limit=IMAGE_LIMIT)
    return "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")

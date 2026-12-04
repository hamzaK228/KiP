import base64
import io
import json
import tempfile
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from wsgiref.util import setup_testing_defaults

import server
import store
from commerce.tryon_budget import QuotaReached, reserve
from intake import safe_image
from integrations import pruna
from wsgi import create_application


class StorefrontTests(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.root = Path(temporary)
        self.enterContext(patch.object(store, "DB", self.root / "shop.sqlite"))
        self.enterContext(patch.multiple(server, DEMO=True, PLAN="plus", TRYON_MONTHLY_LIMIT=10_000, TRYON_TURBO=True))
        self.enterContext(patch.dict("os.environ", {server.ai.PHOTO_KEY: "", server.ai.STYLE_KEY: ""}))
        self.enterContext(patch.object(server, "PRIVATE_MEDIA", self.root / "private_media"))
        store.initialize(demo=True)
        self.app = create_application("https://shop.example.com")

    def request(self, path, data=None, *, cookie=None, origin="https://shop.example.com", host="shop.example.com", method=None):
        environ = {}
        setup_testing_defaults(environ)
        route, _, query = path.partition("?")
        raw = json.dumps(data).encode() if data is not None else b""
        environ.update({
            "PATH_INFO": route, "QUERY_STRING": query,
            "REQUEST_METHOD": method or ("POST" if data is not None else "GET"),
            "HTTP_HOST": host, "HTTP_ORIGIN": origin, "HTTP_COOKIE": cookie or "",
            "CONTENT_TYPE": "application/json", "CONTENT_LENGTH": str(len(raw)), "wsgi.input": io.BytesIO(raw),
        })
        captured = {}
        def start(status, headers):
            captured.update(status=int(status.split()[0]), headers=dict(headers))
        body = b"".join(self.app(environ, start))
        return captured["status"], captured["headers"], body

    def demo_cookie(self, role):
        status, headers, _ = self.request("/api/demo", {"role": role})
        self.assertEqual(status, 200)
        self.assertIn("Secure", headers["Set-Cookie"])
        return headers["Set-Cookie"].split(";")[0]

    def test_public_media_and_checkouts(self):
        self.assertEqual(self.request("/")[0], 200)
        self.assertEqual(self.request("/media/graphite.webp")[2], (server.PUBLIC / "media/sample-photo.webp").read_bytes())
        self.assertEqual(self.request("/private_media/graphite.webp")[0], 404)
        self.assertEqual(self.request("/api/demo", {"role": "staff"}, origin="https://elsewhere.example")[0], 403)
        self.assertEqual(self.request("/", host="elsewhere.example")[0], 421)
        self.assertEqual(self.request("/", method="HEAD")[2], b"")

    def test_delivery_request_and_purchase_keep_one_code(self):
        status, _, body = self.request("/api/look-request", {
            "request_key": str(uuid.uuid4()), "fulfillment": "delivery", "time": "не включать",
            "items": [{"sku": "KIP-STONE", "size": "M"}, {"sku": "KIP-GRAPHITE", "size": "XL"}],
        })
        self.assertEqual(status, 200)
        item = json.loads(body)
        self.assertIn("условия доставки", item["text"])
        self.assertNotIn("не включать", item["text"])
        self.assertIn("KIP-STONE", item["text"])
        self.assertIn("KIP-GRAPHITE", item["text"])
        code = item["code"]
        self.assertEqual(self.request("/api/request/whatsapp", {"code": code})[0], 200)
        self.assertEqual(self.request("/api/request/whatsapp", {"code": code})[0], 200)
        staff = self.demo_cookie("staff")
        status, _, _ = self.request("/api/team/purchase", {"code": code, "skus": ["KIP-STONE"]}, cookie=staff)
        self.assertEqual(status, 200)
        status, _, body = self.request("/api/team/metrics?code=" + code, cookie=staff)
        self.assertEqual(status, 200)
        report = json.loads(body)
        self.assertEqual(report["totals"], {"request": 1, "purchase": 1, "whatsapp": 1})
        self.assertEqual(next(r for r in report["products"] if r["sku"] == "KIP-STONE")["sales"], 1)
        self.assertEqual(next(r for r in report["products"] if r["sku"] == "KIP-GRAPHITE")["sales"], 0)

    def test_paid_request_requires_buyer_consent_and_real_garment_file(self):
        photo = (server.PUBLIC / "media/sample-photo.webp").read_bytes()
        src = server.PRIVATE_MEDIA / "graphite.webp"
        src.parent.mkdir()
        payload = {"consent": True, "sku": "KIP-GRAPHITE", "photo": base64.b64encode(photo).decode()}
        with patch.dict("os.environ", {server.ai.PHOTO_KEY: "mock-key"}), patch.object(pruna, "generate", return_value="fake") as generate:
            self.assertEqual(self.request("/api/photo", payload)[0], 401)
            buyer = self.demo_cookie("buyer")
            staff = self.demo_cookie("staff")
            self.assertEqual(self.request("/api/photo", {**payload, "consent": False}, cookie=buyer)[0], 400)
            self.assertEqual(self.request("/api/photo", payload, cookie=staff)[0], 403)
            self.assertEqual(self.request("/api/photo", payload, cookie=buyer)[0], 400)
            generate.assert_not_called()
            src.write_bytes(photo)
            self.assertEqual(self.request("/api/photo", payload, cookie=buyer)[0], 200)
            self.assertEqual(self.request("/api/photo", payload, cookie=buyer)[0], 429)
            generate.assert_called_once()
            self.assertTrue(generate.call_args.kwargs["turbo"])

    def test_monthly_cap_is_atomic_across_threads(self):
        moment = datetime(2026, 12, 1, 6, tzinfo=timezone.utc)
        def attempt(uid):
            try:
                with store.database() as conn:
                    reserve(conn, uid, 8, 16, now=moment)
                return True
            except QuotaReached:
                return False
        with ThreadPoolExecutor(max_workers=5) as pool:
            accepted = list(pool.map(attempt, range(12)))
        self.assertEqual(sum(accepted), 2)
        with store.database() as conn:
            self.assertEqual(conn.execute("SELECT SUM(cost_milliusd) FROM tryon_usage").fetchone()[0], 16)

    def test_next_calendar_month_does_not_reset_weekly_limit(self):
        moment = datetime(2026, 12, 31, 17, 59, tzinfo=timezone.utc)
        with store.database() as conn:
            reserve(conn, 1, 8, 8, now=moment)
        with store.database() as conn:
            reserve(conn, 2, 8, 8, now=moment + timedelta(minutes=2))
        with self.assertRaisesRegex(QuotaReached, "7 дней"):
            with store.database() as conn:
                reserve(conn, 1, 8, 16, now=moment + timedelta(minutes=2))

    def test_failed_attempt_still_counts_if_charge_is_uncertain(self):
        jpeg = safe_image((server.PUBLIC / "media/sample-photo.webp").read_bytes())
        server.PRIVATE_MEDIA.mkdir()
        (server.PRIVATE_MEDIA / "graphite.webp").write_bytes(jpeg)
        buyer = self.demo_cookie("buyer")
        payload = {"consent": True, "sku": "KIP-GRAPHITE", "photo": base64.b64encode(jpeg).decode()}
        with patch.dict("os.environ", {server.ai.PHOTO_KEY: "mock-key"}), patch.object(pruna, "generate", side_effect=TimeoutError) as generate:
            self.assertEqual(self.request("/api/photo", payload, cookie=buyer)[0], 502)
            self.assertEqual(self.request("/api/photo", payload, cookie=buyer)[0], 429)
            generate.assert_called_once()

    def test_provider_wire_uses_turbo_and_validated_delivery_response(self):
        jpeg = safe_image((server.PUBLIC / "media/sample-photo.webp").read_bytes())
        person = "https://api.pruna.ai/v1/files/person"
        garment = "https://api.pruna.ai/v1/files/garment"
        delivery = "https://api.pruna.ai/v1/predictions/delivery/result.jpg"
        def response(payload):
            return json.dumps(payload).encode()
        with patch.object(pruna, "_read", side_effect=[
            response({"urls": {"get": person}}), response({"urls": {"get": garment}}),
            response({"status": "succeeded", "generation_url": delivery}), jpeg,
        ]) as read:
            actual = pruna.generate(jpeg, jpeg, "mock-key")
        self.assertTrue(actual.startswith("data:image/jpeg;base64,"))
        self.assertIn(b'name="content"', read.call_args_list[0].args[2])
        self.assertEqual(json.loads(read.call_args_list[2].args[2])["input"], {
            "person_image": person, "garment_images": [garment], "turbo": True, "output_format": "jpg",
        })
        self.assertEqual(read.call_args_list[3].args[0], delivery)
        with self.assertRaises(ValueError):
            pruna._url("https://elsewhere.example/v1/predictions/delivery/result.jpg", "/v1/predictions/delivery/")


if __name__ == "__main__":
    unittest.main()

import base64
import io
import json
import tempfile
import unittest
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from wsgiref.util import setup_testing_defaults

from openpyxl import load_workbook

import intake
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

    def test_staff_request_list_filters_pages_and_finds_old_requests_by_code(self):
        route = "/api/team/requests"
        self.assertEqual(self.request(route)[0], 401)
        self.assertEqual(self.request(route, cookie=self.demo_cookie("buyer"))[0], 403)
        staff = self.demo_cookie("staff")
        status, _, body = self.request("/api/look-request", {
            "request_key": str(uuid.uuid4()),
            "items": [{"sku": "KIP-STONE", "size": "M"}, {"sku": "KIP-GRAPHITE", "size": "XL"}],
        })
        self.assertEqual(status, 200)
        code = json.loads(body)["code"]
        with store.database() as conn:
            conn.execute("UPDATE events SET created=1 WHERE code=?", (code,))
            for index in range(21):
                store.record(conn, "request", "KIP-STONE", "M", f"TEST-{index}")
        first_page = json.loads(self.request(route, cookie=staff)[2])
        self.assertEqual(len(first_page["requests"]), 20)
        second_page = json.loads(self.request(route + f"?before={first_page['next']}", cookie=staff)[2])
        self.assertEqual(len(second_page["requests"]), 2)
        self.assertIsNone(second_page["next"])
        request = json.loads(self.request(route + "?code=" + code.lower(), cookie=staff)[2])["requests"][0]
        self.assertEqual(request["code"], code)
        self.assertEqual([item["size"] for item in request["items"]], ["M", "XL"])
        self.assertFalse(request["whatsapp"])
        self.assertEqual(self.request("/api/request/whatsapp", {"code": code})[0], 200)
        self.assertEqual(self.request("/api/team/purchase", {"code": code, "skus": ["KIP-STONE"]}, cookie=staff)[0], 200)
        done = json.loads(self.request(route + "?state=purchased", cookie=staff)[2])["requests"]
        self.assertEqual([item["code"] for item in done], [code])
        self.assertTrue(done[0]["whatsapp"])
        self.assertEqual([item["purchased"] for item in done[0]["items"]], [1, 0])
        self.assertEqual(json.loads(self.request(route + "?state=open&code=" + code, cookie=staff)[2])["requests"], [])
        self.assertEqual(self.request(route + "?before=abc", cookie=staff)[0], 400)

    def test_buyer_history_owns_message_and_reads_staff_status(self):
        history = "/api/account/requests"
        owner = self.demo_cookie("buyer")
        staff = self.demo_cookie("staff")
        status, headers, _ = self.request("/api/register", {
            "name": "Второй покупатель", "email": "another@example.com", "password": "example-only-password",
        })
        self.assertEqual(status, 200)
        stranger = headers["Set-Cookie"].split(";")[0]
        self.assertEqual(self.request(history)[0], 401)
        self.assertEqual(self.request(history, cookie=staff)[0], 403)
        data = {"request_key": str(uuid.uuid4()), "items": [{"sku": "KIP-GRAPHITE", "size": "XL"}]}
        status, _, body = self.request("/api/look-request", data, cookie=owner)
        self.assertEqual(status, 200)
        look = json.loads(body)
        self.assertEqual(self.request("/api/look-request", data, cookie=stranger)[0], 409)
        self.assertEqual(json.loads(self.request("/api/look-request", data, cookie=owner)[2]), look)
        foreign_data = {**data, "request_key": str(uuid.uuid4())}
        self.assertEqual(self.request("/api/look-request", foreign_data)[0], 200)
        self.assertEqual(self.request("/api/look-request", foreign_data, cookie=owner)[0], 409)
        self.assertEqual(json.loads(self.request(history, cookie=stranger)[2])["requests"], [])
        editor = "/api/team/request-status"
        update = {"code": look["code"], "status": "ready"}
        self.assertEqual(self.request(editor, update, cookie=owner)[0], 403)
        self.assertEqual(self.request(editor, {**update, "status": "invented"}, cookie=staff)[0], 400)
        self.assertEqual(self.request(editor, update, cookie=staff)[0], 200)
        own = json.loads(self.request(history, cookie=owner)[2])["requests"]
        self.assertEqual(len(own), 1)
        self.assertEqual(own[0]["text"], look["text"])
        self.assertEqual(own[0]["code"], look["code"])
        self.assertEqual(own[0]["status"], "ready")
        listed = json.loads(self.request("/api/team/requests?state=ready", cookie=staff)[2])["requests"]
        self.assertEqual([request["code"] for request in listed], [look["code"]])
        self.assertFalse(listed[0]["purchased"])

    def test_fast_product_saves_all_sizes_atomically(self):
        staff = self.demo_cookie("staff")
        sku = "TEST-COTTON"
        data = {"sku":sku,"name":"Рубашка Cotton","category":"shirt","color":"Белый","price":3500,
                "variants":[{"size":"M","stock":7,"chest_cm":110},{"size":"L","stock":0,"chest_cm":115}]}
        route = "/api/team/save"
        self.assertEqual(self.request(route, data)[0], 401)
        bad = {**data,"variants":[data["variants"][0],{"size":"L","stock":-1}]}
        self.assertEqual(self.request(route,bad,cookie=staff)[0], 400)
        with store.database() as conn:
            self.assertIsNone(store.find_product(conn,sku))
        duplicate_variants = {**data,"variants":[data["variants"][0],{**data["variants"][0],"size":"m"}]}
        self.assertEqual(self.request(route,duplicate_variants,cookie=staff)[0], 400)
        data["photo"] = base64.b64encode((server.PUBLIC / "media/sample-photo.webp").read_bytes()).decode()
        status, _, body = self.request(route,data,cookie=staff)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"sku":sku,"sizes":2})
        self.assertEqual(self.request(route,{**data,"price":10},cookie=staff)[0], 409)
        with store.database() as conn:
            saved = store.find_product(conn,sku)
        self.assertEqual(saved["price"], 3500)
        self.assertEqual([(v["size"],v["stock"],v["chest"]) for v in saved["variants"]],[('M',7,110),('L',0,115)])
        self.assertEqual(self.request(saved["photo"])[0], 200)

    def test_upgrade_existing_requests_preserves_guest_history_boundary(self):
        other_db = self.root / "legacy.sqlite"
        with patch.object(store,"DB",other_db):
            with store.database() as conn:
                conn.execute("CREATE TABLE look_requests(code TEXT PRIMARY KEY,request_key TEXT NOT NULL UNIQUE,text TEXT NOT NULL)")
                conn.execute("INSERT INTO look_requests VALUES(?,?,?)",("KIP-OLD","old","Original text"))
            store.initialize(demo=True)
            store.initialize(demo=True)
            with store.database() as conn:
                original = conn.execute("SELECT code,text,buyer_id FROM look_requests").fetchone()
                self.assertEqual(tuple(original), ("KIP-OLD","Original text",None))

    def test_supplier_mapping_persists_by_headers_and_publishes_with_example_photos(self):
        staff = self.demo_cookie("staff")
        columns_route = "/api/team/import-columns"
        self.assertEqual(self.request("/api/team/example-table")[0], 401)
        self.assertEqual(self.request(columns_route, {}, cookie=self.demo_cookie("buyer"))[0], 403)
        _, _, table = self.request("/api/team/example-table", cookie=staff)
        status, _, photos = self.request("/api/team/example-photos", cookie=staff)
        self.assertEqual(status, 200)
        with zipfile.ZipFile(io.BytesIO(photos)) as archive:
            self.assertEqual(set(archive.namelist()), {"KIP-DEMO-JACKET.webp","KIP-DEMO-SHIRT.webp"})

        encoded = lambda raw: base64.b64encode(raw).decode()
        payload = {"name":"supplier.xlsx","table":encoded(table)}
        code, _, body = self.request(columns_route,payload,cookie=staff)
        self.assertEqual(code, 200)
        info = json.loads(body)
        self.assertFalse(info["saved"])
        self.assertNotIn("sku",info["mapping"])
        keys = {column["label"]:column["key"] for column in info["columns"]}
        selections = {"sku":"Код модели","name":"Товар поставщика","category":"Группа","color":"Оттенок","stock":"Свободно на складе"}
        mapping = {**info["mapping"],**{field:keys[label] for field,label in selections.items()}}
        preview = {**payload,"signature":info["signature"],"mapping":mapping,"photos":encoded(photos),"remember":True}
        self.assertEqual(self.request("/api/team/preview",{**preview,"signature":"different"},cookie=staff)[0], 400)
        self.assertEqual(self.request("/api/team/preview",{**preview,"mapping":{**mapping,"stock":mapping["price"]}},cookie=staff)[0], 400)
        code, _, body = self.request("/api/team/preview",preview,cookie=staff)
        self.assertEqual(code, 200)
        draft = json.loads(body)
        self.assertTrue(draft["mapping_saved"])
        self.assertEqual(draft["errors"], [])
        self.assertEqual(set(row["image"] for row in draft["rows"]),{"kip-demo-jacket.webp","kip-demo-shirt.webp"})
        with store.database() as conn:
            self.assertIsNone(store.find_product(conn,"KIP-DEMO-JACKET"))
        self.assertEqual(self.request("/api/team/publish",{"batch":draft["batch"]},cookie=staff)[0],200)
        with store.database() as conn:
            saved = store.find_product(conn,"KIP-DEMO-JACKET")
        self.assertEqual([(v["size"],v["stock"]) for v in saved["variants"]],[("M",4),("L",2)])
        self.assertEqual(self.request(saved["photo"])[0],200)

        source = load_workbook(io.BytesIO(table),read_only=True,data_only=True)
        values = list(source.active.values)
        source.close()
        reversed_table = intake.workbook_bytes("Другой порядок",tuple(reversed(values[0])),[tuple(reversed(row)) for row in values[1:]])
        store.initialize(demo=True)
        new_payload = {"name":"reordered.xlsx","table":encoded(reversed_table)}
        other_session = self.demo_cookie("staff")
        saved_info = json.loads(self.request(columns_route,new_payload,cookie=other_session)[2])
        self.assertTrue(saved_info["saved"])
        self.assertEqual(saved_info["signature"],info["signature"])
        self.assertEqual(saved_info["mapping"],mapping)
        reordered = json.loads(self.request("/api/team/preview",{**preview,**new_payload},cookie=other_session)[2])
        self.assertEqual(reordered["rows"],draft["rows"])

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

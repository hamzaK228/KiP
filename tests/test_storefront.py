import base64
import gzip
import io
import json
import re
import sqlite3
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
from PIL import Image

import intake
import server
import store
from commerce.tryon_budget import QuotaReached, reserve
from intake import safe_image
from integrations import pruna
from scripts import accounts, backup
from wsgi import create_application, production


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

    def request(self, path, data=None, *, cookie=None, origin="https://shop.example.com", host="shop.example.com", method=None,
                raw=None, extra=None):
        environ = {}
        setup_testing_defaults(environ)
        route, _, query = path.partition("?")
        if raw is None:
            raw = json.dumps(data).encode() if data is not None else b""
        environ.update({
            "PATH_INFO": route, "QUERY_STRING": query,
            "REQUEST_METHOD": method or ("POST" if data is not None else "GET"),
            "HTTP_HOST": host, "HTTP_ORIGIN": origin, "HTTP_COOKIE": cookie or "",
            "CONTENT_TYPE": "application/json", "CONTENT_LENGTH": str(len(raw)), "wsgi.input": io.BytesIO(raw),
            **(extra or {}),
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

    def test_photo_validates_both_sizes_and_reserves_for_both_garments(self):
        sample = (server.PUBLIC / "media/sample-photo.webp").read_bytes()
        server.PRIVATE_MEDIA.mkdir()
        for name in ("graphite.webp", "stone.webp"):
            (server.PRIVATE_MEDIA / name).write_bytes(sample)
        buyer = self.demo_cookie("buyer")
        jacket = {"sku": "KIP-GRAPHITE", "size": "M"}
        shirt = {"sku": "KIP-STONE", "size": "M"}
        payload = {"consent": True, "items": [jacket, shirt], "photo": base64.b64encode(sample).decode()}
        with patch.dict("os.environ", {server.ai.PHOTO_KEY: "mock-key"}), patch.object(pruna, "generate", return_value="fake") as generate:
            def submit(items):
                return self.request("/api/photo", {**payload, "items": items}, cookie=buyer)[0]
            self.assertEqual(submit([jacket, jacket]), 400)
            self.assertEqual(submit([shirt, dict(jacket, size="L")]), 409)
            self.assertEqual(submit([shirt, jacket, jacket]), 400)
            with patch.object(server, "TRYON_MONTHLY_LIMIT", 15):
                self.assertEqual(submit([jacket, shirt]), 429)
            generate.assert_not_called()
            self.assertEqual(submit([jacket, shirt]), 200)
            generate.assert_called_once()
            self.assertEqual(len(generate.call_args.args[1]), 2)
            self.assertEqual(generate.call_args.kwargs["prompt"], "the jacket from image 1 and the shirt from image 2")
            with store.database() as conn:
                self.assertEqual(conn.execute("SELECT SUM(cost_milliusd) FROM tryon_usage").fetchone()[0], 16)
            self.assertEqual(submit([shirt]), 429)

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

    def test_stylist_saves_outfit_and_favorites_together(self):
        route = "/api/account/outfits"
        buyer = self.demo_cookie("buyer")
        staff = self.demo_cookie("staff")
        look = {"id":"KIP-BORDEAUX,KIP-STONE", "style":"smart", "size":"M", "budget":22000,
                "occasion":"date", "colors":["earth","accent"]}
        self.assertEqual(self.request(route)[0], 401)
        self.assertEqual(self.request(route,look,cookie=staff)[0], 403)
        for change, expected in [({"id":"KIP-STONE,KIP-STONE"},400), ({"size":"XXL"},409),
                                 ({"budget":21000},409), ({"id":"NO-SUCH-SKU"},409)]:
            self.assertEqual(self.request(route,look|change,cookie=buyer)[0],expected)
        self.assertEqual(json.loads(self.request("/api/favorites",cookie=buyer)[2])["skus"],[])
        for _ in range(2):
            self.assertEqual(self.request(route,look,cookie=buyer)[0],200)
        another_session = self.demo_cookie("buyer")
        self.assertEqual(json.loads(self.request(route,cookie=another_session)[2])["looks"],[look])
        _, headers, _ = self.request("/api/register", {"name":"Sample","email":"sample@example.org",
                                                       "password":"example-only-password"})
        stranger = headers["Set-Cookie"].split(";")[0]
        self.assertEqual(json.loads(self.request(route,cookie=stranger)[2])["looks"],[])
        self.assertEqual(self.request(route,{"id":look["id"],"remove":True},cookie=buyer)[0],200)
        self.assertEqual(json.loads(self.request(route,cookie=another_session)[2])["looks"],[])
        skus = json.loads(self.request("/api/favorites",cookie=buyer)[2])["skus"]
        self.assertEqual(sorted(skus), look["id"].split(","))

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

    def test_supplier_preview_blocks_ambiguous_product_photo(self):
        staff = self.demo_cookie("staff")
        photos = self.request("/api/team/example-photos", cookie=staff)[2]
        raw = ("sku,name,category,color,price,size,stock,image\n"
               "KIP-ONE,One,outer,Graphite,9800,M,4,KIP-DEMO-JACKET.webp\n"
               "KIP-ONE,One,outer,Graphite,9800,L,2,KIP-DEMO-SHIRT.webp\n"
               "KIP-TWO,Two,shirt,Stone,5300,L,invalid,KIP-DEMO-SHIRT.webp\n").encode()
        data = {"name":"bad.csv", "table":base64.b64encode(raw).decode(), "photos":base64.b64encode(photos).decode()}
        status, _, body = self.request("/api/team/preview",data,cookie=staff)
        self.assertEqual(status, 200)
        draft = json.loads(body)
        self.assertFalse(draft["batch"])
        self.assertEqual([err["line"] for err in draft["errors"]], [3,4])
        self.assertIn("разные фотографии",draft["errors"][0]["message"])
        self.assertIn("Остаток",draft["errors"][1]["message"])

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
        self.assertEqual(set(draft["thumbnails"]), {row["sku"] for row in draft["rows"]})
        for encoded_thumb in draft["thumbnails"].values():
            with Image.open(io.BytesIO(base64.b64decode(encoded_thumb))) as thumb:
                self.assertEqual(thumb.format, "JPEG")
                self.assertLessEqual(max(thumb.size), 144)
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

    def test_malformed_requests_get_a_json_error(self):
        broken = {
            "surrogate": b'{"email":"a@b.kg","password":"long-enough-1","name":"\\ud800"}',
            "deep nesting": b'{"name":' + b"[" * 200_000 + b"]" * 200_000 + b"}",
            "raw surrogate": b'{"email":"a@b.kg","password":"long-enough-1","name":"\xed\xa0\x80"}',
            "not json": b"{", "wrong type": b"[]", "bad encoding": b'{"name":"\xff"}',
        }
        for label, raw in broken.items():
            with self.subTest(label):
                status, headers, body = self.request("/api/register", method="POST", raw=raw)
                self.assertEqual(status, 400)
                self.assertTrue(json.loads(body)["error"])
        self.assertEqual(self.request("/api/stylist", {"occasion": ["office"], "budget": 9000})[0], 400)
        # A valid surrogate pair is an ordinary emoji.
        paired = b'{"email":"emoji@example.com","password":"long-enough-1","name":"KiP \\ud83d\\ude00"}'
        self.assertEqual(self.request("/api/register", method="POST", raw=paired)[0], 200)
        for address in ("/a\0b.css", "//[x", "/" + "ю" * 200, "/" + "a" * 5000, "/no\0such"):
            self.assertEqual(self.request(address)[0], 404, address[:20])

    def test_unexpected_failure_is_logged_without_personal_data(self):
        with patch.object(store, "products", side_effect=RuntimeError("boom")), self.assertLogs("kip", "ERROR") as logs:
            status, _, body = self.request("/api/catalog?email=private@example.com")
        self.assertEqual(status, 500)
        self.assertNotIn("boom", json.loads(body)["error"])
        self.assertIn("/api/catalog", logs.output[0])
        self.assertNotIn("private@example.com", logs.output[0])

    def test_basic_request_needs_a_size_in_stock(self):
        staff = self.demo_cookie("staff")
        product = {"sku": "TEST-STOCK", "name": "Рубашка Test", "category": "shirt", "color": "Белый", "price": 3500,
                   "variants": [{"size": "M", "stock": 2}, {"size": "L", "stock": 0}]}
        self.assertEqual(self.request("/api/team/save", product, cookie=staff)[0], 200)
        with patch.object(server, "PLAN", "basic"):
            self.assertEqual(self.request("/api/request", {"sku": "TEST-STOCK", "size": "L"})[0], 409)
            self.assertEqual(self.request("/api/request", {"sku": "TEST-STOCK", "size": "XS"})[0], 400)
            status, _, body = self.request("/api/request", {"sku": "TEST-STOCK", "size": "M"})
            self.assertEqual(self.request("/api/request", {"sku": "TEST-STOCK"})[0], 200)
        self.assertEqual(status, 200)
        self.assertIn("Хочу примерить модель «Рубашка Test» (TEST-STOCK)", json.loads(body)["text"])

    def test_login_checks_a_password_for_unknown_email_too(self):
        login = {"email": "nobody@example.com", "password": "long-enough-1", "role": "buyer"}
        with patch.object(store, "check_password", wraps=store.check_password) as check:
            status, _, unknown = self.request("/api/login", login)
        self.assertEqual((status, check.call_count), (401, 1))
        self.register("known@example.com")
        status, _, known = self.request("/api/login", {**login, "email": "known@example.com", "password": "wrong-password"})
        self.assertEqual((status, known), (401, unknown))

    def register(self, email, password="first-password"):
        status, headers, _ = self.request("/api/register", {"email": email, "password": password, "name": "Тест"})
        self.assertEqual(status, 200)
        return headers["Set-Cookie"].split(";")[0]

    def test_hidden_product_leaves_the_shop_but_keeps_history(self):
        buyer, staff = self.register("buyer@example.com"), self.demo_cookie("staff")
        sku, route = "KIP-STONE", "/api/team/visibility"
        def request_look():
            return self.request("/api/look-request", {"request_key": str(uuid.uuid4()), "items": [{"sku": sku, "size": "M"}]}, cookie=buyer)
        def catalog(cookie=None):
            return {p["sku"]: p for p in json.loads(self.request("/api/catalog", cookie=cookie)[2])["products"]}
        self.assertEqual(request_look()[0], 200)
        self.assertEqual(self.request(route, {"sku": sku, "hidden": True})[0], 401)
        self.assertEqual(self.request(route, {"sku": sku, "hidden": True}, cookie=buyer)[0], 403)
        self.assertEqual(self.request(route, {"sku": sku, "hidden": "yes"}, cookie=staff)[0], 400)
        self.assertEqual(self.request(route, {"sku": "NO-SUCH", "hidden": True}, cookie=staff)[0], 404)
        self.assertEqual(self.request(route, {"sku": sku, "hidden": True}, cookie=staff)[0], 200)

        self.assertNotIn(sku, catalog())
        self.assertNotIn(sku, catalog(buyer))
        self.assertTrue(catalog(staff)[sku]["hidden"])
        self.assertNotIn("hidden", next(iter(catalog().values())))
        self.assertEqual(request_look()[0], 404)
        self.assertEqual(self.request("/api/request", {"sku": sku, "size": "M"})[0], 404)
        self.assertEqual(self.request("/product?sku=" + sku)[0], 404)
        self.assertNotIn(sku, self.request("/sitemap.xml")[2].decode())
        self.assertEqual(json.loads(self.request("/api/account/requests", cookie=buyer)[2])["requests"][0]["items"][0]["sku"], sku)
        self.assertEqual(self.request("/api/team/metrics", cookie=staff)[0], 200)

        # Editing or importing a hidden product must neither publish it again nor lose its photo.
        current = catalog(staff)[sku]
        self.assertTrue(current["photo"])
        self.assertEqual(self.request("/api/team/save", {
            "sku": sku, "name": current["name"], "category": current["category"], "color": current["color"],
            "price": 7777, "size": "M", "stock": 3}, cookie=staff)[0], 200)
        edited = catalog(staff)[sku]
        self.assertEqual((edited["price"], edited["photo"], edited["hidden"]), (7777, current["photo"], True))
        table = "sku,name,category,color,price,size,stock\n%s,Рубашка Stone,shirt,Песочный,8888,M,5\n" % sku
        draft = json.loads(self.request("/api/team/preview", {
            "name": "supply.csv", "table": base64.b64encode(table.encode()).decode()}, cookie=staff)[2])
        self.assertTrue(draft["batch"], draft)
        published = json.loads(self.request("/api/team/publish", {"batch": draft["batch"]}, cookie=staff)[2])
        self.assertEqual((published["published"], published["hidden"]), (1, 1))
        imported = catalog(staff)[sku]
        self.assertEqual((imported["price"], imported["photo"], imported["hidden"]), (8888, current["photo"], True))
        self.assertNotIn(sku, catalog())
        self.assertEqual(self.request(route, {"sku": sku, "hidden": False}, cookie=staff)[0], 200)
        self.assertEqual(catalog()[sku]["price"], 8888)

    def test_password_change_ends_other_sessions(self):
        email = "buyer@example.com"
        first, second = self.register(email), None
        login = {"email": email, "password": "first-password", "role": "buyer"}
        second = self.request("/api/login", login)[1]["Set-Cookie"].split(";")[0]
        change = {"current": "first-password", "password": "second-password"}
        self.assertEqual(self.request("/api/password", change)[0], 401)
        self.assertEqual(self.request("/api/password", {**change, "current": "wrong"}, cookie=first)[0], 403)
        self.assertEqual(self.request("/api/password", {**change, "password": "short"}, cookie=first)[0], 400)
        self.assertEqual(self.request("/api/password", change, cookie=self.demo_cookie("staff"))[0], 403)
        status, headers, _ = self.request("/api/password", change, cookie=first)
        self.assertEqual(status, 200)
        renewed = headers["Set-Cookie"].split(";")[0]
        self.assertEqual(self.request("/api/favorites", cookie=renewed)[0], 200)
        self.assertEqual(self.request("/api/favorites", cookie=first)[0], 401)
        self.assertEqual(self.request("/api/favorites", cookie=second)[0], 401)
        self.assertEqual(self.request("/api/login", login)[0], 401)
        self.assertEqual(self.request("/api/login", {**login, "password": "second-password"})[0], 200)

    def test_password_races_keep_the_newest_password(self):
        email = "buyer@example.com"
        cookie = self.register(email)
        check = store.check_password
        def reset_meanwhile(password, stored):
            valid = check(password, stored)
            accounts.reset_password(email, "reset-by-admin")
            return valid
        login = {"email": email, "password": "first-password", "role": "buyer"}
        with patch.object(store, "check_password", side_effect=reset_meanwhile):
            self.assertEqual(self.request("/api/login", login)[0], 401)
        cookie = self.request("/api/login", {**login, "password": "reset-by-admin"})[1]["Set-Cookie"].split(";")[0]
        change = {"current": "reset-by-admin", "password": "from-old-session"}
        with patch.object(store, "check_password", side_effect=reset_meanwhile):
            self.assertEqual(self.request("/api/password", change, cookie=cookie)[0], 409)
        self.assertEqual(self.request("/api/login", {**login, "password": "from-old-session"})[0], 401)
        self.assertEqual(self.request("/api/login", {**login, "password": "reset-by-admin"})[0], 200)
        with store.database() as conn:
            self.assertEqual(conn.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)

    def test_console_password_reset_and_account_removal(self):
        email = "buyer@example.com"
        cookie = self.register(email)
        self.assertEqual(self.request("/api/look-request", {
            "request_key": str(uuid.uuid4()), "time": "суббота, Иван +996 555 000000",
            "items": [{"sku": "KIP-STONE", "size": "M"}]}, cookie=cookie)[0], 200)
        with store.database() as conn:
            buyer_id = accounts.find(conn, email)["id"]
            reserve(conn, buyer_id, 8, 10_000)
            store.account(conn, "admin@example.com", "admin-password", "Команда", "staff")
        accounts.reset_password(" Buyer@Example.com ", "reset-password")
        self.assertEqual(self.request("/api/favorites", cookie=cookie)[0], 401)
        self.assertEqual(self.request("/api/login", {"email": email, "password": "reset-password", "role": "buyer"})[0], 200)
        accounts.reset_password("admin@example.com", "admin-password-2")
        self.assertEqual(self.request("/api/login", {"email": "admin@example.com", "password": "admin-password-2", "role": "staff"})[0], 200)
        for action in (lambda: accounts.reset_password(email, "short"), lambda: accounts.reset_password("no@example.com", "long-enough-1"),
                       lambda: accounts.delete("admin@example.com")):
            with self.assertRaises(SystemExit):
                action()
        accounts.delete(email)
        with store.database() as conn:
            self.assertIsNone(conn.execute("SELECT 1 FROM users WHERE email=?", (email,)).fetchone())
            self.assertEqual(conn.execute("SELECT count(*) FROM look_requests WHERE buyer_id IS NULL").fetchone()[0], 1)
            self.assertFalse([line for line in conn.iterdump() if "Иван" in line or email in line])
            self.assertEqual(tuple(conn.execute("SELECT user_id,cost_milliusd FROM tryon_usage").fetchone()), (0, 8))

    def test_backup_is_restorable_and_rotates(self):
        output, start = self.root / "backups", datetime(2027, 1, 1, tzinfo=timezone.utc)
        (output).mkdir()
        (output / "keep-me.txt").write_text("не копия")
        with store.database() as writer:
            # The copy is taken while the shop has the database open.
            writer.execute("SELECT 1 FROM products").fetchone()
            copies = [backup.backup(store.DB, output, keep=2, now=start + timedelta(days=day)) for day in range(4)]
        self.assertEqual(sorted(p.name for p in output.iterdir()), sorted(["keep-me.txt", copies[2].name, copies[3].name]))
        self.assertEqual(copies[3].stat().st_mode & 0o077, 0)
        with patch.object(store, "DB", copies[3]):
            store.initialize()
            with store.database() as conn:
                self.assertEqual(len(store.products(conn)), 8)
        with self.assertRaises(SystemExit):
            backup.backup(self.root / "missing.sqlite", output)
        damaged = self.root / "damaged.sqlite"
        damaged.write_bytes(b"not a database" * 500)
        with self.assertRaises(sqlite3.DatabaseError):
            backup.backup(damaged, output)
        self.assertEqual(len(list(output.iterdir())), 3)

    def test_production_serves_the_configured_plan(self):
        settings = {"KIP_PUBLIC_ORIGIN": "https://shop.example.com", "KIP_DB_PATH": str(self.root / "live" / "kip.sqlite")}
        for plan, expected in (("basic", "basic"), ("plus", "plus"), ("", "plus")):
            with self.subTest(plan), patch.dict("os.environ", {**settings, "KIP_PLAN": plan}):
                self.app = production()
                session = json.loads(self.request("/api/session")[2])
                self.assertEqual((session["plan"], session["demo"]), (expected, False))
                self.assertEqual(json.loads(self.request("/api/catalog")[2]), {"products": []})
        with patch.dict("os.environ", {**settings, "KIP_PLAN": "premium"}), self.assertRaises(ValueError):
            production()

    def test_first_start_creates_nested_database_folder(self):
        with patch.object(store, "DB", self.root / "srv" / "kip" / "data" / "kip.sqlite"):
            store.initialize()
            with store.database() as conn:
                self.assertEqual(store.products(conn), [])

    def test_assets_are_compressed_and_revalidated(self):
        gzipped = {"HTTP_ACCEPT_ENCODING": "br, gzip"}
        plain_body = (server.PUBLIC / "app.js").read_bytes()
        status, headers, body = self.request("/app.js", extra=gzipped)
        self.assertEqual((status, headers["Content-Encoding"], headers["Cache-Control"]), (200, "gzip", "no-cache"))
        self.assertEqual(gzip.decompress(body), plain_body)
        self.assertEqual(int(headers["Content-Length"]), len(body))
        self.assertLess(len(body), len(plain_body) / 2)
        self.assertEqual(headers["Vary"], "Accept-Encoding")
        for accept in ("", "gzip;q=0", "identity"):
            self.assertNotIn("Content-Encoding", self.request("/app.js", extra={"HTTP_ACCEPT_ENCODING": accept})[1])
        status, again, body = self.request("/app.js", extra={**gzipped, "HTTP_IF_NONE_MATCH": headers["ETag"]})
        self.assertEqual((status, body, again["ETag"]), (304, b"", headers["ETag"]))
        self.assertEqual(self.request("/app.js", extra={"HTTP_IF_NONE_MATCH": 'W/"other"'})[0], 200)
        self.assertIn("max-age=3600", self.request("/media/graphite.webp")[1]["Cache-Control"])
        with store.database() as conn:
            conn.execute("INSERT INTO media VALUES(?,?)", ("a" * 64 + ".jpg", b"photo"))
        self.assertIn("immutable", self.request("/uploads/" + "a" * 64 + ".jpg")[1]["Cache-Control"])
        buyer, staff = self.register("buyer@example.com"), self.demo_cookie("staff")
        for route, cookie in (("/api/favorites", buyer), ("/api/account/requests", buyer), ("/api/account/outfits", buyer),
                              ("/api/team/requests", staff), ("/api/team/metrics", staff), ("/api/catalog", staff)):
            status, headers, _ = self.request(route, cookie=cookie)
            self.assertEqual((status, headers["Cache-Control"]), (200, "no-store"), route)
        for private in ("/api/session", "/", "/api/catalog"):
            self.assertEqual(self.request(private, extra=gzipped)[1]["Cache-Control"], "no-store")
        self.assertTrue(json.loads(gzip.decompress(self.request("/api/catalog", extra=gzipped)[2]))["products"])

    def test_unknown_pages_and_search_tags(self):
        status, headers, body = self.request("/no-such-page")
        self.assertEqual(status, 404)
        self.assertTrue(headers["Content-Type"].startswith("text/html"))
        self.assertIn('content="noindex"', body.decode())
        self.assertEqual(json.loads(self.request("/api/no-such")[2]), {"error": "Страница не найдена."})
        self.assertEqual(self.request("/server.py")[0], 404)
        status, headers, _ = self.request("/catalog/?category=outer")
        self.assertEqual((status, headers["Location"]), (301, "/catalog?category=outer"))
        # A decoded "?" and control characters in the path must not reach the Location header.
        self.assertEqual(self.request("/catalog/?a=\0\r\nX: 1")[1]["Location"], "/catalog?a=%00%0D%0AX:%201")
        self.assertEqual(self.request("/privacy")[0], 200)
        robots = self.request("/robots.txt")[2].decode().splitlines()
        # Crawlers need these answers to draw the pages.
        for endpoint in ("/api/session", "/api/catalog"):
            self.assertLess(robots.index("Allow: " + endpoint), robots.index("Disallow: /api/"))

        with store.database() as conn:
            store.put_product(conn, {"sku": "TEST-TAGS", "name": 'Куртка "<b>" & Co', "category": "outer", "category_label": "Куртки",
                                     "color": "Синий", "price": 12500, "detail": "", "photo": "/uploads/x.jpg", "variants": []})
        page = self.request("/product?sku=TEST-TAGS")[2].decode()
        self.assertIn("<title>Куртка &quot;&lt;b&gt;&quot; &amp; Co — KiP Бишкек</title>", page)
        self.assertIn('content="https://shop.example.com/uploads/x.jpg"', page)
        self.assertIn('rel="canonical" href="https://shop.example.com/product?sku=TEST-TAGS"', page)
        self.assertNotIn("<b>", page)
        self.assertIn('content="noindex"', self.request("/team")[2].decode())
        self.assertIn("Sitemap: https://shop.example.com/sitemap.xml", self.request("/robots.txt")[2].decode())
        self.assertIn("/product?sku=TEST-TAGS", self.request("/sitemap.xml")[2].decode())

    def test_markup_strings_have_no_unfilled_placeholders(self):
        for name in ("app.js", "fitting.js", "stylist.js"):
            source = (server.PUBLIC / name).read_text(encoding="utf-8")
            self.assertEqual(re.findall(r"'<[^'`\n]*\$\{[^'`\n]*'", source), [], name)


if __name__ == "__main__":
    unittest.main()

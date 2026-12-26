import base64
import io
import json
import unicodedata
import unittest
import zipfile
from unittest.mock import patch
from xml.sax.saxutils import escape

from PIL import Image

import exchange
import intake
import server
import store
import test_storefront

LOGIN, PASSWORD = "1c", "exchange-test-password"
NAMESPACE = "urn:1C.ru:commerceml_210"


def document(content, namespace=NAMESPACE, encoding="UTF-8"):
    text = f'<?xml version="1.0" encoding="{encoding}"?><КоммерческаяИнформация xmlns="{namespace}" ВерсияСхемы="2.08">{content}</КоммерческаяИнформация>'
    return text.encode(encoding)


def goods(*items, groups="", properties=""):
    """Each item is (ref, article, name[, extra XML])."""
    rows = "".join(f"<Товар><Ид>{ref}</Ид><Артикул>{escape(sku)}</Артикул><Наименование>{escape(name)}</Наименование>{''.join(extra)}</Товар>"
                   for ref, sku, name, *extra in items)
    return document(f"<Классификатор>{groups}{properties}</Классификатор><Каталог><Товары>{rows}</Товары></Каталог>")


def offer(ref, size=None, price=None, stock=None, *, color=None, kind="retail", currency="KGS", extra=""):
    traits = "".join(f"<ХарактеристикаТовара><Наименование>{key}</Наименование><Значение>{value}</Значение></ХарактеристикаТовара>"
                     for key, value in (("Цвет", color), ("Размер", size)) if value)
    return (f"<Предложение><Ид>{ref}</Ид>"
            + (f"<ХарактеристикиТовара>{traits}</ХарактеристикиТовара>" if traits else "")
            + (f"<Цены><Цена><ИдТипаЦены>{kind}</ИдТипаЦены><ЦенаЗаЕдиницу>{price}</ЦенаЗаЕдиницу><Валюта>{currency}</Валюта></Цена></Цены>"
               if price is not None else "")
            + (f"<Количество>{stock}</Количество>" if stock is not None else "") + extra + "</Предложение>")


def offers(*rows, changes_only="true", places="", kinds=("retail",)):
    kinds = "".join(f"<ТипЦены><Ид>{ref}</Ид><Наименование>{name}</Наименование></ТипЦены>"
                    for ref, name in (("retail", "Розничная"), ("trade", "Оптовая")) if ref in kinds)
    return document(f'<ПакетПредложений СодержитТолькоИзменения="{changes_only}"><ТипыЦен>{kinds}</ТипыЦен>{places}'
                    f"<Предложения>{''.join(rows)}</Предложения></ПакетПредложений>")


class ExchangeTests(unittest.TestCase):
    request = test_storefront.StorefrontTests.request
    demo_cookie = test_storefront.StorefrontTests.demo_cookie

    def setUp(self):
        test_storefront.StorefrontTests.setUp(self)
        server.limits.clear()
        self.configure()

    def configure(self, **values):
        self.enterContext(patch.object(exchange, "settings", exchange.Settings(
            **{"login": LOGIN, "password": PASSWORD, "price": "", "warehouse": "", **values})))

    def call(self, mode, body=None, *, cookie=None, kind="catalog", password=None, name=None):
        query = f"type={kind}&mode={mode}" + (f"&filename={name}" if name else "")
        extra = {"CONTENT_TYPE": "application/octet-stream"}
        if password is not None:
            extra["HTTP_AUTHORIZATION"] = "Basic " + base64.b64encode(f"{LOGIN}:{password}".encode()).decode()
        status, headers, reply = self.request(exchange.ROUTE + "?" + query, cookie=cookie, origin="", raw=body,
                                              method="GET" if body is None else "POST", extra=extra)
        self.assertEqual((status, headers["Cache-Control"]), (200, "no-store"))
        return reply.decode().split("\n")

    def connect(self):
        answer = self.call("checkauth", password=PASSWORD)
        self.assertEqual(answer[0], "success", answer)
        cookie = f"{answer[1]}={answer[2]}"
        self.assertEqual(self.call("init", cookie=cookie), ["zip=no", f"file_limit={exchange.PART_LIMIT}"])
        return cookie

    def upload(self, cookie, name, body, part=None):
        for start in range(0, len(body), part or len(body)):
            self.assertEqual(self.call("file", body[start:start + (part or len(body))], cookie=cookie, name=name), ["success"])

    def send(self, *files, part=None):
        """Run one exchange the way 1C does and return the answer to the last import."""
        cookie = self.connect()
        for number, body in enumerate(files):
            self.upload(cookie, f"file{number}.xml", body, part)
        answer = None
        for number in range(len(files)):
            answer = self.call("import", cookie=cookie, name=f"file{number}.xml")
            if answer[0] != "success":
                break
        return answer

    def product(self, sku):
        with store.database() as conn:
            return store.find_product(conn, sku, include_hidden=True)

    def stock(self, sku):
        return {variant["size"]: variant["stock"] for variant in self.product(sku)["variants"]}

    def summary(self):
        status, _, body = self.request("/api/team/exchange", cookie=self.demo_cookie("staff"))
        self.assertEqual(status, 200)
        return json.loads(body)

    def test_access_needs_the_exchange_password_and_session(self):
        for password in (None, "", "wrong-password", PASSWORD + "x"):
            self.assertEqual(self.call("checkauth", password=password)[0], "failure")
        cookie = self.connect()
        self.assertEqual(self.call("init")[0], "failure")
        self.assertEqual(self.call("init", cookie=exchange.COOKIE + "=guess")[0], "failure")
        self.assertEqual(self.call("query", cookie=cookie)[0], "failure")
        # Orders are not exchanged, and 1C has to say so instead of waiting for them.
        self.assertIn("обмен заказами", self.call("checkauth", password=PASSWORD, kind="sale")[1])
        # Neither staff nor buyers can open an exchange, and only staff see its result.
        self.assertEqual(self.call("init", cookie=self.demo_cookie("staff"))[0], "failure")
        self.assertEqual(self.request("/api/team/exchange")[0], 401)
        self.assertEqual(self.request("/api/team/exchange", cookie=self.demo_cookie("buyer"))[0], 403)
        # A new exchange closes the previous one.
        self.connect()
        self.assertEqual(self.call("init", cookie=cookie)[0], "failure")
        for _ in range(20):
            answer = self.call("checkauth", password="guess")
        self.assertIn("Слишком много", answer[1])

    def test_without_a_password_the_address_does_not_exist(self):
        with patch.object(exchange, "settings", None):
            self.assertEqual(self.request(exchange.ROUTE + "?type=catalog&mode=checkauth")[0], 404)
            self.assertEqual(self.summary(), {"enabled": False})
        with patch.dict("os.environ", {"KIP_1C_PASSWORD": "short"}), self.assertRaises(ValueError):
            exchange.configure()
        with patch.dict("os.environ", {"KIP_1C_PASSWORD": PASSWORD, "KIP_1C_PRICE": " Розничная "}):
            exchange.configure()
            self.assertEqual(exchange.settings, exchange.Settings("1c", PASSWORD, "Розничная", ""))

    def test_existing_product_takes_price_and_stock_and_keeps_its_page(self):
        before = self.product("KIP-STONE")
        self.assertEqual(self.send(goods(("g1", "kip-stone", "Рубашка Stone")), offers(
            offer("g1#m", "М", "6 100,00", "3.000"), offer("g1#l", "L", "6100", "-2"))), ["success"])
        after = self.product("KIP-STONE")
        self.assertEqual(after["price"], 6100)
        # Cyrillic М is the same size, a negative balance is zero, and sizes 1C does not know are sold out.
        self.assertEqual(self.stock("KIP-STONE"), {"S": 0, "M": 3, "L": 0, "XL": 0})
        for key in ("photo", "detail", "category", "color", "hidden", "featured"):
            self.assertEqual(after[key], before[key], key)
        self.assertEqual([(v["size"], v["chest"], v["waist"]) for v in after["variants"]],
                         [(v["size"], v["chest"], v["waist"]) for v in before["variants"]])
        # The last one is sold: the shop refuses the size after the next exchange.
        self.assertEqual(self.send(offers(offer("g1#m", stock="0"))), ["success"])
        self.assertEqual(self.request("/api/request", {"sku": "KIP-STONE", "size": "M"})[0], 409)
        self.assertEqual(self.product("KIP-STONE")["price"], 6100)

    def test_new_product_waits_for_staff(self):
        groups = "<Группы><Группа><Ид>c</Ид><Наименование>Одежда</Наименование><Группы><Группа><Ид>s</Ид><Наименование>рубашки</Наименование></Группа></Группы></Группа></Группы>"
        in_group = "<Группы><Ид>s</Ид></Группы>"
        self.assertEqual(self.send(goods(("g1", "РБ-01/2 Л", "Рубашка <Лён> & хлопок", in_group), ("g2", "ПР-7", "Прочее"),
                                         ("g3", "СТ-1", "Проданная модель"), groups=groups),
                                   offers(offer("g1#1", "48", 5200.5, 2, color="Белый"), offer("g2#1", "M", 900, 1),
                                          offer("g3#1", "M", 900, 0))), ["success"])
        shirt, other = self.product("РБ-01/2 Л"), self.product("ПР-7")
        self.assertEqual((shirt["name"], shirt["category"], shirt["color"], shirt["price"], shirt["hidden"]),
                         ("Рубашка <Лён> & хлопок", "shirt", "Белый", 5201, True))
        self.assertEqual((other["category"], other["category_label"], other["hidden"]), ("", "Без категории", True))
        self.assertIsNone(self.product("СТ-1"))
        public = json.loads(self.request("/api/catalog")[2])["products"]
        self.assertFalse({"РБ-01/2 Л", "ПР-7"} & {item["sku"] for item in public})
        staff = self.demo_cookie("staff")
        show = lambda sku: self.request("/api/team/visibility", {"sku": sku, "hidden": False}, cookie=staff)[0]
        self.assertEqual((show("РБ-01/2 Л"), show("ПР-7")), (200, 409))
        self.assertEqual(self.request("/api/team/save", {"sku": "ПР-7", "name": "Прочее", "category": "outer", "color": "Серый",
            "price": 900, "size": "M", "stock": 1}, cookie=staff)[0], 200)
        self.assertEqual(show("ПР-7"), 200)
        self.assertEqual(self.request("/product?sku=%D0%9F%D0%A0-7")[0], 200)
        self.assertEqual(self.summary()["waiting"], 0)
        # The category chosen by staff survives the next exchange.
        self.assertEqual(self.send(goods(("g2", "ПР-7", "Куртка")), offers(offer("g2#1", "M", 950, 4))), ["success"])
        renamed = self.product("ПР-7")
        self.assertEqual((renamed["name"], renamed["category"], renamed["color"], renamed["price"], renamed["hidden"]),
                         ("Куртка", "outer", "Серый", 950, False))

    def test_repeating_an_exchange_changes_nothing(self):
        files = goods(("g1", "KIP-STONE", "Рубашка Stone"), ("g2", "НОВ-1", "Новая")), offers(
            offer("g1#m", "M", 6100, 3), offer("g2#m", "M", 900, 1))
        self.assertEqual(self.send(*files), ["success"])
        last = self.summary()["last"]
        self.assertEqual((last["state"], last["changed"], last["created"]), ("done", 1, 1))
        with store.database() as conn:
            saved = store.products(conn, include_hidden=True)
        self.assertEqual(self.send(*files), ["success"])
        with store.database() as conn:
            self.assertEqual(store.products(conn, include_hidden=True), saved)
        self.assertEqual(self.summary()["last"]["changed"], 0)

    def test_parts_are_joined_and_a_lost_answer_is_repeated(self):
        cookie = self.connect()
        self.upload(cookie, "goods.xml", goods(("g1", "KIP-STONE", "Рубашка Stone")), part=70)
        self.upload(cookie, "offers.xml", offers(offer("g1#m", "M", 6100, 3)), part=33)
        self.upload(cookie, "import_files/photo.jpg", b"\xff\xd8 photo")
        for name in ("goods.xml", "offers.xml", "offers.xml"):
            self.assertEqual(self.call("import", cookie=cookie, name=name), ["success"])
        self.assertEqual(self.stock("KIP-STONE")["M"], 3)
        self.assertEqual(self.product("KIP-STONE")["photo"], "/media/stone.webp")
        self.assertEqual(self.call("complete", cookie=cookie), ["success"])
        self.assertEqual(list(exchange.upload_folder().iterdir()), [])

    def test_broken_exchange_keeps_the_shop_as_it_was(self):
        self.assertEqual(self.send(goods(("g1", "KIP-STONE", "Рубашка Stone")), offers(offer("g1#m", "M", 6100, 3))), ["success"])
        with store.database() as conn:
            saved = store.products(conn, include_hidden=True)
        good = offers(offer("g1#m", "M", 1, 0))
        bomb = ('<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;">]><x>&b;</x>').encode()
        for label, body, reason in (
                ("cut", good[:-40], "повреждён"), ("not xml", b"PK\x03\x04", "повреждён"), ("entities", bomb, "DOCTYPE"),
                ("bad number", offers(offer("g1#m", "M", 1, "много")), "непонятное число"),
                ("infinite", offers(offer("g1#m", "M", 1, "Infinity")), "непонятное число"),
                ("deep", document("<a>" * 5000 + "</a>" * 5000), "устроен неправильно"),
                ("dollars", offers(offer("g1#m", "M", 60, 0, currency="USD")), "USD"),
                ("two prices", offers(offer("g1#m", "M", 1, 0), kinds=("retail", "trade")), "«Оптовая», «Розничная»"),
                ("wholesale", offers(offer("g1#m", "M", 1, 0, kind="trade"), kinds=("trade",)), "«Оптовая», «Розничная»")):
            with self.subTest(label):
                answer = self.send(body)
                self.assertEqual(answer[0], "failure")
                self.assertIn(reason, answer[1])
                last = self.summary()["last"]
                self.assertEqual((last["state"], last["error"]), ("failed", answer[1]))
                with store.database() as conn:
                    self.assertEqual(store.products(conn, include_hidden=True), saved)
        # 1C disappeared after sending the file: nothing is applied, and the next exchange works.
        self.upload(self.connect(), "offers.xml", good)
        self.assertEqual(self.summary()["last"]["state"], "running")
        with store.database() as conn:
            self.assertEqual(store.products(conn, include_hidden=True), saved)
            conn.execute("UPDATE exchange_runs SET updated=updated-3600")
        self.assertEqual(self.summary()["last"]["state"], "interrupted")
        self.assertEqual(self.send(good), ["success"])
        self.assertEqual((self.product("KIP-STONE")["price"], self.stock("KIP-STONE")["M"]), (1, 0))

    def test_failed_file_can_be_sent_again_in_the_same_session(self):
        cookie = self.connect()
        self.upload(cookie, "goods.xml", goods(("g1", "KIP-STONE", "Рубашка Stone"))[:-9])
        self.assertEqual(self.call("import", cookie=cookie, name="goods.xml")[0], "failure")
        self.assertIn("больше нет", self.call("import", cookie=cookie, name="goods.xml")[1])
        self.upload(cookie, "goods.xml", goods(("g1", "KIP-STONE", "Рубашка Stone")))
        self.assertEqual(self.call("import", cookie=cookie, name="goods.xml"), ["success"])
        self.assertIn("не был передан", self.call("import", cookie=cookie, name="other.xml")[1])

    def test_upload_limits(self):
        cookie = self.connect()
        with patch.object(exchange, "PART_LIMIT", 100):
            self.assertIn("больше", self.call("file", b"x" * 101, cookie=cookie, name="a.xml")[1])
        with patch.object(exchange, "RUN_LIMIT", 150):
            self.assertEqual(self.call("file", b"x" * 100, cookie=cookie, name="../../a.xml"), ["success"])
            self.assertEqual(self.call("file", b"x" * 100, cookie=cookie, name="b.xml")[0], "failure")
        self.assertEqual(self.call("file", b"x", cookie=cookie)[0], "failure")
        short = {"wsgi.input": io.BytesIO(b"half"), "CONTENT_LENGTH": "8"}
        reply = self.request(exchange.ROUTE + "?type=catalog&mode=file&filename=c.xml", raw=b"", method="POST", cookie=cookie, extra=short)[2]
        self.assertIn("не полностью", reply.decode())
        # The name from 1C never becomes a path.
        folder = self.root / "shop.sqlite-1c"
        self.assertEqual({path.parent for path in self.root.rglob("*.xml")}, {folder})
        self.assertEqual(folder.stat().st_mode & 0o777, 0o700)
        self.connect()
        self.assertEqual(list(self.root.rglob("*.xml")), [])

    def test_goods_missing_from_a_full_export_are_sold_out(self):
        catalog = goods(("g1", "KIP-STONE", "Рубашка Stone"), ("g2", "KIP-GRAPHITE", "Куртка Graphite"))
        both = offer("g1#m", "M", 6100, 3), offer("g2#m", "M", 19000, 5)
        self.assertEqual(self.send(catalog, offers(*both, changes_only="false")), ["success"])
        manual = self.stock("KIP-TOBACCO")
        # Changes only: silence about a product means nothing changed.
        self.assertEqual(self.send(offers(offer("g1#m", "M", 6100, 2))), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.stock("KIP-GRAPHITE")["M"]), (2, 5))
        # A full export in two files clears only what neither file lists.
        cookie = self.connect()
        for name, row in (("a.xml", both[0]), ("b.xml", both[1])):
            self.upload(cookie, name, offers(row, changes_only="false"))
        self.assertEqual(self.call("import", cookie=cookie, name="a.xml"), ["success"])
        self.assertEqual(self.call("deactivate", cookie=cookie), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.stock("KIP-GRAPHITE")["M"]), (3, 5))
        self.assertEqual(self.call("import", cookie=cookie, name="b.xml"), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.stock("KIP-GRAPHITE")["M"]), (3, 5))
        self.assertEqual(self.send(catalog, offers(both[0], changes_only="false")), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.stock("KIP-GRAPHITE")["M"]), (3, 0))
        self.assertEqual(self.product("KIP-GRAPHITE")["price"], 19000)
        # Prices without stock and an empty package say nothing about what is sold out.
        self.assertEqual(self.send(catalog, offers(offer("g2#m", "M", 19000), changes_only="false")), ["success"])
        self.assertEqual(self.send(catalog, offers(changes_only="false")), ["success"])
        self.assertEqual(self.stock("KIP-STONE")["M"], 3)
        # Newer 1C marks every file as changes only and ends a full export with deactivate.
        cookie = self.connect()
        self.upload(cookie, "rests.xml", offers(both[1]))
        self.assertEqual(self.call("deactivate", cookie=cookie), ["success"])
        self.assertEqual(self.stock("KIP-STONE")["M"], 3)
        self.assertEqual(self.call("import", cookie=cookie, name="rests.xml"), ["success"])
        self.assertEqual(self.call("deactivate", cookie=cookie), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.stock("KIP-GRAPHITE")["M"]), (0, 5))
        # Products that never came from 1C are left to the staff.
        self.assertEqual(self.stock("KIP-TOBACCO"), manual)

    def test_removed_goods_are_sold_out_and_can_return(self):
        catalog = ("g1", "KIP-STONE", "Рубашка Stone")
        self.assertEqual(self.send(goods(catalog), offers(offer("g1#m", "M", 6100, 3))), ["success"])
        self.assertEqual(self.send(goods((*catalog, "<ПометкаУдаления>true</ПометкаУдаления>"))), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.product("KIP-STONE")["price"]), (0, 6100))
        # The card was created again in 1C with a new identifier.
        self.assertEqual(self.send(goods(("g9", *catalog[1:])), offers(offer("g9#m", "M", 6200, 4))), ["success"])
        self.assertEqual((self.stock("KIP-STONE")["M"], self.product("KIP-STONE")["price"]), (4, 6200))
        self.assertEqual(self.summary()["problems"], [])

    def test_newer_schema_sends_offers_prices_and_stock_separately(self):
        self.configure(price="розничная", warehouse="Bishkek Park")
        properties = ("<Свойства><Свойство><Ид>p1</Ид><Наименование>Цвет</Наименование><ВариантыЗначений><Справочник><ИдЗначения>v1</ИдЗначения>"
                      "<Значение>Синий</Значение></Справочник></ВариантыЗначений></Свойство></Свойства>")
        blue = "<ЗначенияСвойств><ЗначенияСвойства><Ид>p1</Ид><Значение>v1</Значение></ЗначенияСвойства></ЗначенияСвойств>"
        places = "<Склады><Склад><Ид>w1</Ид><Наименование>Bishkek Park</Наименование></Склад><Склад><Ид>w2</Ид><Наименование>Запас</Наименование></Склад></Склады>"
        rest = lambda *counts: "<Остатки>" + "".join(
            f"<Остаток><Склад><Ид>{ref}</Ид><Количество>{count}</Количество></Склад></Остаток>" for ref, count in counts) + "</Остатки>"
        self.assertEqual(self.send(
            goods(("g1", "НОВ-1", "Новая", blue), properties=properties), offers(offer("g1#m", "M"), offer("g1#l", "L"), places=places),
            offers(offer("g1#m", price=5500), offer("g1#m", price=3000, kind="trade"), offer("g1#l", price=5000), kinds=("retail", "trade")),
            offers(offer("g1#m", extra=rest(("w1", 2), ("w2", 40))), offer("g1#l", extra=rest(("w2", 7))))), ["success"])
        made = self.product("НОВ-1")
        self.assertEqual((made["price"], made["color"], self.stock("НОВ-1")), (5500, "Синий", {"M": 2, "L": 0}))
        # Older 1C puts the same numbers into attributes.
        old = '<Склад ИдСклада="w1" КоличествоНаСкладе="1"/><Склад ИдСклада="w2" КоличествоНаСкладе="9"/>'
        self.assertEqual(self.send(offers(offer("g1#m", stock=10, extra=old))), ["success"])
        self.assertEqual(self.stock("НОВ-1")["M"], 1)
        self.assertIn("общий остаток", self.send(offers(offer("g1#m", stock=10)))[1])
        self.configure(price="Акция")
        self.assertIn("«Оптовая», «Розничная»", self.send(offers(offer("g1#m", price=1)))[1])
        self.configure(warehouse="Ош")
        self.assertIn("«Bishkek Park», «Запас»", self.send(offers(offer("g1#m", stock=10, extra=old)))[1])
        self.configure()
        self.assertEqual(self.send(offers(offer("g1#m", extra=rest(("w1", 2), ("w2", 40))))), ["success"])
        self.assertEqual(self.stock("НОВ-1")["M"], 42)

    def test_older_encoding_and_repeated_products_are_read(self):
        body = goods(("g1#m", "KIP-STONE", "Рубашка Stone"), ("g1#l", "KIP-STONE", "Рубашка Stone")).decode()
        body = body.replace("UTF-8", "windows-1251").replace(f' xmlns="{NAMESPACE}"', "").encode("cp1251")
        self.assertEqual(self.send(body, offers(offer("g1#m", "M", 6100, 3), offer("g1#l", "L", 6100, 1))), ["success"])
        self.assertEqual(self.stock("KIP-STONE"), {"S": 0, "M": 3, "L": 1, "XL": 0})

    def test_staff_see_what_did_not_reach_the_shop(self):
        self.assertEqual(self.send(
            goods(("g1", "", "Без артикула"), ("g2", "А,Б", "С запятой"), ("g3", "БЕЗ-Р", "Без размера"), ("g4", "ДВА-Ц", "Два цвета"),
                  ("g5", "БЕЗ-Ц", "Без цены"), ("g6", "СТР-1", "Странный размер"), ("g7", "", "Продано без артикула")),
            offers(offer("g1#1", "M", 1, 1), offer("g2#1", "M", 1, 1), offer("g3", None, 1, 1),
                   offer("g4#1", "M", 700, 2, color="Белый"), offer("g4#2", "M", 700, 5, color="Чёрный"),
                   offer("g5#1", "M", 0, 1), offer("g6#1", "48 (M)", 1, 1), offer("g7#1", "M", 1, 0))), ["success"])
        report = self.summary()
        problems = {item["name"]: item["problem"] for item in report["problems"]}
        self.assertEqual(report["problem_count"], 6)
        for name, reason in (("Без артикула", "не указан артикул"), ("С запятой", "не подходит"), ("Без размера", "не указан размер"),
                             ("Два цвета", "цвет «Чёрный»"), ("Без цены", "не указана цена"), ("Странный размер", "48 (M)")):
            self.assertIn(reason, problems[name])
        # Stock of different colours is never added together.
        self.assertEqual((self.stock("ДВА-Ц"), self.product("ДВА-Ц")["color"]), ({"M": 2}, "Белый"))
        # After a correction in 1C the problem goes away.
        self.assertEqual(self.send(goods(("g1", "АРТ-1", "Без артикула")), offers(offer("g1#1", "M", 1, 1))), ["success"])
        self.assertNotIn("Без артикула", {item["name"] for item in self.summary()["problems"]})
        self.assertTrue(self.product("АРТ-1")["hidden"])
        # Stock without a product card is not lost silently either.
        self.assertEqual(self.send(offers(offer("g99#1", "M", 1, 1))), ["success"])
        self.assertIn("полную выгрузку", self.summary()["problems"][0]["problem"])

    def test_changed_article_keeps_the_product_page(self):
        self.assertEqual(self.send(goods(("g1", "KIP-STONE", "Рубашка Stone")), offers(offer("g1#m", "M", 6100, 3))), ["success"])
        self.assertEqual(self.send(goods(("g1", "ST-NEW", "Рубашка Stone")), offers(offer("g1#m", "M", 6100, 2))), ["success"])
        self.assertIsNone(self.product("ST-NEW"))
        self.assertEqual(self.stock("KIP-STONE")["M"], 2)
        self.assertIn("ST-NEW", self.summary()["problems"][0]["problem"])

    def test_goods_gone_from_a_full_export_do_not_affect_the_rest(self):
        stone = ("g1", "KIP-STONE", "Рубашка Stone")
        self.assertEqual(self.send(goods(stone), offers(offer("g1#m", "M", 6000, 1), offer("g1#l", "L", 6000, 1))), ["success"])
        self.assertEqual(self.send(goods(stone), offers(offer("g1#m", "M", 4000, 1), changes_only="false")), ["success"])
        self.assertEqual((self.product("KIP-STONE")["price"], self.stock("KIP-STONE")["L"]), (4000, 0))
        # The card was created again without marking the old one: a full export shows which of them is real.
        again = goods(("g9", *stone[1:])), offers(offer("g9#m", "M", 4100, 4), changes_only="false")
        for _ in range(2):
            self.assertEqual(self.send(*again), ["success"])
            self.assertEqual((self.product("KIP-STONE")["price"], self.stock("KIP-STONE")["M"]), (4100, 4))
            self.assertEqual(self.summary()["problems"], [])
        # A price alone does not bring back what was sold out.
        self.assertEqual(self.send(offers(offer("g1#l", price=9000))), ["success"])
        self.assertEqual(self.stock("KIP-STONE")["L"], 0)

    def test_files_sent_one_by_one_are_cleared_only_at_the_end(self):
        catalog = goods(("g1", "KIP-STONE", "Рубашка Stone"), ("g2", "KIP-GRAPHITE", "Куртка Graphite"), ("g3", "KIP-COCOA", "Кардиган Cocoa"))
        rows = [offer(f"g{number}#m", "M", 6100, 5) for number in (1, 2, 3)]
        self.assertEqual(self.send(catalog, offers(*rows)), ["success"])
        stock = lambda: [self.stock(sku)["M"] for sku in ("KIP-STONE", "KIP-GRAPHITE", "KIP-COCOA")]
        for files in ((catalog, *rows[:2]), rows[:2]):
            cookie = self.connect()
            for number, part in enumerate(files):
                self.upload(cookie, f"{number}.xml", part if part is catalog else offers(part, changes_only="false"))
                self.assertEqual(self.call("import", cookie=cookie, name=f"{number}.xml"), ["success"])
                # The connection can break here, so nothing is sold out yet.
                self.assertEqual(stock(), [5, 5, 5])
        self.assertEqual(self.call("complete", cookie=cookie), ["success"])
        self.assertEqual(stock(), [5, 5, 0])
        # Complete after changes only says nothing about missing goods.
        cookie = self.connect()
        self.upload(cookie, "a.xml", offers(rows[0]))
        self.assertEqual(self.call("import", cookie=cookie, name="a.xml"), ["success"])
        self.assertEqual(self.call("complete", cookie=cookie), ["success"])
        self.assertEqual(stock(), [5, 5, 0])

    def test_every_exchange_replaces_edits_made_on_the_site(self):
        self.assertEqual(self.send(goods(("g1", "KIP-STONE", "Рубашка Stone")), offers(offer("g1#m", "M", 6100, 0))), ["success"])
        self.assertEqual(self.request("/api/team/save", {"sku": "KIP-STONE", "name": "Рубашка Stone", "category": "shirt",
            "color": "Песочный", "price": 100, "size": "M", "stock": 9}, cookie=self.demo_cookie("staff"))[0], 200)
        self.assertEqual((self.product("KIP-STONE")["price"], self.stock("KIP-STONE")["M"]), (100, 9))
        # 1C has nothing new to send, it only opens an exchange.
        self.connect()
        edited = self.product("KIP-STONE")
        self.assertEqual((edited["price"], self.stock("KIP-STONE")["M"], edited["color"]), (6100, 0, "Песочный"))

    def test_other_goods_under_the_same_article_are_not_mixed_in(self):
        self.assertEqual(self.send(
            goods(("g1", "Ц-1", "Рубашка"), ("g2", "100", "Рубашка"), ("g3", "100", "Брюки")),
            offers(offer("g1#1", "M", 700, 2, color="Белый"), offer("g1#2", "L", 900, 5, color="Чёрный"),
                   offer("g1#3", "М", 700, 8, color="белый"),
                   offer("g2#1", "M", 700, 1), offer("g3#1", "50", 9000, 1))), ["success"])
        self.assertEqual((self.stock("Ц-1"), self.product("Ц-1")["price"]), ({"M": 2}, 700))
        self.assertEqual((self.stock("100"), self.product("100")["price"], self.product("100")["name"]), ({"M": 1}, 700, "Рубашка"))
        problems = {item["problem"] for item in self.summary()["problems"]}
        self.assertEqual(problems, {"цвет «Чёрный» под тем же артикулом, на сайте «Белый»", "размер M повторяется под тем же артикулом", "под этим артикулом на сайте уже есть «Рубашка»"})
        # When the white one is gone, the black one does not appear under its photo until staff change the colour.
        gone = [offer(ref, extra="<ПометкаУдаления>true</ПометкаУдаления>") for ref in ("g1#1", "g1#3")]
        self.assertEqual(self.send(offers(*gone)), ["success"])
        self.assertEqual(self.stock("Ц-1"), {"M": 0})
        self.assertEqual(self.request("/api/team/save", {"sku": "Ц-1", "name": "Рубашка", "category": "shirt", "color": "чёрный",
            "price": 700, "size": "M", "stock": 0}, cookie=self.demo_cookie("staff"))[0], 200)
        self.connect()
        self.assertEqual((self.stock("Ц-1"), self.product("Ц-1")["price"]), ({"M": 0, "L": 5}, 900))

    def test_a_newer_exchange_stops_the_older_one(self):
        catalog = goods(("g1", "KIP-STONE", "Рубашка Stone"))
        self.assertEqual(self.send(catalog, offers(offer("g1#m", "M", 6100, 5))), ["success"])
        read, late = exchange.read_package, []
        def slow(path):
            package = read(path)
            if not late:
                late.append(True)
                self.assertEqual(self.send(offers(offer("g1#m", "M", 7000, 0))), ["success"])
            return package
        old = self.connect()
        self.upload(old, "old.xml", offers(offer("g1#m", "M", 6100, 5)))
        with patch.object(exchange, "read_package", slow):
            self.assertIn("новый обмен", self.call("import", cookie=old, name="old.xml")[1])
        self.assertEqual((self.product("KIP-STONE")["price"], self.stock("KIP-STONE")["M"]), (7000, 0))
        self.assertEqual(self.summary()["last"]["state"], "done")
        # The same check guards the other changes, when the request was accepted before the newer exchange began.
        with store.database() as conn:
            run = conn.execute("SELECT min(id) AS id FROM exchange_runs").fetchone()["id"]
        with patch.object(exchange, "active_run", return_value=run):
            for mode, body in (("deactivate", None), ("complete", None), ("file", b"<x/>")):
                self.assertIn("новый обмен", self.call(mode, body, name="late.xml")[1])

    def test_simultaneous_repeats_apply_a_file_once(self):
        cookie = self.connect()
        self.upload(cookie, "goods.xml", goods(("g1", "KIP-STONE", "Рубашка Stone")))
        read, inner = exchange.read_package, []
        def repeat(path):
            package = read(path)
            if not inner:
                inner.append(True)
                inner.append(self.call("import", cookie=cookie, name="goods.xml"))
            return package
        with patch.object(exchange, "read_package", repeat), patch.object(exchange, "merge", wraps=exchange.merge) as merge:
            self.assertEqual(self.call("import", cookie=cookie, name="goods.xml"), ["success"])
        self.assertEqual((inner[1], merge.call_count), (["success"], 1))

    def test_article_typed_in_the_other_layout_is_the_same_product(self):
        # К, О and Н here are Russian letters.
        self.assertEqual(self.send(goods(("g1", "КIP-STОNE", "Рубашка Stone"), ("g2", "НОВ-1", "Новая")),
                                   offers(offer("g1#m", "M", 6100, 2), offer("g2#m", "M", 900, 1))), ["success"])
        self.assertEqual(self.stock("KIP-STONE")["M"], 2)
        self.assertIsNone(self.product("КIP-STОNE"))
        staff = self.demo_cookie("staff")
        for sku, expected in (("КIP-STONE", 400), ("HOB-1", 400), ("НОВ-1", 200), ("12345.0", 400), ("НОВ-2.1", 200)):
            with self.subTest(sku):
                self.assertEqual(self.request("/api/team/save", {"sku": sku, "name": "Новая", "category": "shirt", "color": "Белый",
                    "price": 900, "size": "M", "stock": 1}, cookie=staff)[0], expected)
        table = "артикул,название,категория,цвет,цена,размер,остаток\n" + "".join(
            f"{sku},Вещь,shirt,Белый,10,M,1\n" for sku in ("КIP-STONE", "АВС-1", "ABC-1"))
        with store.database() as conn:
            errors = intake.prepare(conn, None, table.encode(), "a.csv")["errors"]
        self.assertEqual([error["line"] for error in errors], [2, 4])

    def test_less_common_forms_of_the_same_data(self):
        size = "<Свойства><Свойство><Ид>p</Ид><Наименование>Размер</Наименование></Свойство><Свойство><Ид>q</Ид><Наименование>Размерная сетка</Наименование></Свойство></Свойства>"
        values = "<ЗначенияСвойств><ЗначенияСвойства><Ид>p</Ид><Значение>р. 48</Значение></ЗначенияСвойства><ЗначенияСвойства><Ид>q</Ид><Значение>EU</Значение></ЗначенияСвойства></ЗначенияСвойств>"
        only = "<ХарактеристикиТовара><ХарактеристикаТовара><Наименование>Характеристика</Наименование><Значение>XL</Значение></ХарактеристикаТовара></ХарактеристикиТовара>"
        rest = "<Остатки><Остаток><Количество>7</Количество></Остаток></Остатки>"
        self.assertEqual(self.send(goods(("g1", "СВ-1", "Свойство", values), ("g2", "ХР-1", "Характеристика"), properties=size),
                                   offers(offer("g1", None, 900, 3), offer("g2#1", None, 3_000_000, extra=only + rest))), ["success"])
        self.assertEqual(self.stock("СВ-1"), {"48": 3})
        # A price beyond the site limit is a mistake, not a price.
        self.assertIsNone(self.product("ХР-1"))
        self.assertEqual(self.send(offers(offer("g2#1", price=950), offer("g1", stock=10**7))), ["success"])
        self.assertEqual((self.stock("ХР-1"), self.stock("СВ-1")), ({"XL": 7}, {"48": 100_000}))
        # Two old ways to say that something is deleted: in the card and in one offer.
        self.assertEqual(self.send(goods(("g1", "СВ-1", "Свойство", values + "<Статус>Удален</Статус>")),
                                   offers(offer("g2#1", extra="<ПометкаУдаления>true</ПометкаУдаления>"))), ["success"])
        self.assertEqual((self.stock("СВ-1"), self.stock("ХР-1")), ({"48": 0}, {"XL": 0}))

    def test_visible_result_is_the_last_one_with_data(self):
        self.assertIsNone(self.summary()["last"])
        self.connect()
        self.assertIsNone(self.summary()["last"])
        self.assertEqual(self.send(goods(("g1", "KIP-STONE", "Рубашка Stone")), offers(offer("g1#m", "M", 6100, 3))), ["success"])
        # Checks of the connection do not hide it, however many there are.
        for _ in range(exchange.KEPT_RUNS + 5):
            exchange.start_run()
        self.assertEqual((self.summary()["last"]["state"], self.summary()["last"]["changed"]), ("done", 1))
        # A failed file that 1C has sent again is no longer a failure.
        cookie = self.connect()
        self.upload(cookie, "a.xml", b"<broken")
        self.assertEqual(self.call("import", cookie=cookie, name="a.xml")[0], "failure")
        self.assertEqual(self.summary()["last"]["state"], "failed")
        self.upload(cookie, "a.xml", offers(offer("g1#m", stock=1)))
        self.assertEqual(self.call("import", cookie=cookie, name="a.xml"), ["success"])
        self.assertEqual((self.summary()["last"]["state"], self.summary()["last"]["error"]), ("done", None))
        with patch.object(exchange, "KEPT_RUNS", 3):
            for _ in range(5):
                self.send(b"<broken")
        with store.database() as conn:
            self.assertEqual(conn.execute("SELECT count(*) AS n FROM exchange_runs").fetchone()["n"], 3)

    def test_exchange_session_ends(self):
        cookie = self.connect()
        with store.database() as conn:
            conn.execute("UPDATE exchange_runs SET started=started-?", (exchange.RUN_SECONDS + 1,))
        self.assertIn("завершён", self.call("init", cookie=cookie)[1])

    def test_product_without_a_colour_or_category_stays_hidden(self):
        in_group = "<Группы><Ид>s</Ид></Группы>"
        groups = "<Группы><Группа><Ид>s</Ид><Наименование>Рубашки</Наименование></Группа></Группы>"
        self.assertEqual(self.send(goods(("g1", "БЦ-1", "Рубашка", in_group), ("g2", "БК-1", "Ремень"), groups=groups),
                                   offers(offer("g1#1", "M", 900, 1), offer("g2#1", "M", 900, 1, color="Белый"))), ["success"])
        self.assertEqual((self.product("БЦ-1")["category"], self.product("БЦ-1")["color"]), ("shirt", ""))
        self.assertEqual((self.product("БК-1")["category"], self.product("БК-1")["color"]), ("", "Белый"))
        for sku in ("БЦ-1", "БК-1"):
            self.assertEqual(self.request("/api/team/visibility", {"sku": sku, "hidden": False}, cookie=self.demo_cookie("staff"))[0], 409)

    def test_photo_names_from_a_mac_match_russian_articles(self):
        archive, photo = io.BytesIO(), io.BytesIO()
        Image.new("RGB", (8, 8)).save(photo, "PNG")
        with zipfile.ZipFile(archive, "w") as packed:
            packed.writestr(unicodedata.normalize("NFD", "Йё-1.png"), photo.getvalue())
        self.assertEqual(list(intake.zip_photos(archive.getvalue())), ["йё-1.png"])

    def test_unexpected_failure_is_logged_and_told_to_1c(self):
        cookie = self.connect()
        with patch.object(exchange, "save_part", side_effect=RuntimeError("boom")), self.assertLogs("kip", "ERROR") as logs:
            status, _, body = self.request(exchange.ROUTE + "?type=catalog&mode=file&filename=a.xml", raw=b"x", method="POST", cookie=cookie)
        self.assertEqual((status, body.decode().split("\n")[0]), (500, "failure"))
        self.assertNotIn("filename", logs.output[0].split("\n")[0])

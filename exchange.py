"""Receive products, prices and stock from the standard 1C site exchange (CommerceML 2).

1C starts every exchange itself: checkauth, init, then file and import for each XML file.
Whatever 1C sends is kept in the exchange_* tables, and the shop products are rebuilt from them.
Photos, descriptions, measurements and visibility belong to the site and are never changed here.
"""

import base64
import binascii
import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import NamedTuple
from xml.etree import ElementTree as ET

import intake
import store

ROUTE="/1c/exchange"
COOKIE="kip_1c"
PART_LIMIT=8*1024*1024
RUN_LIMIT=256*1024*1024
RUN_SECONDS=6*3600
KEPT_RUNS=50
# 1C often holds sizes typed on a Russian keyboard: these letters look the same as the Latin ones.
SIZE_LETTERS=str.maketrans("МХ","MX")
FOREIGN={"USD","EUR","RUB","RUR","KZT","UZS","CNY","TRY","РУБ","ТЕНГЕ","ДОЛЛАР","ЕВРО","840","978","643","810","398"}
NO_CATEGORY="Без категории"


class Settings(NamedTuple):
    login: str
    password: str
    price: str
    warehouse: str

class Failure(Exception):
    """A problem to show both in 1C and in the staff workspace."""

settings=None

def configure():
    global settings
    password=os.getenv("KIP_1C_PASSWORD","")
    if password and len(password)<16:
        raise ValueError("KIP_1C_PASSWORD must have at least 16 characters.")
    settings=Settings(os.getenv("KIP_1C_LOGIN","").strip() or "1c",password,
                      os.getenv("KIP_1C_PRICE","").strip(),os.getenv("KIP_1C_WAREHOUSE","").strip()) if password else None


# Protocol

def answer(request,query,post):
    """Return the text reply for one request from 1C."""
    kind,mode=(query.get(key,[""])[0] for key in ("type","mode"))
    body=receive(request) if post else b""
    if mode=="checkauth":
        request.throttle("1c",20,300)
        authorize(request.headers.get("Authorization") or "")
        accept_kind(kind)
        return f"success\n{COOKIE}\n{start_run()}"
    run=active_run(request.headers.get("Cookie") or "")
    try:
        accept_kind(kind)
        if mode=="init":
            return f"zip=no\nfile_limit={PART_LIMIT}"
        name=query.get("filename",[""])[0]
        if mode=="file" and post:
            save_part(run,name,body)
        elif mode=="import":
            import_file(run,name)
        elif mode in ("deactivate","complete"):
            with store.database() as conn:
                begin(conn,run)
                # Newer 1C sends deactivate only after a full export, even though its files say "changes only".
                if all(file_states(conn,run).values()) and (mode=="deactivate" or is_full(conn,run)):
                    clear_missing(conn,run)
        else:
            raise Failure("Сайт не поддерживает эту команду обмена.")
        return "success"
    except Failure as failure:
        with store.database() as conn:
            conn.execute("UPDATE exchange_runs SET error=?,updated=? WHERE id=?",(str(failure)[:500],int(time.time()),run))
        raise

def receive(request):
    """Read the body before any check, so 1C gets the reason of a refusal and not a broken connection."""
    try:
        count=int(request.headers.get("Content-Length") or "0")
    except ValueError:
        count=0
    body=request.rfile.read(count) if 0<count<=PART_LIMIT else b""
    return body if len(body)==count else b""

def accept_kind(kind):
    if kind!="catalog":
        raise Failure("Сайт принимает из 1С только товары, цены и остатки. Отключите в 1С обмен заказами.")

def authorize(header):
    scheme,_,encoded=header.partition(" ")
    try:
        given=base64.b64decode(encoded,validate=True) if scheme.lower()=="basic" else b""
    except (ValueError,binascii.Error):
        given=b""
    if not hmac.compare_digest(given,f"{settings.login}:{settings.password}".encode()):
        raise Failure("Неверный логин или пароль обмена.")

def upload_folder():
    # Named after the database, so two shops in one folder never touch each other's files.
    return store.DB.with_name(store.DB.name+"-1c")

def start_run():
    token=secrets.token_urlsafe(32)
    now=int(time.time())
    with store.database() as conn:
        conn.execute("BEGIN IMMEDIATE")
        # A new exchange replaces an unfinished one together with its files. Visits without data are not kept.
        conn.execute("UPDATE exchange_runs SET token=NULL")
        conn.execute("DELETE FROM exchange_runs WHERE files='{}' AND error IS NULL")
        run=conn.execute("INSERT INTO exchange_runs(token,started,updated) VALUES(?,?,?)",
                         (store.token_digest(token),now,now)).lastrowid
        conn.execute("DELETE FROM exchange_runs WHERE id NOT IN (SELECT id FROM exchange_runs ORDER BY id DESC LIMIT ?)",(KEPT_RUNS,))
        # 1C may have nothing new to say about a product that staff have edited on the site since the last exchange.
        for row in conn.execute("SELECT DISTINCT sku FROM exchange_items WHERE sku IS NOT NULL").fetchall():
            rebuild(conn,run,row["sku"])
    shutil.rmtree(upload_folder(),ignore_errors=True)
    return token

def active_run(cookies):
    token=next((value.strip() for name,_,value in (item.partition("=") for item in cookies.split(";"))
                if name.strip()==COOKIE),"")
    with store.database() as conn:
        run=conn.execute("SELECT id FROM exchange_runs WHERE token=? AND started>?",
                         (store.token_digest(token),int(time.time())-RUN_SECONDS)).fetchone()
    if not run:
        raise Failure("Сеанс обмена завершён. Запустите обмен заново.")
    return run["id"]

def begin(conn,run):
    """Start a change, unless a newer exchange has begun since the request was accepted."""
    conn.execute("BEGIN IMMEDIATE")
    if not conn.execute("SELECT 1 FROM exchange_runs WHERE id=? AND token IS NOT NULL",(run,)).fetchone():
        raise Failure("Начат новый обмен, этот остановлен.")

def is_full(conn,run):
    return bool(conn.execute("SELECT full FROM exchange_runs WHERE id=?",(run,)).fetchone()["full"])

def saved_file(run,name):
    return upload_folder()/f"{run}-{hashlib.sha256(name.encode()).hexdigest()}.xml"

def file_states(conn,run):
    return json.loads(conn.execute("SELECT files FROM exchange_runs WHERE id=?",(run,)).fetchone()["files"])

def set_file(conn,run,name,imported):
    files=file_states(conn,run)
    files[name]=imported
    conn.execute("UPDATE exchange_runs SET files=?,updated=? WHERE id=?",
                 (json.dumps(files,ensure_ascii=False),int(time.time()),run))
    return files

def save_part(run,name,body):
    if not 0<len(name)<=300:
        raise Failure("1С не передала имя файла.")
    if not body:
        raise Failure(f"Часть файла передана не полностью или больше {PART_LIMIT//1024//1024} МБ. Запустите обмен заново.")
    if not name.lower().endswith(".xml"):
        return  # Photos stay on the site, so files from 1C other than data are accepted and dropped.
    target=saved_file(run,name)
    with store.database() as conn:
        begin(conn,run)
        if any(file_states(conn,run).values()):
            conn.execute("UPDATE exchange_runs SET stepwise=1 WHERE id=?",(run,))
        set_file(conn,run,name,False)
        target.parent.mkdir(mode=0o700,exist_ok=True)
        if sum(path.stat().st_size for path in target.parent.iterdir())+len(body)>RUN_LIMIT:
            raise Failure("Выгрузка слишком большая. Уменьшите отбор товаров в 1С.")
        with target.open("ab") as output:
            output.write(body)

def import_file(run,name):
    path=saved_file(run,name)
    with store.database() as conn:
        state=file_states(conn,run).get(name)
    if state is None:
        raise Failure(f"Файл «{name[:120]}» не был передан.")
    if state:
        return  # 1C repeats the command when it did not receive the previous answer.
    try:
        package=read_package(path)
        with store.database() as conn:
            begin(conn,run)
            if file_states(conn,run).get(name):
                return
            merge(conn,run,package)
            files=set_file(conn,run,name,True)
            if package.full:
                conn.execute("UPDATE exchange_runs SET full=1 WHERE id=?",(run,))
            if all(files.values()):
                conn.execute("UPDATE exchange_runs SET error=NULL WHERE id=?",(run,))
                # Missing goods are cleared after the last file of a full export. When 1C uploads files one by one,
                # the last one is not known until it says complete or deactivate.
                stepwise=conn.execute("SELECT stepwise FROM exchange_runs WHERE id=?",(run,)).fetchone()["stepwise"]
                if len(files)>1 and not stepwise and is_full(conn,run):
                    clear_missing(conn,run)
    except FileNotFoundError:
        raise Failure("Файла больше нет на сайте. Запустите обмен заново.") from None
    finally:
        # Parts are appended, so a repeated upload has to start from an empty file.
        path.unlink(missing_ok=True)


# CommerceML

class Package:
    """Builds one product or offer at a time, so a large file does not have to fit in memory."""
    def __init__(self):
        self.path=[]
        self.text=[]
        self.names=[]
        self.sizes=set()
        self.items=[]
        self.offers=[]
        self.full=False

    def doctype(self,*_):
        raise Failure("Файл из 1С содержит недопустимое объявление DOCTYPE.")

    def start(self,tag,attributes):
        if len(self.path)>60:
            raise Failure("Файл из 1С устроен неправильно.")
        self.flush()
        node=ET.Element(tag.rpartition("}")[2],attributes)
        if self.path:
            self.path[-1].append(node)
        self.path.append(node)
        if node.tag=="ПакетПредложений" and attributes.get("СодержитТолькоИзменения","").lower()=="false":
            self.full=True

    def data(self,text):
        self.text.append(text)

    def flush(self):
        if self.text and self.path and not len(self.path[-1]):
            self.path[-1].text="".join(self.text)
        self.text=[]

    def end(self,_):
        self.flush()
        node=self.path.pop()
        parent=self.path[-1].tag if self.path else ""
        if node.tag=="Товар" and parent=="Товары":
            self.items.append(read_item(node))
        elif node.tag=="Предложение" and parent=="Предложения":
            self.offers.append(read_offer(node))
        elif node.tag=="ТипыЦен":
            self.names+=[("price",*named(kind)) for kind in node.iter("ТипЦены")]
        elif node.tag=="Склады":
            self.names+=[("warehouse",*named(place)) for place in node.iter("Склад")]
        elif node.tag=="Группы" and parent=="Классификатор":
            self.read_groups(node,())
        elif node.tag=="Свойство" and parent=="Свойства":
            self.read_property(node)
        else:
            return
        if self.path:
            del self.path[-1][-1]

    def close(self):
        return self

    def read_groups(self,node,above):
        for group in node.findall("Группа"):
            ref,name=named(group)
            trail=(*above,name)
            self.names.append(("group",ref,"\n".join(trail)))
            for nested in group.findall("Группы"):
                self.read_groups(nested,trail)

    def read_property(self,node):
        ref,name=named(node)
        kind=trait(name)
        if kind:
            self.names.append((kind,ref,name))
            self.names+=[("value",text(option,"ИдЗначения"),text(option,"Значение")) for option in node.iter("Справочник")]

def text(node,path):
    return " ".join((node.findtext(path) or "").split())

def named(node):
    return text(node,"Ид"),text(node,"Наименование")

def trait(name):
    # "Размер одежды" is a size, "Размерная сетка" is not.
    found=re.match(r"(размер|цвет)\b",name.casefold())
    return {"размер":"size","цвет":"color"}[found[1]] if found else ""

def is_removed(node):
    return "удален" in (node.get("Статус","").casefold(),text(node,"Статус").casefold()) or text(node,"ПометкаУдаления") in ("true","1")

def read_item(node):
    return {"ref":text(node,"Ид"),"sku":text(node,"Артикул"),"name":text(node,"Наименование"),"removed":is_removed(node),
            "groups":[" ".join((group.text or "").split()) for group in node.findall("Группы/Ид")],
            "values":[(text(value,"Ид"),text(value,"Значение")) for value in node.findall("ЗначенияСвойств/ЗначенияСвойства")]}

def read_offer(node):
    traits=[(trait(text(entry,"Наименование")),text(entry,"Значение"))
            for entry in node.findall("ХарактеристикиТовара/ХарактеристикаТовара")]
    found={kind:value for kind,value in reversed(traits) if kind}
    if "size" not in found and len(traits)==1 and not traits[0][0]:
        # A single characteristic with a free name can only be the size.
        found["size"]=traits[0][1]
    # Older 1C: attributes of the offer's own Склад. Newer: Остатки with nested Склад.
    places={place.get("ИдСклада"):number(place.get("КоличествоНаСкладе")) for place in node.findall("Склад")}
    places|={text(place,"Ид"):number(text(place,"Количество")) for place in node.findall("Остатки/Остаток/Склад")}
    total=next((number(value) for value in (node.findtext("Количество"),node.findtext("Остатки/Остаток/Количество"))
                if value is not None),None)
    return {"ref":text(node,"Ид"),"removed":is_removed(node),
            "size":found.get("size"),"color":found.get("color"),
            "prices":[(text(price,"ИдТипаЦены"),number(text(price,"ЦенаЗаЕдиницу")),text(price,"Валюта"))
                      for price in node.findall("Цены/Цена")],
            "counts":(total,places) if places or total is not None else None}

def number(value):
    try:
        result=Decimal(re.sub(r"\s","",value or "0").replace(",","."))
    except InvalidOperation:
        result=None
    if result is None or not result.is_finite():
        raise Failure(f"1С передала непонятное число: «{value[:40]}».")
    return result

def read_package(path):
    parser=ET.XMLParser(target=Package())
    try:
        with path.open("rb") as source:
            while part:=source.read(1024*1024):
                parser.feed(part)
        return parser.close()
    except (ET.ParseError,LookupError,ValueError):
        raise Failure("Файл из 1С повреждён или передан не полностью. Запустите обмен заново.") from None


# Shop data

def listed(names):
    return ", ".join(f"«{name}»" for name in sorted(names)) or "нет ни одного"

def price_reader(conn,offers):
    """Return a function that picks the shop price of an offer, or None when 1C did not send it."""
    used={ref for offer in offers for ref,_,_ in offer["prices"]}
    if not used:
        return lambda offer:None
    conn.executemany("INSERT OR IGNORE INTO exchange_names(kind,ref,name) VALUES('price',?,?)",[(ref,ref) for ref in used])
    names={row["ref"]:row["name"] for row in conn.execute("SELECT ref,name FROM exchange_names WHERE kind='price'")}
    if settings.price:
        chosen={ref for ref,name in names.items() if name.casefold()==settings.price.casefold()}
        if not chosen:
            raise Failure(f"В 1С нет вида цены «{settings.price}». Есть: {listed(names.values())}.")
    elif len(names)==1:
        chosen=set(names)
    else:
        # Even when this file holds one of them, it can be the wholesale price.
        raise Failure(f"В 1С несколько видов цен: {listed(names.values())}. Укажите нужный в KIP_1C_PRICE.")
    def read(offer):
        for ref,amount,currency in offer["prices"]:
            if ref in chosen:
                if currency.strip(". ").upper() in FOREIGN:
                    raise Failure(f"Цена в 1С указана в валюте «{currency}», а на сайте цены в сомах.")
                price=int(amount.quantize(Decimal(1),ROUND_HALF_UP)) if abs(amount)<10**9 else 0
                return price if 1<=price<=2_000_000 else 0
        return None
    return read

def stock_reader(conn):
    """Return a function that reads the stock of an offer, or None when 1C did not send it."""
    names={row["ref"]:row["name"] for row in conn.execute("SELECT ref,name FROM exchange_names WHERE kind='warehouse'")}
    chosen={ref for ref,name in names.items() if name.casefold()==settings.warehouse.casefold()}
    def read(offer):
        if offer["counts"] is None:
            return None
        total,places=offer["counts"]
        if settings.warehouse:
            if not places and total:
                raise Failure("1С передаёт общий остаток без складов. Выберите склад в настройках обмена 1С и очистите KIP_1C_WAREHOUSE.")
            if places and not chosen:
                raise Failure(f"В 1С нет склада «{settings.warehouse}». Есть: {listed(names.values())}.")
            total=sum((count for ref,count in places.items() if ref in chosen),Decimal(0))
        elif total is None:
            total=sum(places.values(),Decimal(0))
        return int(min(max(total,0),100_000))
    return read

def merge(conn,run,package):
    """Save one file from 1C and update the shop products it mentions."""
    conn.executemany("INSERT INTO exchange_names(kind,ref,name) VALUES(?,?,?) ON CONFLICT(kind,ref) DO UPDATE SET name=excluded.name",
                     [entry for entry in package.names if entry[1]])
    names={(row["kind"],row["ref"]):row["name"] for row in conn.execute("SELECT kind,ref,name FROM exchange_names")}
    codes={row["sku"].translate(intake.LOOKALIKES):row["sku"]
           for row in conn.execute("SELECT sku FROM exchange_items WHERE sku IS NOT NULL")}|intake.known_codes(conn)
    changed=set()
    for item in package.items:
        changed.add(save_item(conn,item,names,codes))
    price_of,stock_of=price_reader(conn,package.offers),stock_reader(conn)
    for offer in package.offers:
        changed.add(save_offer(conn,run,offer,price_of(offer),stock_of(offer)))
    for sku in changed-{None}:
        rebuild(conn,run,sku)

def save_item(conn,item,names,codes):
    ref,_,part=item["ref"].partition("#")
    if not ref:
        return None
    found={}
    # Older 1C repeats a product for every characteristic. Its size then comes with the offer.
    for key,value in [] if part else item["values"]:
        kind=next((kind for kind in ("size","color") if (kind,key) in names),None)
        if kind and value:
            found[kind]=names.get(("value",value),value)
    trail=[name.casefold() for group in item["groups"] for name in names.get(("group",group),"").split("\n")]
    category=next((key for key,label in store.CATEGORIES.items() if label.casefold() in trail),"")
    sku=intake.clean_sku(item["sku"])
    problem=None
    if not intake.SKU.fullmatch(sku):
        problem=f"артикул «{sku}» не подходит для сайта" if sku else "не указан артикул"
        sku=None
    else:
        # The same code typed in Russian letters is the same product.
        sku=codes.setdefault(sku.translate(intake.LOOKALIKES),sku)
    known=conn.execute("SELECT sku FROM exchange_items WHERE ref=? AND sku IN (SELECT sku FROM products)",(ref,)).fetchone()
    if known and known["sku"]!=sku:
        # The product keeps its page, photos and request history under the first code.
        problem=f"артикул в 1С изменился на «{item['sku'][:40]}», на сайте остался {known['sku']}"
        sku=known["sku"]
    conn.execute("""INSERT INTO exchange_items(ref,sku,name,size,color,category,removed,problem) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(ref) DO UPDATE SET sku=excluded.sku,name=excluded.name,size=excluded.size,color=excluded.color,
            category=excluded.category,removed=excluded.removed,problem=excluded.problem""",
        (ref,sku,item["name"][:100],found.get("size"),found.get("color"),category,item["removed"],problem))
    return sku

def save_offer(conn,run,offer,price,stock):
    if not offer["ref"]:
        return None
    ref=offer["ref"].partition("#")[0]
    conn.execute("""INSERT INTO exchange_offers(ref,item,size,color,price,stock,removed,run) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(ref) DO UPDATE SET size=COALESCE(excluded.size,size),color=COALESCE(excluded.color,color),
            price=COALESCE(excluded.price,price),stock=COALESCE(excluded.stock,stock),
            removed=excluded.removed,run=COALESCE(excluded.run,run)""",
        (offer["ref"],ref,offer["size"],offer["color"],price,stock,offer["removed"],run if stock is not None else None))
    item=conn.execute("SELECT sku FROM exchange_items WHERE ref=?",(ref,)).fetchone()
    return item["sku"] if item else None

def clean_size(value):
    value=re.sub(r"\s","",value or "").upper().removeprefix("РАЗМЕР").removeprefix("Р.")
    return value.translate(SIZE_LETTERS)

def pick(rows,key,current):
    """Keep the current value while 1C still has it, otherwise take the first one."""
    values=[row[key] for row in rows if row[key]]
    return next((value for value in values if value.casefold()==current.casefold()),values[0] if values else "")

def rebuild(conn,run,sku):
    """Bring one shop product in line with everything 1C has sent about it."""
    rows=conn.execute("""SELECT o.ref,COALESCE(o.size,i.size) AS size,COALESCE(o.color,i.color,'') AS color,o.price,o.stock,
            o.removed OR i.removed AS removed,o.problem,i.name,i.category
        FROM exchange_offers o JOIN exchange_items i ON i.ref=o.item WHERE i.sku=? ORDER BY o.rowid""",(sku,)).fetchall()
    if not rows:
        return
    saved=conn.execute("SELECT info FROM products WHERE sku=?",(sku,)).fetchone()
    before=json.loads(saved["info"]) if saved else {"name":"","color":""}
    live=[row for row in rows if not row["removed"]]
    # One article is one page with one name and colour. Other goods under the same article are reported, not mixed in.
    name=pick(live,"name",before["name"])
    color=pick([row for row in live if row["name"]==name],"color",before["color"])
    if any(row["color"] and row["color"].casefold()==before["color"].casefold() for row in rows):
        # The photo shows this colour, so another one does not take its place when it is gone from 1C.
        color=before["color"]
    chosen,problems={},{}
    for row in live:
        size=clean_size(row["size"])
        if not row["name"]:
            problems[row["ref"]]="не указано название"
        elif row["name"].casefold()!=name.casefold():
            problems[row["ref"]]=f"под этим артикулом на сайте уже есть «{name}»"
        elif row["color"] and row["color"].casefold()!=color.casefold():
            problems[row["ref"]]=f"цвет «{row['color'][:50]}» под тем же артикулом, на сайте «{color[:50]}»"
        elif not intake.SIZE.fullmatch(size):
            problems[row["ref"]]=f"размер «{row['size'][:40]}» не подходит для сайта" if size else "не указан размер"
        elif size in chosen:
            problems[row["ref"]]=f"размер {size} повторяется под тем же артикулом"
        else:
            chosen[size]=row
    price=max((row["price"] or 0 for row in chosen.values()),default=0)
    if not price:
        problems|={row["ref"]:"не указана цена" for row in chosen.values()}
    conn.executemany("UPDATE exchange_offers SET problem=? WHERE ref=?",
                     [(problems.get(row["ref"]),row["ref"]) for row in rows if row["problem"]!=problems.get(row["ref"])])
    sizes={size:row["stock"] or 0 for size,row in chosen.items()}
    if saved:
        info=before|({"name":name} if name else {})|({"price":price} if price else {})
        updated=info!=before
        if updated:
            conn.execute("UPDATE products SET info=? WHERE sku=?",(json.dumps(info,ensure_ascii=False),sku))
        if any(row["stock"] is not None for row in rows):
            updated=set_stock(conn,sku,sizes) or updated
        if updated:
            conn.execute("UPDATE exchange_items SET changed=? WHERE sku=?",(run,sku))
    elif price and any(sizes.values()):
        # Goods that were sold out before the first exchange are not added.
        category=next(iter(chosen.values()))["category"]
        store.put_product(conn,{"sku":sku,"name":name,"category":category,
            "category_label":store.CATEGORIES.get(category,NO_CATEGORY),"color":color[:50],"price":price,"detail":"",
            "photo":None,"source":"","featured":False,"preview":False,"demo":False,
            "variants":[{"size":size,"stock":stock} for size,stock in sizes.items()]})
        store.set_hidden(conn,sku,True)
        conn.execute("UPDATE exchange_items SET created=? WHERE sku=?",(run,sku))

def set_stock(conn,sku,sizes):
    """Replace the stock of a product and keep its measurements. Sizes unknown to 1C are sold out."""
    before={row["size"]:row["stock"] for row in conn.execute("SELECT size,stock FROM variants WHERE sku=?",(sku,))}
    after=dict.fromkeys(before,0)|sizes
    conn.executemany("INSERT INTO variants(sku,size,stock) VALUES(?,?,?) ON CONFLICT(sku,size) DO UPDATE SET stock=excluded.stock",
                     [(sku,size,stock) for size,stock in after.items() if before.get(size)!=stock])
    return before!=after

def clear_missing(conn,run):
    """After a full export, goods that 1C no longer lists are sold out. Files without stock prove nothing."""
    if not conn.execute("SELECT 1 FROM exchange_offers WHERE run=?",(run,)).fetchone():
        return
    gone="NOT o.removed AND o.run IS NOT ?"
    skus={row["sku"] for row in conn.execute(
        f"SELECT i.sku FROM exchange_offers o JOIN exchange_items i ON i.ref=o.item WHERE {gone} AND i.sku IS NOT NULL",(run,))}
    conn.execute(f"UPDATE exchange_offers AS o SET stock=0,removed=1 WHERE {gone}",(run,))
    for sku in skus:
        rebuild(conn,run,sku)


# Staff workspace

def summary(conn):
    if not settings:
        return {"enabled":False}
    run=conn.execute("SELECT * FROM exchange_runs WHERE files!='{}' OR error IS NOT NULL ORDER BY id DESC LIMIT 1").fetchone()
    # Only goods in stock are listed: old cards without a size do not need attention.
    problems=[dict(row) for row in conn.execute("""
        SELECT i.name,i.sku,i.problem FROM exchange_items i WHERE i.problem IS NOT NULL AND NOT i.removed
            AND EXISTS(SELECT 1 FROM exchange_offers o WHERE o.item=i.ref AND o.stock>0 AND NOT o.removed)
        UNION SELECT i.name,i.sku,o.problem FROM exchange_offers o JOIN exchange_items i ON i.ref=o.item
            WHERE o.problem IS NOT NULL AND o.stock>0 ORDER BY 1,3""")]
    lost=conn.execute("""SELECT count(*) AS n FROM exchange_offers WHERE stock>0 AND NOT removed
        AND item NOT IN (SELECT ref FROM exchange_items)""").fetchone()["n"]
    if lost:
        problems.insert(0,{"name":"Остатки без карточек товара","sku":None,"problem":f"{lost}. Запустите в 1С полную выгрузку"})
    last=None
    if run:
        totals=conn.execute("""SELECT count(DISTINCT CASE WHEN changed=:run THEN sku END) AS changed,
            count(DISTINCT CASE WHEN created=:run THEN sku END) AS created FROM exchange_items""",{"run":run["id"]}).fetchone()
        last={"updated":run["updated"],"state":run_state(run),"error":run["error"],**totals}
    return {"enabled":True,"last":last,
            "waiting":conn.execute("""SELECT count(DISTINCT sku) AS n FROM exchange_items
                WHERE created IS NOT NULL AND sku IN (SELECT sku FROM hidden_products)""").fetchone()["n"],
            "problems":problems[:100],"problem_count":len(problems)}

def run_state(run):
    if run["error"]:
        return "failed"
    files=json.loads(run["files"])
    if files and all(files.values()):
        return "done"
    return "running" if time.time()-run["updated"]<600 else "interrupted"

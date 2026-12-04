import argparse
import hashlib
import json
import mimetypes
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.error
from collections import defaultdict,deque
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs,urlsplit

import assistance as ai
import intake
import store
from commerce.tryon_budget import DEFAULT_BUDGET, QuotaReached, reserve
from integrations import pruna

PUBLIC=store.ROOT/"public"
PRIVATE_MEDIA=store.ROOT/"private_media"
PHOTO_NAMES=frozenset((
    "bordeaux.webp","cocoa.webp","graphite.webp","heritage.webp","mist.webp",
    "pastels.webp","stone.webp","tobacco.webp","try-before.webp","try-graphite.webp",
    "try-stone.webp","try-tobacco.webp",
))
LOGO_FALLBACKS={"kip-logo.png":"sample-logo.png","kip-logo-light.png":"sample-logo-light.png"}
TRYON_MONTHLY_LIMIT=DEFAULT_BUDGET
TRYON_TURBO=True
COOKIE="kip_session"
MAX_BODY=31*1024*1024
EMAIL=re.compile(r"^[^@\s]{1,80}@[^@\s.]+(?:\.[^@\s.]+)+$")
PAGES={"/","/catalog","/fitting","/login","/account","/team","/stylist","/product"}
DEMO=False
PLAN="plus"
limits=defaultdict(deque)
lock=threading.Lock()
photo_slots=threading.BoundedSemaphore(2)

def public_catalog(catalog):
    for product in catalog:
        for variant in product["variants"]:
            variant["stock"]=int(variant["stock"]>0)

class Reject(Exception):
    def __init__(self,status,message):
        self.status=status
        self.message=message

def response_headers(body,kind,headers=None,cache=False):
    return [
        ("Content-Type",kind),
        ("Content-Length",str(len(body))),
        ("X-Content-Type-Options","nosniff"),
        ("Referrer-Policy","strict-origin-when-cross-origin"),
        ("X-Frame-Options","DENY"),
        ("Cache-Control","public, max-age=3600" if cache else "no-store"),
        ("Content-Security-Policy","default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"),
        *((headers or {}).items()),
    ]


class Application:
    secure_cookie=False

    def origins(self):
        return {"http://"+host for host in self.hosts()}

    def send_json(self,value,status=200,headers=None):
        self.send_payload(status,json.dumps(value,ensure_ascii=False).encode(),"application/json; charset=utf-8",headers)

    def cookie(self):
        jar=SimpleCookie()
        try:
            jar.load(self.headers.get("Cookie",""))
            return jar[COOKIE+"_"+PLAN].value if COOKIE+"_"+PLAN in jar else ""
        except Exception:
            return ""

    def session_header(self,token="",expires=0):
        secure="; Secure" if self.secure_cookie else ""
        return {"Set-Cookie":f"{COOKIE}_{PLAN}={token}; Path=/; Max-Age={expires}; HttpOnly; SameSite=Lax{secure}"}

    def credentials(self,body):
        email=str(body.get("email","")).strip().lower()
        password=body.get("password")
        if not EMAIL.fullmatch(email) or len(email)>160:
            raise Reject(400,"Введите корректный email.")
        if not isinstance(password,str) or not 10<=len(password)<=128:
            raise Reject(400,"Пароль должен содержать от 10 до 128 символов.")
        return email,password

    def load_body(self):
        if self.headers.get("Content-Type","").split(";")[0]!="application/json":
            raise Reject(415,"Ожидается JSON.")
        try:
            count=int(self.headers.get("Content-Length","0"))
        except ValueError as exc:
            raise Reject(400,"Не удалось прочитать запрос.") from exc
        if not 0<count<=MAX_BODY:
            raise Reject(413,"Запрос слишком большой.")
        try:
            value=json.loads(self.rfile.read(count))
        except (json.JSONDecodeError,UnicodeDecodeError) as exc:
            raise Reject(400,"Не удалось прочитать запрос.") from exc
        if not isinstance(value,dict):
            raise Reject(400,"Не удалось прочитать запрос.")
        return value

    def throttle(self,label,count,period,identity=None):
        key=(self.client_address[0] if identity is None else identity,label)
        current=time.monotonic()
        with lock:
            queue=limits[key]
            while queue and queue[0]<=current-period:
                queue.popleft()
            if len(queue)>=count:
                raise Reject(429,"Слишком много запросов. Попробуйте позже.")
            queue.append(current)

    def protect(self,user,role=None):
        if user is None:
            raise Reject(401,"Войдите, чтобы продолжить.")
        if role and user["role"]!=role:
            raise Reject(403,"У вашей учётной записи нет доступа.")
        return user

    def auth_response(self,conn,user):
        active=self.cookie()
        if active:
            conn.execute("DELETE FROM sessions WHERE token=?",(store.token_digest(active),))
        token=store.start_session(conn,user["id"])
        conn.commit()
        self.send_json({"user":dict(user)},headers=self.session_header(token,86400*store.AUTH_DAYS))

    def get_api(self,path,query):
        with store.database() as conn:
            user=store.active_user(conn,self.cookie())
            if path=="/api/session":
                features=ai.features() if PLAN=="plus" else {"stylist":False,"try_on":False}
                features["try_on"]=features["try_on"] and bool(TRYON_MONTHLY_LIMIT)
                self.send_json({"user":dict(user) if user else None,"demo":DEMO,"plan":PLAN,"features":features})
            elif path=="/api/catalog":
                catalog=store.products(conn)
                if not user or user["role"]!="staff":
                    public_catalog(catalog)
                self.send_json({"products":catalog})
            elif path=="/api/favorites":
                self.protect(user,"buyer")
                self.send_json({"skus":[row["sku"] for row in conn.execute("SELECT sku FROM favorites WHERE user_id=?",(user["id"],))]})
            elif path=="/api/account/requests" and PLAN=="plus":
                buyer=self.protect(user,"buyer")
                before=query.get("before",["0"])[0]
                if not re.fullmatch(r"[0-9]{1,18}",before):
                    raise Reject(400,"Не удалось открыть эту страницу истории.")
                self.send_json(store.buyer_requests(conn,buyer["id"],int(before)))
            elif path=="/api/team/metrics":
                self.protect(user,"staff")
                days=30 if query.get("days")==["30"] else 7
                code=query.get("code",[""])[0].strip().upper()[:30] if PLAN=="plus" else ""
                self.send_json(store.analytics(conn,days,include_looks=PLAN=="plus",request_code=code))
            elif path=="/api/team/requests" and PLAN=="plus":
                self.protect(user,"staff")
                code=query.get("code",[""])[0].strip().upper()[:30]
                state=query.get("state",["all"])[0]
                before=query.get("before",["0"])[0]
                if state not in ("all","open","purchased",*store.REQUEST_STATUSES) or not re.fullmatch(r"[0-9]{1,18}",before):
                    raise Reject(400,"Проверьте фильтры заявок.")
                self.send_json(store.team_requests(conn,code,state,int(before)))
            elif path=="/api/team/template":
                self.protect(user,"staff")
                self.send_payload(200,intake.template_bytes(),"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                  {"Content-Disposition":'attachment; filename="KiP-import-template.xlsx"'})
            elif path in ("/api/team/example-table","/api/team/example-photos") and DEMO and PLAN=="plus":
                self.protect(user,"staff")
                if path.endswith("/example-table"):
                    self.send_payload(200,intake.example_table_bytes(),"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                                      {"Content-Disposition":'attachment; filename="KiP-example-supplier.xlsx"'})
                else:
                    fallback=PUBLIC/"media"/"sample-photo.webp"
                    photos=[source.read_bytes() if source.is_file() else fallback.read_bytes()
                            for source in (PRIVATE_MEDIA/"graphite.webp",PRIVATE_MEDIA/"stone.webp")]
                    self.send_payload(200,intake.example_photo_bytes(*photos),"application/zip",
                                      {"Content-Disposition":'attachment; filename="KiP-example-photos.zip"'})
            else:
                raise Reject(404,"Страница не найдена.")

    def post_api(self,path,data):
        if PLAN=="basic" and path in ("/api/photo","/api/stylist","/api/size","/api/look-request","/api/request/whatsapp"):
            raise Reject(404,"Эта функция доступна в расширенной версии.")
        if path=="/api/photo":
            return self.try_photo(data)
        if path=="/api/stylist":
            self.throttle("stylist",25,3600)
            with store.database() as conn:
                catalog=store.products(conn)
            result=ai.suggest(catalog,data.get("occasion"),data.get("budget"),data.get("size"))
            public_catalog(result["items"])
            self.send_json(result)
            return

        with store.database() as conn:
            if path=="/api/look-request":
                self.throttle("request",90,3600)
                user=store.active_user(conn,self.cookie())
                buyer_id=user["id"] if user and user["role"]=="buyer" else None
                result=self.prepare_look(conn,data,buyer_id)
                conn.commit()
                self.send_json(result)
                return
            if path=="/api/request/whatsapp":
                self.throttle("whatsapp",120,3600)
                code=str(data.get("code",""))[:30]
                if not conn.execute("SELECT 1 FROM events WHERE kind='request' AND code=?",(code,)).fetchone():
                    raise Reject(404,"Заявка не найдена.")
                conn.execute("""INSERT OR IGNORE INTO events(created,kind,code)
                    VALUES(?,'whatsapp',?)""",(int(time.time()),code))
                conn.commit()
                self.send_json({})
                return
            user=store.active_user(conn,self.cookie())
            if path=="/api/login":
                self.throttle("login",20,300)
                email,password=self.credentials(data)
                known=conn.execute("SELECT * FROM users WHERE email=?",(email,)).fetchone()
                if not known or not store.check_password(password,known["password"]):
                    raise Reject(401,"Проверьте email и пароль.")
                role=data.get("role")
                if role not in ("buyer","staff") or known["role"]!=role:
                    raise Reject(403,"Откройте раздел входа для вашей учётной записи.")
                self.auth_response(conn,{key:known[key] for key in ("id","email","name","role")})
                return
            if path=="/api/register":
                self.throttle("register",12,300)
                email,password=self.credentials(data)
                name=str(data.get("name","")).strip()[:60]
                if not name:
                    raise Reject(400,"Укажите имя.")
                try:
                    created=store.account(conn,email,password,name)
                except sqlite3.IntegrityError as exc:
                    raise Reject(409,"Такой email уже зарегистрирован.") from exc
                self.auth_response(conn,created)
                return
            if path=="/api/demo":
                if not DEMO or data.get("role") not in ("buyer","staff"):
                    raise Reject(404,"Демо отключено.")
                email="demo-team@kip.invalid" if data["role"]=="staff" else "demo-buyer@kip.invalid"
                demo=conn.execute("SELECT id,name,email,role FROM users WHERE email=?",(email,)).fetchone()
                self.auth_response(conn,demo)
                return
            if path=="/api/logout":
                conn.execute("DELETE FROM sessions WHERE token=?",(store.token_digest(self.cookie()),))
                conn.commit()
                self.send_json({},headers=self.session_header())
                return
            if path.startswith("/api/team/"):
                team=self.protect(user,"staff")
                self.post_team(conn,team,path,data)
                return
            sku=str(data.get("sku",""))[:80]
            product=store.find_product(conn,sku)
            if not product:
                raise Reject(404,"Товар не найден.")
            if path=="/api/favorites":
                self.protect(user,"buyer")
                if data.get("enabled") is True:
                    conn.execute("INSERT OR IGNORE INTO favorites VALUES(?,?)",(user["id"],sku))
                else:
                    conn.execute("DELETE FROM favorites WHERE user_id=? AND sku=?",(user["id"],sku))
                result={}
            elif path=="/api/size":
                result=ai.size_for(product,data.get("chest"),data.get("waist"),data.get("fit"))
            elif path=="/api/event":
                self.throttle("event",240,3600)
                if data.get("kind") not in ("view","try"):
                    raise Reject(400,"Событие не поддерживается.")
                store.record(conn,data["kind"],sku)
                result={}
            elif path=="/api/request":
                self.throttle("request",90,3600)
                size=data.get("size") or ""
                if size and not any(v["size"]==size for v in product["variants"]):
                    raise Reject(400,"Выберите размер из карточки.")
                code="KIP-"+secrets.token_hex(5).upper()
                store.record(conn,"request",sku,size,code)
                time_text=str(data.get("time","")).strip()[:85]
                message=f"Здравствуйте, KiP! Хочу примерить {product['name']} ({sku}).\nРазмер: {size or 'уточню'}\n"
                if time_text:
                    message+=f"Удобное время: {time_text}\n"
                message+=f"Код заявки: {code}\nПодтвердите, пожалуйста, наличие и время визита."
                result={"code":code,"text":message}
            else:
                raise Reject(404,"Страница не найдена.")
            conn.commit()
            self.send_json(result)

    def prepare_look(self,conn,data,buyer_id=None):
        key=data.get("request_key")
        items=data.get("items")
        if not isinstance(key,str) or not re.fullmatch(r"[a-f0-9-]{36}",key):
            raise Reject(400,"Откройте заявку заново.")
        if not isinstance(items,list) or not 1<=len(items)<=6:
            raise Reject(400,"Добавьте от одной до шести вещей к примерке.")
        fulfillment=data.get("fulfillment","visit")
        if fulfillment not in ("visit","delivery"):
            raise Reject(400,"Выберите примерку или доставку.")
        conn.execute("BEGIN IMMEDIATE")
        previous=conn.execute("SELECT code,text,buyer_id FROM look_requests WHERE request_key=?",(key,)).fetchone()
        if previous:
            if previous["buyer_id"]!=buyer_id:
                raise Reject(409,"Заявка уже сохранена в другой сессии. Обновите страницу и подготовьте новое сообщение.")
            return {"code":previous["code"],"text":previous["text"]}
        products={item["sku"]:item for item in store.products(conn)}
        lines={}
        for entry in items:
            if not isinstance(entry,dict):
                raise Reject(400,"Не удалось прочитать список вещей.")
            sku=entry.get("sku")
            size=entry.get("size","")
            if not isinstance(sku,str) or not isinstance(size,str) or sku in lines:
                raise Reject(400,"Проверьте список вещей и размеры.")
            item=products.get(sku)
            if not item or item["category"] not in store.CATEGORIES:
                raise Reject(404,"Одна из вещей больше не доступна в каталоге.")
            if size and not any(v["size"]==size and v["stock"]>0 for v in item["variants"]):
                raise Reject(409,f"{item['name']}: размер {size} недоступен. Обновите каталог и выберите размер снова.")
            lines[sku]=(item["name"],size)
        code="KIP-"+secrets.token_hex(5).upper()
        if len(lines)==1:
            sku,(name,size)=next(iter(lines.items()))
            introduction="Интересует доставка этой модели" if fulfillment=="delivery" else "Хочу примерить модель"
            message=f"Здравствуйте, KiP! {introduction} «{name}» ({sku}).\nРазмер: {size or 'уточню'}\n"
        else:
            action="заказать" if fulfillment=="delivery" else "примерить"
            message=f"Здравствуйте, KiP! Хочу {action} эти вещи:\n"
            message+="".join(f"{i}. {name} ({sku}) · размер {size or 'уточню'}\n"
                             for i,(sku,(name,size)) in enumerate(lines.items(),1))
        if fulfillment=="delivery":
            message+=f"Код заявки: {code}\nПодтвердите, пожалуйста, наличие и условия доставки."
        else:
            time_text=str(data.get("time","")).strip()[:85]
            if time_text:
                message+=f"Удобное время: {time_text}\n"
            message+=f"Код заявки: {code}\nПодтвердите, пожалуйста, наличие и время визита."
        conn.execute("INSERT INTO look_requests(code,request_key,text,buyer_id) VALUES(?,?,?,?)",(code,key,message,buyer_id))
        conn.executemany("INSERT INTO look_items(code,sku,size) VALUES(?,?,?)",
                         ((code,sku,size) for sku,(_,size) in lines.items()))
        store.record(conn,"request",code=code)
        return {"code":code,"text":message}

    def post_team(self,conn,team,path,data):
        if path=="/api/team/import-columns" and PLAN=="plus":
            raw=intake.decode(data.get("table"),6*1024*1024)
            result=intake.inspect_columns(conn,raw,str(data.get("name","")))
        elif path=="/api/team/preview":
            if data.get("example") is True and DEMO:
                result=intake.prepare(conn,team["id"],intake.template_bytes(),"example.xlsx")
            else:
                raw=intake.decode(data.get("table"),6*1024*1024)
                archive=intake.decode(data["photos"],14*1024*1024) if data.get("photos") else b""
                mapping=data.get("mapping") if PLAN=="plus" else None
                result=intake.prepare(conn,team["id"],raw,str(data.get("name","")),archive,
                                      mapping=mapping,signature=data.get("signature"),
                                      remember=mapping is not None and data.get("remember") is True)
        elif path=="/api/team/publish":
            result=intake.publish(conn,team["id"],str(data.get("batch",""))[:150])
        elif path=="/api/team/save":
            result=self.save_team_product(conn,data)
        elif path=="/api/team/request-status" and PLAN=="plus":
            code=str(data.get("code",""))[:30]
            next_status=data.get("status")
            if next_status not in store.REQUEST_STATUSES:
                raise Reject(400,"Выберите статус из списка.")
            conn.execute("BEGIN IMMEDIATE")
            if not conn.execute("SELECT 1 FROM events WHERE kind='request' AND code=?",(code,)).fetchone():
                raise Reject(404,"Заявка не найдена.")
            conn.execute("""INSERT INTO request_status(code,status,updated) VALUES(?,?,?)
                ON CONFLICT(code) DO UPDATE SET status=excluded.status, updated=excluded.updated
                WHERE request_status.status!=excluded.status""",(code,next_status,int(time.time())))
            result={"status":next_status}
        elif path=="/api/team/purchase":
            code=str(data.get("code",""))[:30]
            conn.execute("BEGIN IMMEDIATE")
            request=conn.execute("SELECT sku,size FROM events WHERE kind='request' AND code=?",(code,)).fetchone()
            if not request:
                raise Reject(404,"Заявка не найдена.")
            if not conn.execute("SELECT 1 FROM events WHERE kind='purchase' AND code=?",(code,)).fetchone():
                members=[row["sku"] for row in conn.execute("SELECT sku FROM look_items WHERE code=?",(code,))]
                if members:
                    selected=data.get("skus",members if len(members)==1 else [])
                    if not isinstance(selected,list) or not selected or any(sku not in members for sku in selected):
                        raise Reject(400,"Отметьте вещи из этой заявки, которые купили.")
                    conn.executemany("UPDATE look_items SET purchased=1 WHERE code=? AND sku=?",
                                     ((code,sku) for sku in set(selected)))
                store.record(conn,"purchase",request["sku"],request["size"],code)
            result={}
        else:
            raise Reject(404,"Страница не найдена.")
        conn.commit()
        self.send_json(result)

    def save_team_product(self,conn,data):
        bulk="variants" in data and PLAN=="plus"
        variant_keys=("size","stock","chest_cm","waist_cm")
        if bulk:
            raw_variants=data["variants"]
            if not isinstance(raw_variants,list) or not 1<=len(raw_variants)<=24 or not all(isinstance(variant,dict) for variant in raw_variants):
                raise Reject(400,"Добавьте от одного до 24 размеров.")
            shared={key:data.get(key) for key in ("sku","name","category","color","price","description")}
            rows=[intake.normalize({**shared,**{key:variant.get(key) for key in variant_keys}}) for variant in raw_variants]
            if len({row["size"] for row in rows})!=len(rows):
                raise Reject(400,"Каждый размер должен быть указан один раз.")
        else:
            rows=[intake.normalize({**data,"image":""})]
        row=rows[0]
        photo=intake.safe_image(intake.decode(data["photo"],intake.MAX_IMAGE)) if data.get("photo") else None
        conn.execute("BEGIN IMMEDIATE")
        previous=store.find_product(conn,row["sku"]) or {}
        if bulk and previous:
            raise Reject(409,"Такой артикул уже есть. Откройте его через список товаров.")
        update={"sku":row["sku"],"name":row["name"],"category":row["category"],"category_label":store.CATEGORIES[row["category"]],
                "color":row["color"],"price":row["price"],"detail":row["description"],"photo":previous.get("photo"),
                "source":previous.get("source",""),"featured":previous.get("featured",False),"preview":previous.get("preview",False),
                "demo":previous.get("demo",False),"variants":[{key:variant[key] for key in ("size","stock","chest","waist")} for variant in rows]}
        if photo:
            name=hashlib.sha256(photo).hexdigest()+".jpg"
            conn.execute("INSERT OR IGNORE INTO media VALUES(?,?)",(name,photo))
            update["photo"]="/uploads/"+name
        store.put_product(conn,update)
        return {"sku":row["sku"],"sizes":len(rows)}

    def try_photo(self,data):
        key=os.getenv(ai.PHOTO_KEY)
        if not key or not TRYON_MONTHLY_LIMIT:
            raise Reject(503,"Примерка по вашему фото пока недоступна.")
        if data.get("consent") is not True:
            raise Reject(400,"Подтвердите согласие на обработку своего фото.")
        with store.database() as conn:
            user=self.protect(store.active_user(conn,self.cookie()),"buyer")
        self.throttle("try-on-account",20,3600,identity=user["id"])
        sku=str(data.get("sku",""))[:80]
        person=intake.safe_image(intake.decode(data.get("photo"),intake.MAX_IMAGE))
        with store.database() as conn:
            product=store.find_product(conn,sku)
            photo=product.get("photo") if product else None
            if not photo:
                raise Reject(400,"У этой модели пока нет фото для виртуальной примерки.")
            if photo.startswith("/media/"):
                filename=Path(photo).name
                source=PRIVATE_MEDIA/filename
                garment=source.read_bytes() if filename in PHOTO_NAMES and source.is_file() else None
            elif photo.startswith("/uploads/"):
                garment=store.image_upload(conn,Path(photo).name)
            else:
                garment=None
        if not garment:
            raise Reject(400,"Для этой модели пока нет фотографии для примерки.")
        garment=intake.safe_image(garment)
        if not photo_slots.acquire(blocking=False):
            raise Reject(429,"Примерочная занята. Попробуйте через несколько секунд.")
        try:
            with store.database() as conn:
                reserve(conn,user["id"],8 if TRYON_TURBO else 15,TRYON_MONTHLY_LIMIT)
            result=pruna.generate(person,garment,key,turbo=TRYON_TURBO)
        except QuotaReached as exc:
            raise Reject(429,str(exc)) from exc
        except (ValueError,TypeError,KeyError,urllib.error.URLError,TimeoutError) as exc:
            raise Reject(502,"Не удалось подготовить превью. Размер можно подобрать по меркам.") from exc
        finally:
            photo_slots.release()
        with store.database() as conn:
            store.record(conn,"try",sku)
        self.send_json({"image":result})

    def handle_route(self,post=False):
        try:
            if self.headers.get("Host") not in self.hosts():
                raise Reject(421,"Откройте сайт по его настроенному адресу.")
            parsed=urlsplit(self.path)
            path=parsed.path
            if post:
                origin=self.headers.get("Origin")
                if origin and origin not in self.origins():
                    raise Reject(403,"Запрос пришёл с другого сайта.")
                return self.post_api(path,self.load_body())
            if path.startswith("/api/"):
                return self.get_api(path,parse_qs(parsed.query))
            if re.fullmatch(r"/uploads/[a-f0-9]{64}\.jpg",path):
                with store.database() as conn:
                    result=store.image_upload(conn,Path(path).name)
                if not result:
                    raise Reject(404,"Фото не найдено.")
                return self.send_payload(200,result,"image/jpeg",cache=True)
            if PLAN=="basic" and path in ("/fitting","/stylist"):
                return self.send_payload(303,b"","text/plain",{"Location":"/catalog"})
            if path in PAGES:
                return self.send_payload(200,(PUBLIC/"index.html").read_bytes(),"text/html; charset=utf-8")
            if path.startswith("/media/") and path.count("/")==2:
                name=path.rsplit("/",1)[1]
                fallback=LOGO_FALLBACKS.get(name,"sample-photo.webp" if name in PHOTO_NAMES else None)
                if fallback:
                    private=PRIVATE_MEDIA/name
                    image=private if private.is_file() else PUBLIC/"media"/fallback
                    return self.send_payload(200,image.read_bytes(),mimetypes.guess_type(image)[0])
            candidate=(PUBLIC/path.lstrip("/")).resolve()
            if candidate.is_relative_to(PUBLIC) and candidate.is_file() and candidate.suffix in {".png",".webp",".jpg",".css",".js",".woff2",".svg"}:
                return self.send_payload(200,candidate.read_bytes(),mimetypes.guess_type(candidate)[0] or "application/octet-stream",
                                         cache=candidate.parent.name=="media")
            raise Reject(404,"Страница не найдена.")
        except Reject as failure:
            self.send_json({"error":failure.message},failure.status)
        except intake.InputError as failure:
            self.send_json({"error":str(failure)},400)
        except (sqlite3.OperationalError,TimeoutError,OSError):
            self.send_json({"error":"Не удалось завершить запрос. Попробуйте ещё раз."},503)

class Handler(Application, BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.request.settimeout(20)

    def hosts(self):
        port=self.server.server_port
        return {f"127.0.0.1:{port}",f"localhost:{port}"}

    def send_payload(self,status,body,kind,headers=None,cache=False):
        self.send_response(status)
        for name,value in response_headers(body,kind,headers,cache):
            self.send_header(name,value)
        self.end_headers()
        if self.command == "HEAD":
            return
        try:
            self.wfile.write(body)
        except (BrokenPipeError,ConnectionResetError):
            return

    def do_GET(self):
        self.handle_route()

    def do_HEAD(self):
        self.handle_route()

    def do_POST(self):
        self.handle_route(post=True)

def configure(*, demo=False, plan="plus", db=None):
    global DEMO, PLAN, TRYON_MONTHLY_LIMIT, TRYON_TURBO
    DEMO=demo
    PLAN=plan
    mode=os.getenv("KIP_PRUNA_MODE","turbo")
    if mode not in ("turbo","standard"):
        raise ValueError("KIP_PRUNA_MODE must be turbo or standard.")
    TRYON_TURBO=mode=="turbo"
    try:
        TRYON_MONTHLY_LIMIT=int(os.getenv("KIP_TRYON_MONTHLY_MILLIUSD",str(DEFAULT_BUDGET)))
    except ValueError as exc:
        raise ValueError("KIP_TRYON_MONTHLY_MILLIUSD must be a nonnegative integer.") from exc
    if TRYON_MONTHLY_LIMIT < 0:
        raise ValueError("KIP_TRYON_MONTHLY_MILLIUSD must be a nonnegative integer.")
    if db:
        store.DB=Path(db)
    admin=os.getenv("KIP_ADMIN_EMAIL","").strip().lower()
    secret=os.getenv("KIP_ADMIN_PASSWORD","")
    if (admin or secret) and (not EMAIL.fullmatch(admin) or len(secret)<10):
        raise ValueError("Set a valid KIP_ADMIN_EMAIL and a KIP_ADMIN_PASSWORD of at least 10 characters.")
    store.initialize(DEMO,admin,secret)


def main():
    options=argparse.ArgumentParser(description="KiP local storefront")
    options.add_argument("--port",type=int,default=8755)
    options.add_argument("--demo",action="store_true")
    options.add_argument("--plan",choices=["basic","plus"],default="plus")
    options.add_argument("--db",type=Path)
    args=options.parse_args()
    try:
        configure(demo=args.demo,plan=args.plan,db=args.db)
    except ValueError as exc:
        options.error(str(exc))
    service=ThreadingHTTPServer(("127.0.0.1",args.port),Handler)
    print(f"KiP: http://127.0.0.1:{service.server_port}",flush=True)
    try:
        service.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        service.server_close()

if __name__=="__main__":
    main()

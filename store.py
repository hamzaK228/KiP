import hashlib
import hmac
import json
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DB = ROOT / "data" / "kip.sqlite"
AUTH_DAYS = 7
CATEGORIES = {"outer": "Куртки", "knit": "Трикотаж", "shirt": "Рубашки", "outfit": "Комплекты", "trousers": "Брюки"}
SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('buyer','staff')), password TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS products (sku TEXT PRIMARY KEY, info TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS variants (
    sku TEXT REFERENCES products(sku) ON DELETE CASCADE, size TEXT NOT NULL,
    stock INTEGER NOT NULL CHECK(stock >= 0), chest REAL, waist REAL, PRIMARY KEY(sku,size)
);
CREATE TABLE IF NOT EXISTS media (name TEXT PRIMARY KEY, body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS favorites (
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    sku TEXT REFERENCES products(sku) ON DELETE CASCADE, PRIMARY KEY(user_id,sku)
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, created INTEGER NOT NULL, kind TEXT NOT NULL,
    sku TEXT REFERENCES products(sku), size TEXT, code TEXT
);
CREATE INDEX IF NOT EXISTS event_period ON events(created,kind);
CREATE TABLE IF NOT EXISTS tryon_usage (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL,
    period TEXT NOT NULL, cost_milliusd INTEGER NOT NULL CHECK(cost_milliusd > 0)
);
CREATE INDEX IF NOT EXISTS tryon_period ON tryon_usage(period);
CREATE INDEX IF NOT EXISTS tryon_account ON tryon_usage(user_id,created);
CREATE TABLE IF NOT EXISTS look_requests (
    code TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, text TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS look_items (
    code TEXT NOT NULL REFERENCES look_requests(code), sku TEXT NOT NULL REFERENCES products(sku),
    size TEXT NOT NULL, purchased INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(code,sku)
);
CREATE TABLE IF NOT EXISTS imports (
    id TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id), created INTEGER NOT NULL,
    rows TEXT NOT NULL, files TEXT NOT NULL, applied INTEGER NOT NULL DEFAULT 0
);
"""

@contextmanager
def database():
    conn = sqlite3.connect(DB,timeout=8)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()

def hash_password(password, salt=None):
    salt = salt if salt is not None else secrets.token_bytes(16)
    result = hashlib.scrypt(password.encode(),salt=salt,n=16384,r=8,p=1)
    return salt.hex()+":"+result.hex()

def check_password(password, stored):
    salt = bytes.fromhex(stored.split(":")[0])
    return hmac.compare_digest(hash_password(password,salt),stored)

def account(conn, email, password, name, role="buyer"):
    cursor = conn.execute("INSERT INTO users(email,name,role,password) VALUES(?,?,?,?)",
                          (email,name,role,hash_password(password)))
    return conn.execute("SELECT id,email,name,role FROM users WHERE id=?",(cursor.lastrowid,)).fetchone()

def image_upload(conn, name):
    row = conn.execute("SELECT body FROM media WHERE name=?",(name,)).fetchone()
    return row["body"] if row else None

def put_product(conn, product):
    payload = {key: value for key,value in product.items() if key not in ("sku","variants")}
    conn.execute("INSERT INTO products VALUES(?,?) ON CONFLICT(sku) DO UPDATE SET info=excluded.info",
                 (product["sku"],json.dumps(payload,ensure_ascii=False)))
    conn.executemany("""INSERT INTO variants VALUES(?,?,?,?,?) ON CONFLICT(sku,size)
        DO UPDATE SET stock=excluded.stock,chest=excluded.chest,waist=excluded.waist""",
        [(product["sku"],v["size"],v["stock"],v.get("chest"),v.get("waist")) for v in product["variants"]])

def products(conn):
    results=[]
    variants={}
    for row in conn.execute("SELECT * FROM variants ORDER BY rowid"):
        variants.setdefault(row["sku"],[]).append({key:row[key] for key in ("size","stock","chest","waist")})
    for row in conn.execute("SELECT * FROM products ORDER BY rowid"):
        results.append(dict(json.loads(row["info"]),sku=row["sku"],variants=variants.get(row["sku"],[])))
    return results

def find_product(conn, sku):
    return next((product for product in products(conn) if product["sku"]==sku),None)

def start_session(conn, user_id):
    token=secrets.token_urlsafe(32)
    now=int(time.time())
    conn.execute("DELETE FROM sessions WHERE expires<?",(now,))
    conn.execute("INSERT INTO sessions VALUES(?,?,?)",(token_digest(token),user_id,now+86400*AUTH_DAYS))
    return token

def token_digest(token):
    return hashlib.sha256(token.encode()).hexdigest()

def active_user(conn, token):
    return conn.execute("""SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE s.token=? AND expires>?""",(token_digest(token),int(time.time()))).fetchone()

def record(conn,kind,sku=None,size=None,code=None):
    conn.execute("INSERT INTO events(created,kind,sku,size,code) VALUES(?,?,?,?,?)",
                 (int(time.time()),kind,sku,size,code))

def analytics(conn,days,include_looks=False,request_code=""):
    since=int(time.time())-days*86400
    totals={row["kind"]:row["count"] for row in conn.execute(
        "SELECT kind,count(*) AS count FROM events WHERE created>=? GROUP BY kind",(since,))}
    products_by_sku={p["sku"]:p for p in products(conn)}
    best={}
    rows=list(conn.execute("""SELECT sku,kind,size,count(*) AS n FROM events
        WHERE created>=? AND sku IS NOT NULL AND kind!='whatsapp' GROUP BY sku,kind,size""",(since,)))
    if include_looks:
        rows.extend(conn.execute("""SELECT i.sku,e.kind,i.size,count(*) AS n
            FROM events e JOIN look_items i ON i.code=e.code
            WHERE e.created>=? AND (e.kind='request' OR (e.kind='purchase' AND i.purchased=1))
            GROUP BY i.sku,e.kind,i.size""",(since,)))
    for row in rows:
        item=best.setdefault(row["sku"],{"sku":row["sku"],"views":0,"requests":0,"sales":0,"sizes":{}})
        if row["kind"] == "view":
            item["views"]+=row["n"]
        if row["kind"] == "request":
            item["requests"]+=row["n"]
            if row["size"]:
                item["sizes"][row["size"]]=item["sizes"].get(row["size"],0)+row["n"]
        if row["kind"] == "purchase":
            item["sales"]+=row["n"]
    if not best:
        best={sku:{"sku":sku,"views":0,"requests":0,"sales":0,"sizes":{}} for sku in products_by_sku}
    ranked=sorted(best.values(),key=lambda p:(p["requests"],p["views"],p["sales"]),reverse=True)
    for item in ranked:
        product=products_by_sku[item["sku"]]
        item["name"]=product["name"]
        size=max(item["sizes"],key=item["sizes"].get,default=None)
        item["size"]=size
        item["stock"]=next((v["stock"] for v in product["variants"] if v["size"]==size),None)
    recent=[dict(row) for row in conn.execute("""SELECT e.id,e.kind,e.created,e.size,e.code,e.sku,
        EXISTS(SELECT 1 FROM events p WHERE p.kind='purchase' AND p.code=e.code) AS purchased
        FROM events e WHERE (?='' AND (?=0 OR e.created>=?)) OR (?!='' AND e.code=?)
        ORDER BY e.id DESC LIMIT 14""",(request_code,int(include_looks),since,request_code,request_code))]
    for event in recent:
        event["name"]=products_by_sku.get(event["sku"],{}).get("name")
        if include_looks and event["code"]:
            event["items"]=[dict(row)|{"name":products_by_sku[row["sku"]]["name"]} for row in conn.execute(
                "SELECT sku,size,purchased FROM look_items WHERE code=? ORDER BY rowid",(event["code"],))]
    return {"totals":totals,"products":ranked[:10],"recent":recent}

def initialize(demo=False, staff_email=None, staff_password=None):
    DB.parent.mkdir(exist_ok=True)
    with database() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS one_purchase_per_request ON events(code) WHERE kind='purchase'")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS one_whatsapp_per_request ON events(code) WHERE kind='whatsapp'")
        if not conn.execute("SELECT 1 FROM products").fetchone() and demo:
            for product in json.loads((ROOT/"data/catalog.json").read_text()):
                put_product(conn,product)
        if demo:
            for email,name,role in [("demo-buyer@kip.invalid","Покупатель KiP","buyer"),("demo-team@kip.invalid","Команда KiP","staff")]:
                if not conn.execute("SELECT 1 FROM users WHERE email=?",(email,)).fetchone():
                    account(conn,email,secrets.token_urlsafe(36),name,role)
        if staff_email and staff_password:
            previous=conn.execute("SELECT role FROM users WHERE email=?",(staff_email,)).fetchone()
            if previous and previous["role"]!="staff":
                raise RuntimeError("Эта почта уже используется покупателем.")
            if not previous:
                account(conn,staff_email,staff_password,"Команда KiP","staff")

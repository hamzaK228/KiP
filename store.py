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
REQUEST_STATUSES = ("prepared", "working", "ready", "closed", "cancelled")
REQUEST_PAGE_SIZE = 20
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
CREATE TABLE IF NOT EXISTS hidden_products (sku TEXT PRIMARY KEY REFERENCES products(sku) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS media (name TEXT PRIMARY KEY, body BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS favorites (
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    sku TEXT REFERENCES products(sku) ON DELETE CASCADE, PRIMARY KEY(user_id,sku)
);
CREATE TABLE IF NOT EXISTS saved_outfits (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    signature TEXT NOT NULL, preferences TEXT NOT NULL,
    PRIMARY KEY(user_id,signature)
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, created INTEGER NOT NULL, kind TEXT NOT NULL,
    sku TEXT REFERENCES products(sku), size TEXT, code TEXT
);
CREATE INDEX IF NOT EXISTS event_period ON events(created,kind);
CREATE INDEX IF NOT EXISTS request_code ON events(code) WHERE kind='request';
CREATE TABLE IF NOT EXISTS tryon_usage (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL,
    period TEXT NOT NULL, cost_milliusd INTEGER NOT NULL CHECK(cost_milliusd > 0)
);
CREATE INDEX IF NOT EXISTS tryon_period ON tryon_usage(period);
CREATE INDEX IF NOT EXISTS tryon_account ON tryon_usage(user_id,created);
CREATE TABLE IF NOT EXISTS look_requests (
    code TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, text TEXT NOT NULL,
    buyer_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE TABLE IF NOT EXISTS request_status (
    code TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('prepared','working','ready','closed','cancelled')),
    updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS look_items (
    code TEXT NOT NULL REFERENCES look_requests(code), sku TEXT NOT NULL REFERENCES products(sku),
    size TEXT NOT NULL, purchased INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(code,sku)
);
CREATE TABLE IF NOT EXISTS imports (
    id TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id), created INTEGER NOT NULL,
    rows TEXT NOT NULL, files TEXT NOT NULL, applied INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS import_mappings (
    signature TEXT PRIMARY KEY, mapping TEXT NOT NULL, updated INTEGER NOT NULL
);
-- What 1C sent, see exchange.py. Products are linked by the 1C identifier, not by name.
CREATE TABLE IF NOT EXISTS exchange_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT UNIQUE, started INTEGER NOT NULL, updated INTEGER NOT NULL,
    files TEXT NOT NULL DEFAULT '{}', full INTEGER NOT NULL DEFAULT 0, stepwise INTEGER NOT NULL DEFAULT 0, error TEXT
);
CREATE TABLE IF NOT EXISTS exchange_names (kind TEXT NOT NULL, ref TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(kind,ref));
CREATE TABLE IF NOT EXISTS exchange_items (
    ref TEXT PRIMARY KEY, sku TEXT, name TEXT NOT NULL, size TEXT, color TEXT, category TEXT NOT NULL,
    removed INTEGER NOT NULL, problem TEXT, created INTEGER, changed INTEGER
);
CREATE INDEX IF NOT EXISTS exchange_items_sku ON exchange_items(sku);
CREATE TABLE IF NOT EXISTS exchange_offers (
    ref TEXT PRIMARY KEY, item TEXT NOT NULL, size TEXT, color TEXT, price INTEGER, stock INTEGER,
    removed INTEGER NOT NULL, problem TEXT, run INTEGER
);
CREATE INDEX IF NOT EXISTS exchange_offers_item ON exchange_offers(item);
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

# Unknown emails are checked against this hash, so response time does not reveal who has an account.
UNKNOWN_ACCOUNT = hash_password(secrets.token_urlsafe(24))

def set_password(conn, user_id, password, expected=None):
    """Save a new password and end every session. With expected, only if the stored hash is still that one."""
    changed = conn.execute("UPDATE users SET password=? WHERE id=? AND (? IS NULL OR password=?)",
                           (hash_password(password),user_id,expected,expected)).rowcount
    if changed:
        conn.execute("DELETE FROM sessions WHERE user_id=?",(user_id,))
    return bool(changed)

def account(conn, email, password, name, role="buyer"):
    cursor = conn.execute("INSERT INTO users(email,name,role,password) VALUES(?,?,?,?)",
                          (email,name,role,hash_password(password)))
    return conn.execute("SELECT id,email,name,role FROM users WHERE id=?",(cursor.lastrowid,)).fetchone()

def delete_buyer(conn, user_id):
    # Spending records stay for the monthly budget but no longer point to a person.
    conn.execute("UPDATE tryon_usage SET user_id=0 WHERE user_id=?",(user_id,))
    # The message can hold a name or phone typed into the visit time field.
    conn.execute("UPDATE look_requests SET text='' WHERE buyer_id=?",(user_id,))
    conn.execute("DELETE FROM users WHERE id=? AND role='buyer'",(user_id,))

def image_upload(conn, name):
    row = conn.execute("SELECT body FROM media WHERE name=?",(name,)).fetchone()
    return row["body"] if row else None

def put_product(conn, product):
    payload = {key: value for key,value in product.items() if key not in ("sku","variants","hidden")}
    conn.execute("INSERT INTO products VALUES(?,?) ON CONFLICT(sku) DO UPDATE SET info=excluded.info",
                 (product["sku"],json.dumps(payload,ensure_ascii=False)))
    conn.executemany("""INSERT INTO variants VALUES(?,?,?,?,?) ON CONFLICT(sku,size)
        DO UPDATE SET stock=excluded.stock,chest=excluded.chest,waist=excluded.waist""",
        [(product["sku"],v["size"],v["stock"],v.get("chest"),v.get("waist")) for v in product["variants"]])

def products(conn, include_hidden=False):
    results=[]
    hidden={row["sku"] for row in conn.execute("SELECT sku FROM hidden_products")}
    variants={}
    for row in conn.execute("SELECT * FROM variants ORDER BY rowid"):
        variants.setdefault(row["sku"],[]).append({key:row[key] for key in ("size","stock","chest","waist")})
    for row in conn.execute("SELECT * FROM products ORDER BY rowid"):
        if row["sku"] in hidden and not include_hidden:
            continue
        results.append(dict(json.loads(row["info"]),sku=row["sku"],variants=variants.get(row["sku"],[]),
                            hidden=row["sku"] in hidden))
    return results

def find_product(conn, sku, include_hidden=False):
    return next((product for product in products(conn,include_hidden) if product["sku"]==sku),None)

def set_hidden(conn, sku, hidden):
    if hidden:
        conn.execute("INSERT OR IGNORE INTO hidden_products(sku) VALUES(?)",(sku,))
    else:
        conn.execute("DELETE FROM hidden_products WHERE sku=?",(sku,))

def saved_outfits(conn, user_id):
    rows=conn.execute("SELECT signature,preferences FROM saved_outfits WHERE user_id=? ORDER BY rowid DESC",(user_id,))
    return [dict(json.loads(row["preferences"]),id=row["signature"]) for row in rows]

def save_outfit(conn,user_id,signature,preferences):
    conn.execute("INSERT OR REPLACE INTO saved_outfits(user_id,signature,preferences) VALUES(?,?,?)",
                 (user_id,signature,json.dumps(preferences)))
    conn.executemany("INSERT OR IGNORE INTO favorites(user_id,sku) VALUES(?,?)",
                     [(user_id,sku) for sku in signature.split(",")])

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
    products_by_sku={p["sku"]:p for p in products(conn,include_hidden=True)}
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

def team_requests(conn, code, state, before):
    rows = conn.execute("""
        WITH requests AS (
            SELECT e.id,e.code,e.created,e.sku,e.size,
                COALESCE(s.status,'prepared') AS status,
                COALESCE(s.updated,e.created) AS status_updated,
                EXISTS(SELECT 1 FROM events p WHERE p.kind='purchase' AND p.code=e.code) AS purchased,
                EXISTS(SELECT 1 FROM events w WHERE w.kind='whatsapp' AND w.code=e.code) AS whatsapp
            FROM events e LEFT JOIN request_status s ON s.code=e.code
            WHERE e.kind='request' AND e.code IS NOT NULL AND (:code='' OR e.code=:code) AND (:before=0 OR e.id<:before)
        )
        SELECT * FROM requests
        WHERE :state='all' OR status=:state OR (:state='purchased' AND purchased=1) OR (:state='open' AND purchased=0)
        ORDER BY id DESC LIMIT :limit
    """,
        {"code":code,"before":before,"state":state,"limit":REQUEST_PAGE_SIZE+1})
    return request_page(conn,rows)


def buyer_requests(conn, buyer_id, before):
    rows = conn.execute("""
        SELECT e.id,e.code,e.created,e.sku,e.size,r.text,
            COALESCE(s.status,'prepared') AS status, COALESCE(s.updated,e.created) AS status_updated
        FROM look_requests r JOIN events e ON e.code=r.code AND e.kind='request'
        LEFT JOIN request_status s ON s.code=r.code
        WHERE r.buyer_id=? AND (?=0 OR e.id<?) ORDER BY e.id DESC LIMIT ?
    """,(buyer_id,before,before,REQUEST_PAGE_SIZE+1))
    return request_page(conn,rows)


def request_page(conn, rows):
    rows = [dict(row) for row in rows]
    page = rows[:REQUEST_PAGE_SIZE]
    next_before = page[-1]["id"] if len(rows)>REQUEST_PAGE_SIZE else None
    if not page:
        return {"requests":[],"next":None}

    by_code = {row["code"]:[] for row in page}
    placeholders = ",".join("?" for _ in by_code)
    for item in conn.execute(f"""SELECT i.code,i.sku,i.size,i.purchased,p.info
        FROM look_items i JOIN products p ON p.sku=i.sku WHERE i.code IN ({placeholders}) ORDER BY i.rowid""",
        tuple(by_code)):
        by_code[item["code"]].append({"sku":item["sku"],"size":item["size"],"purchased":item["purchased"],
                                      "name":json.loads(item["info"])["name"]})
    for request in page:
        items = by_code[request["code"]]
        sku = request.pop("sku")
        requested_size = request.pop("size")
        if not items and sku:
            item = conn.execute("SELECT info FROM products WHERE sku=?",(sku,)).fetchone()
            items.append({"sku":sku,"size":requested_size,"purchased":request.get("purchased",0),
                          "name":json.loads(item["info"])["name"] if item else sku})
        request["items"] = items
    return {"requests":page,"next":next_before}


def initialize(demo=False, staff_email=None, staff_password=None):
    DB.parent.mkdir(parents=True,exist_ok=True)
    with database() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(SCHEMA)
        conn.execute("BEGIN IMMEDIATE")
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(look_requests)")}
        if "buyer_id" not in columns:
            conn.execute("ALTER TABLE look_requests ADD COLUMN buyer_id INTEGER REFERENCES users(id) ON DELETE SET NULL")
        conn.execute("CREATE INDEX IF NOT EXISTS look_requests_buyer ON look_requests(buyer_id)")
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

import base64
import binascii
import csv
import hashlib
import io
import json
import math
import re
import time
import secrets
import unicodedata
import zipfile
from pathlib import PurePosixPath
from openpyxl import load_workbook, Workbook
from PIL import Image, ImageOps, UnidentifiedImageError
from store import CATEGORIES, put_product, find_product

HEADERS=("sku","name","category","color","price","size","stock","chest_cm","waist_cm","image","description")
REQUIRED=set(HEADERS[:7])
COLUMN_LABELS={
    "sku":"Артикул","name":"Название","category":"Категория","color":"Цвет",
    "price":"Цена, сом","size":"Размер","stock":"Остаток","chest_cm":"Обхват груди, см",
    "waist_cm":"Обхват талии, см","image":"Имя фото в ZIP","description":"Описание",
}
# Letters of any alphabet, because article codes in 1C are often Russian. A comma separates codes in saved outfits.
# "12345.0" is a number spoiled by a spreadsheet, not a code.
SKU=re.compile(r"(?=.{2,40}$)(?!\d+\.0$)[\w./-]+(?: [\w./-]+)*")
LOOKALIKES=str.maketrans("АВЕКМНОРСТУХ","ABEKMHOPCTYX")
SIZE=re.compile(r"^[A-Z0-9./-]{1,12}$")
MAX_ROWS=300
MAX_IMAGE=5*1024*1024
ALIASES={
    "артикул":"sku","название":"name","категория":"category","цвет":"color",
    "цена":"price","размер":"size","остаток":"stock","обхват груди":"chest_cm","обхват талии":"waist_cm",
    "фото":"image","описание":"description"
}

class InputError(ValueError):
    pass

def decode(value, size=20*1024*1024):
    if not isinstance(value,str) or len(value)>math.ceil(size/3)*4+4:
        raise InputError("Файл превышает допустимый размер.")
    try:
        raw=base64.b64decode(value,validate=True)
    except (ValueError,binascii.Error) as exc:
        raise InputError("Не удалось прочитать файл.") from exc
    if len(raw)>size:
        raise InputError("Файл превышает допустимый размер.")
    return raw

def safe_image(raw,limit=MAX_IMAGE,max_dimension=1500):
    if len(raw)>limit:
        raise InputError("Фото превышает допустимый размер 5 МБ.")
    try:
        with Image.open(io.BytesIO(raw)) as original:
            if original.format not in {"JPEG","PNG","WEBP"} or original.width*original.height>16_000_000:
                raise InputError("Загрузите JPG, PNG или WebP с разрешением до 16 Мп.")
            picture=ImageOps.exif_transpose(original).convert("RGB")
            picture.thumbnail((max_dimension,max_dimension))
            target=io.BytesIO()
            picture.save(target,"JPEG",quality=89,optimize=True)
            return target.getvalue()
    except (UnidentifiedImageError,OSError,Image.DecompressionBombError) as exc:
        raise InputError("Не удалось открыть изображение.") from exc

def zip_photos(raw):
    images={}
    if not raw:
        return images
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            entries=[entry for entry in archive.infolist() if not entry.is_dir()]
            if len(entries)>150 or sum(entry.file_size for entry in entries)>60*1024*1024:
                raise InputError("Разбейте архив фотографий на несколько поставок.")
            for entry in entries:
                path=PurePosixPath(entry.filename.replace("\\","/"))
                if path.is_absolute() or ".." in path.parts:
                    raise InputError("В архиве есть некорректные пути.")
                if not path.name or path.name.startswith(".") or path.suffix.lower() not in {".jpg",".jpeg",".png",".webp"}:
                    continue
                # macOS stores й and ё in file names as two characters.
                filename=unicodedata.normalize("NFC",path.name).casefold()
                if filename in images:
                    raise InputError("В архиве повторяется имя фото: "+path.name)
                if entry.file_size>MAX_IMAGE:
                    raise InputError("Фото "+path.name+" больше 5 МБ.")
                images[filename]=safe_image(archive.read(entry))
    except (zipfile.BadZipFile,RuntimeError) as exc:
        raise InputError("Не удалось открыть ZIP с фотографиями.") from exc
    return images

def records(raw,name):
    if name.lower().endswith(".csv"):
        try:
            text=raw.decode("utf-8-sig")
        except UnicodeError as exc:
            raise InputError("Сохраните CSV в формате UTF-8.") from exc
        separator=";" if text.splitlines() and text.splitlines()[0].count(";")>text.splitlines()[0].count(",") else ","
        try:
            yield from csv.reader(io.StringIO(text),delimiter=separator)
        except csv.Error as exc:
            raise InputError("Проверьте, что CSV корректно экспортирован из таблицы.") from exc
    elif name.lower().endswith(".xlsx"):
        try:
            with zipfile.ZipFile(io.BytesIO(raw)) as packed:
                if len(packed.infolist())>200 or sum(entry.file_size for entry in packed.infolist())>30*1024*1024:
                    raise InputError("Уменьшите размер таблицы.")
            document=load_workbook(io.BytesIO(raw),read_only=True,data_only=True,keep_links=False)
            try:
                yield from document.active.iter_rows(max_col=30,values_only=True)
            finally:
                document.close()
        except InputError:
            raise
        except Exception as exc:
            raise InputError("Не удалось открыть XLSX.") from exc
    else:
        raise InputError("Поддерживаются XLSX и CSV. PDF требует отдельной настройки по образцу поставщика.")

def numeric(value,label,minimum,maximum,required=False):
    if value in (None,"") and not required:
        return None
    try:
        number=float(str(value).strip().replace(" ","").replace(",","."))
    except (ValueError,TypeError) as exc:
        raise InputError(f"В поле «{label}» укажите число от {minimum} до {maximum}.") from exc
    if not minimum<=number<=maximum:
        raise InputError(f"{label}: допустимо от {minimum} до {maximum}.")
    return number

def row_value(value,limit):
    return str(value or "").strip()[:limit]

def clean_sku(value):
    return " ".join(unicodedata.normalize("NFC",str(value or "")).split()).upper()[:80]

def known_codes(conn):
    """Map every article as it looks on screen to the way it is stored."""
    return {row["sku"].translate(LOOKALIKES):row["sku"] for row in conn.execute("SELECT sku FROM products")}

def check_code(codes,sku):
    stored=codes.setdefault(sku.translate(LOOKALIKES),sku)
    if stored!=sku:
        raise InputError(f"Артикул выглядит как {stored}, но набран в другой раскладке. Исправьте русские и латинские буквы.")

def normalize(record):
    sku=clean_sku(record.get("sku"))
    name=row_value(record.get("name"),100)
    category=row_value(record.get("category"),40).lower()
    category=next((key for key,label in CATEGORIES.items() if label.lower()==category),category)
    color=row_value(record.get("color"),50)
    size=row_value(record.get("size"),30).upper()
    if not SKU.fullmatch(sku):
        raise InputError("В артикуле от 2 до 40 знаков: буквы, цифры, пробел, точка, дефис, подчёркивание или косая черта.")
    if not SIZE.fullmatch(size):
        raise InputError("Укажите размер латиницей или цифрами, например M, XL или 48.")
    if not name or not color:
        raise InputError("Заполните название товара." if not name else "Заполните цвет товара.")
    if category not in CATEGORIES:
        raise InputError("Укажите одну из категорий — "+", ".join(CATEGORIES.values())+".")
    price=numeric(record.get("price"),"Цена",1,2_000_000,True)
    stock=numeric(record.get("stock"),"Остаток",0,100_000,True)
    if stock!=int(stock) or price!=int(price):
        raise InputError("Цена в сомах и остаток должны быть целыми.")
    return {"sku":sku,"name":name,"category":category,"color":color,"price":int(price),"size":size,
            "stock":int(stock),"chest":numeric(record.get("chest_cm"),"Обхват груди изделия",45,230),
            "waist":numeric(record.get("waist_cm"),"Обхват талии изделия",45,230),
            "description":row_value(record.get("description"),450),"image":row_value(record.get("image"),130)}

def column_layout(head):
    columns=[]
    occurrences={}
    for index, value in enumerate(head):
        label=" ".join(str(value if value is not None else "").split())
        if not label:
            continue
        key=unicodedata.normalize("NFKC",label).casefold()
        occurrences[key]=occurrences.get(key,0)+1
        columns.append({"key":f"{occurrences[key]}:{key}","label":label[:120],"index":index,
                        "guess":ALIASES.get(key,key)})
    if not columns:
        raise InputError("В первой строке таблицы укажите названия колонок.")
    signature=hashlib.sha256(json.dumps(sorted(column["key"] for column in columns),ensure_ascii=False).encode()).hexdigest()
    return columns,signature,all(count==1 for count in occurrences.values())


def inspect_columns(conn,raw,name):
    incoming=records(raw,name)
    try:
        columns,signature,unique=column_layout(next(incoming,[]))
        sample=next(incoming,[])
    finally:
        incoming.close()
    guesses={}
    for field in HEADERS:
        matches=[column["key"] for column in columns if column["guess"]==field]
        if len(matches)==1:guesses[field]=matches[0]
    saved=conn.execute("SELECT mapping FROM import_mappings WHERE signature=?",(signature,)).fetchone() if unique else None
    return {"signature":signature,"saved":bool(saved),"can_remember":unique,
            "fields":[{"key":field,"label":COLUMN_LABELS[field],"required":field in REQUIRED} for field in HEADERS],
            "columns":[{"key":column["key"],"label":column["label"],"position":column["index"]+1,
                        "sample":row_value(sample[column["index"]],50) if column["index"]<len(sample) else ""}
                       for column in columns],"mapping":json.loads(saved["mapping"]) if saved else guesses}


def field_indexes(columns, mapping):
    positions={column["key"]:column["index"] for column in columns}
    if not isinstance(mapping,dict) or any(field not in HEADERS or not isinstance(key,str) or key not in positions
                                          for field,key in mapping.items()):
        raise InputError("Колонки изменились. Откройте таблицу заново и проверьте сопоставление.")
    missing=[COLUMN_LABELS[field] for field in HEADERS if field in REQUIRED and field not in mapping]
    if missing:
        raise InputError("Выберите колонки: "+", ".join(missing)+".")
    if len(set(mapping.values()))!=len(mapping):
        raise InputError("Одну колонку можно назначить только одному полю.")
    return {field:positions[key] for field,key in mapping.items()}


def prepare(conn,user_id, raw,name, photo_zip=b"", *, mapping=None, signature=None, remember=False):
    photos=zip_photos(photo_zip)
    incoming=records(raw,name)
    head=next(incoming,[])
    columns,actual_signature,unique=column_layout(head)
    if mapping is None:
        labels=[column["guess"] for column in columns]
        if len(labels)!=len(set(labels)):
            raise InputError("В таблице есть повторяющиеся колонки.")
        mapping={column["guess"]:column["key"] for column in columns if column["guess"] in HEADERS}
    elif signature!=actual_signature:
        raise InputError("Таблица изменилась. Проверьте её колонки заново.")
    indexes=field_indexes(columns,mapping)
    rows=[]
    errors=[]
    codes=known_codes(conn)
    by_sku={}
    sizes=set()
    photo_by_sku={}
    for number, values in enumerate(incoming,2):
        if number>MAX_ROWS+1:
            raise InputError("Не более 300 строк за одну загрузку.")
        if not any(value not in (None,"") for value in values):
            continue
        try:
            item=normalize({field:values[index] if index<len(values) else None for field,index in indexes.items()})
            sku=item["sku"]
            check_code(codes,sku)
            key=(sku,item["size"])
            if key in sizes:
                raise InputError("Этот артикул и размер уже есть в файле.")
            if photos and not item["image"]:
                match=[filename for filename in photos if PurePosixPath(filename).stem==sku.casefold()]
                if len(match)>1:
                    raise InputError("Найдено несколько фото артикула. Укажите нужное имя в колонке image.")
                if match:
                    item["image"]=match[0]
            if item["image"] and item["image"].casefold() not in photos:
                raise InputError("Фото не найдено в ZIP: "+item["image"])
            fingerprint=(item["name"],item["category"],item["color"],item["price"])
            if sku in by_sku and by_sku[sku]!=fingerprint:
                raise InputError("У одного артикула указаны разные название, категория, цвет или цена.")
            if item["image"] and sku in photo_by_sku and photo_by_sku[sku]!=item["image"].casefold():
                raise InputError(f"Для {sku} указаны разные фотографии. Выберите одно фото для всех размеров.")
            by_sku[sku]=fingerprint
            sizes.add(key)
            if item["image"]:
                photo_by_sku[sku]=item["image"].casefold()
            rows.append(dict(item,line=number))
        except InputError as exc:
            errors.append({"line":number,"message":str(exc)})
    if not rows and not errors:
        raise InputError("Таблица пуста.")
    if remember and unique and not errors:
        conn.execute("""INSERT INTO import_mappings(signature,mapping,updated) VALUES(?,?,?)
            ON CONFLICT(signature) DO UPDATE SET mapping=excluded.mapping,updated=excluded.updated""",
            (actual_signature,json.dumps(mapping,ensure_ascii=False),int(time.time())))
    batch=None
    if not errors:
        batch=secrets.token_urlsafe(16)
        conn.execute("DELETE FROM imports WHERE created<?",(int(time.time())-7200,))
        conn.execute("INSERT INTO imports(id,user_id,created,rows,files) VALUES(?,?,?,?,?)",
            (batch,user_id,int(time.time()),json.dumps(rows,ensure_ascii=False),
             json.dumps({key:base64.b64encode(photos[key]).decode() for key in set(photo_by_sku.values())})))
    # Reuse one thumbnail across every size of the same SKU.
    thumbnails={sku:base64.b64encode(safe_image(photos[key],limit=len(photos[key]),max_dimension=144)).decode()
                for sku,key in photo_by_sku.items()}
    return {"batch":batch,"rows":rows,"thumbnails":thumbnails,"errors":errors,"products":len(by_sku),"mapping_saved":remember and unique and not errors}

def publish(conn,user_id,batch):
    conn.execute("BEGIN IMMEDIATE")
    saved=conn.execute("SELECT * FROM imports WHERE id=? AND user_id=? AND created>=?",
                        (batch,user_id,int(time.time())-7200)).fetchone()
    if not saved:
        raise InputError("Черновик не найден. Загрузите таблицу заново.")
    rows=json.loads(saved["rows"])
    skus={row["sku"] for row in rows}
    hidden=sum(row["sku"] in skus for row in conn.execute("SELECT sku FROM hidden_products"))
    if saved["applied"]:
        return {"published":len(skus),"hidden":hidden,"already":True}
    photos=json.loads(saved["files"])
    blocks={}
    for row in rows:
        sku=row["sku"]
        if sku not in blocks:
            before=find_product(conn,sku,include_hidden=True) or {}
            blocks[sku]={"sku":sku,"name":row["name"],"category":row["category"],"category_label":CATEGORIES[row["category"]],
                         "color":row["color"],"price":row["price"],"detail":row["description"] or before.get("detail",""),
                         "source":before.get("source",""),"photo":before.get("photo"),"preview":before.get("preview",False),
                         "featured":before.get("featured",False),"demo":before.get("demo",False),"variants":[]}
        item=blocks[sku]
        if row["image"]:
            raw=base64.b64decode(photos[row["image"].casefold()])
            name=hashlib.sha256(raw).hexdigest()+".jpg"
            conn.execute("INSERT OR IGNORE INTO media VALUES(?,?)",(name,raw))
            item["photo"]="/uploads/"+name
        item["variants"].append({k:row[k] for k in ("size","stock","chest","waist")})
    for item in blocks.values():
        put_product(conn,item)
    conn.execute("UPDATE imports SET applied=1,files='{}' WHERE id=?",(batch,))
    return {"published":len(blocks),"hidden":hidden,"already":False}

def workbook_bytes(title,headers,rows):
    document=Workbook()
    sheet=document.active
    sheet.title=title
    sheet.append(headers)
    for row in rows:sheet.append(row)
    sheet.freeze_panes="A2"
    sheet.auto_filter.ref=sheet.dimensions
    for column in sheet.columns:
        sheet.column_dimensions[column[0].column_letter].width=22
    output=io.BytesIO()
    document.save(output)
    return output.getvalue()


def template_bytes():
    return workbook_bytes("Поставка KiP",HEADERS,[
        ["KIP-SAMPLE","Куртка Field","outer","Тёмно-синий",12500,"M",4,110,102,"","Пример загрузки"],
        ["KIP-SAMPLE","Куртка Field","outer","Тёмно-синий",12500,"L",3,116,108,"","Пример загрузки"],
    ])


def example_table_bytes():
    return workbook_bytes("Тестовая поставка",["Код модели","Товар поставщика","Группа","Оттенок","Цена",
                                               "Размер","Свободно на складе","Обхват груди","Описание"],[
        ["KIP-DEMO-JACKET","Тестовая куртка","Куртки","Графитовый",12900,"M",4,109,"Пробная поставка"],
        ["KIP-DEMO-JACKET","Тестовая куртка","Куртки","Графитовый",12900,"L",2,115,"Пробная поставка"],
        ["KIP-DEMO-SHIRT","Тестовая рубашка","Рубашки","Песочный",4900,"S",6,102,"Пробная поставка"],
        ["KIP-DEMO-SHIRT","Тестовая рубашка","Рубашки","Песочный",4900,"M",3,108,"Пробная поставка"],
    ])


def example_photo_bytes(jacket,shirt):
    output=io.BytesIO()
    with zipfile.ZipFile(output,"w",compression=zipfile.ZIP_DEFLATED) as photos:
        photos.writestr("KIP-DEMO-JACKET.webp",jacket)
        photos.writestr("KIP-DEMO-SHIRT.webp",shirt)
    return output.getvalue()

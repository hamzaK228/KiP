"""Build a static presentation of KiP Plus for GitHub Pages."""
import argparse
import json
from pathlib import Path
import re
import shutil
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
ROUTES = ("catalog", "product", "fitting", "stylist", "login", "account", "team", "privacy")
MEDIA = (
    "bordeaux.webp", "cocoa.webp", "graphite.webp", "heritage.webp",
    "kip-logo-light.png", "kip-logo.png", "mist.webp", "pastels.webp",
    "stone.webp", "tobacco.webp", "try-before.webp", "try-graphite.webp",
    "try-stone.webp", "try-tobacco.webp",
)
LIMIT = 5 * 1024 * 1024


def media_bytes(source, name):
    if source.startswith("https://"):
        with urlopen(f"{source}/media/{name}", timeout=30) as response:
            if response.geturl() != f"{source}/media/{name}":
                raise ValueError(f"Unexpected redirect for {name}")
            data = response.read(LIMIT + 1)
    else:
        data = (Path(source) / name).read_bytes()

    is_png = data.startswith(b"\x89PNG\r\n\x1a\n")
    is_webp = data.startswith(b"RIFF") and data[8:12] == b"WEBP"
    if len(data) > LIMIT or not (is_png if name.endswith(".png") else is_webp):
        raise ValueError(f"Invalid image for {name}")
    return data


def build(output, base, media_source):
    if not re.fullmatch(r"/[A-Za-z0-9_-]+", base):
        raise ValueError("Expected the GitHub Pages project path without trailing slash")
    if "://" in media_source and not re.fullmatch(
        r"https://[a-z0-9-]+\.trycloudflare\.com", media_source
    ):
        raise ValueError("Expected a KiP preview URL or a local media folder")

    source = ROOT / "public"
    output.mkdir(parents=True, exist_ok=False)
    shutil.copytree(source / "media", output / "media")
    for name in MEDIA:
        (output / "media" / name).write_bytes(media_bytes(media_source, name))

    route = re.compile(r'(["\x27])/(media/|(?:' + "|".join(ROUTES) + r')(?=[?#"\x27]))')

    def paths(content):
        content = route.sub(
            lambda match: f"{match[1]}{base}/{match[2]}"
            + ("" if match[2] == "media/" else "/"),
            content,
        )
        content = content.replace('href="/"', f'href="{base}/"')
        for name in ("style.css", "plus.css", "app.js", "plus-motion.js"):
            content = content.replace(f'"/{name}"', f'"{base}/{name}"')
            content = content.replace(f"'/{name}'", f"'{base}/{name}'")
        return content

    html = paths((source / "index.html").read_text(encoding="utf-8"))
    html = html.replace(
        '<div><img src=',
        '<div><p>Демонстрация дизайна · цены и остатки примерные</p><img src=',
        1,
    )
    for page in ("", *ROUTES):
        directory = output / page
        directory.mkdir(exist_ok=True)
        (directory / "index.html").write_text(html, encoding="utf-8")

    for name in ("style.css", "plus.css", "plus-motion.js", "stylist.css", "stylist.js", "outfits.js", "fitting.js", "fitting.css", "sizing.js"):
        content = (source / name).read_text(encoding="utf-8")
        (output / name).write_text(paths(content), encoding="utf-8")

    catalog = json.loads((ROOT / "data/catalog.json").read_text(encoding="utf-8"))
    for item in catalog:
        item["photo"] = base + item["photo"] if item["photo"] else ""
        item["demo"] = True
        for variant in item["variants"]:
            variant["stock"] = int(variant["stock"] > 0)

    app = (source / "app.js").read_text(encoding="utf-8")
    start = app.index("async function api(")
    end = app.index("\nfunction status(", start)
    demo = f"""
const showcaseCatalog = {json.dumps(catalog, ensure_ascii=False)};
async function api(endpoint) {{
  if(endpoint==='/session') return {{user:null, demo:true, plan:'plus', features:{{stylist:false,try_on:false}}}};
  if(endpoint==='/catalog') return {{products:showcaseCatalog}};
  if(endpoint==='/event') return {{}};
  throw new Error('Эта функция доступна в серверной версии KiP.');
}}
function showcaseAccess() {{
  layout(`<section class="shell section">
    ${{headline('Демонстрация KiP','Личные кабинеты и отправка заявок доступны в серверной версии магазина.')}}
    <a class="button solid" href="/catalog">Смотреть коллекцию <span aria-hidden="true">↗</span></a>
  </section>`,'Демонстрация');
}}
"""
    # Rewrite rendered URLs while leaving the route keys used by boot() intact.
    app = paths(app[:start] + demo + app[end:])
    for page in ROUTES:
        app = app.replace(f"'{base}/{page}/':", f"'/{page}':")
    app = app.replace(
        "const path = location.pathname;",
        f'const path = location.pathname.slice({len(base)}).replace(/\\/$/, \'\') || \'/\';',
    ).replace(
        "link.pathname===path",
        f"link.pathname.slice({len(base)}).replace(/\\/$/, '')===path",
    )
    app = app.replace(
        "'/login':loginPage,'/account':accountPage,'/team':teamPage",
        "'/login':showcaseAccess,'/account':showcaseAccess,'/team':showcaseAccess",
    )
    app = app.replace(
        'href="https://wa.me/996705020099" target="_blank" rel="noopener"',
        f'href="{base}/login/"',
    )
    app = app.replace(
        "const whatsappUrl=text=>'https://wa.me/996705020099?text='+param(text);",
        f"const whatsappUrl=()=>'{base}/login/';",
    )
    (output / "app.js").write_text(app, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--base", required=True)
    parser.add_argument("--media-source", required=True)
    args = parser.parse_args()
    build(args.output, args.base, args.media_source)

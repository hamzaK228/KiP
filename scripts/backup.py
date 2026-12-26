"""Copy the shop database while the site is running, check the copy and keep the latest ones.

    python scripts/backup.py --db /srv/kip/data/kip.sqlite --output /srv/kip/backups --keep 14
"""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import os
from pathlib import Path
import re
import sqlite3

NAME = re.compile(r"kip-\d{8}-\d{6}\.sqlite")


def backup(database, output, keep=14, now=None):
    if not Path(database).is_file():
        raise SystemExit(f"База {database} не найдена.")
    if keep < 1:
        raise SystemExit("Оставьте хотя бы одну копию.")
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%d-%H%M%S")
    target = output / f"kip-{stamp}.sqlite"
    partial = output / "kip.partial"
    try:
        partial.unlink(missing_ok=True)
        # Copies hold customer emails, so only the owner may read them.
        partial.touch(mode=0o600)
        with closing(sqlite3.connect(f"{Path(database).resolve().as_uri()}?mode=ro", uri=True, timeout=30)) as source:
            with closing(sqlite3.connect(partial)) as copy:
                source.backup(copy)
                copy.execute("PRAGMA journal_mode=DELETE")
                result = copy.execute("PRAGMA integrity_check").fetchone()[0]
        if result != "ok":
            raise SystemExit(f"Копия не прошла проверку: {result}")
        partial.replace(target)
    finally:
        # A failed attempt must not leave files that rotation never removes.
        partial.unlink(missing_ok=True)
    copies = sorted(path for path in output.iterdir() if NAME.fullmatch(path.name))
    for old in copies[:-keep]:
        old.unlink()
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--db", default=os.getenv("KIP_DB_PATH"), required=not os.getenv("KIP_DB_PATH"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--keep", type=int, default=14)
    args = parser.parse_args()
    print(backup(args.db, args.output, args.keep))

"""Reset a password or delete a buyer account from the server console.

    python scripts/accounts.py password buyer@example.com
    python scripts/accounts.py delete buyer@example.com

The database path comes from --db or KIP_DB_PATH.
"""
import argparse
import getpass
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import store


def find(conn, email):
    user = conn.execute("SELECT id,email,name,role FROM users WHERE email=?", (email.strip().lower(),)).fetchone()
    if not user:
        raise SystemExit(f"Аккаунт {email} не найден.")
    return user


def reset_password(email, password):
    if not 10 <= len(password) <= 128:
        raise SystemExit("Пароль должен содержать от 10 до 128 символов.")
    with store.database() as conn:
        store.set_password(conn, find(conn, email)["id"], password)


def delete(email):
    with store.database() as conn:
        user = find(conn, email)
        if user["role"] != "buyer":
            raise SystemExit("Удалить можно только аккаунт покупателя.")
        store.delete_buyer(conn, user["id"])


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("password", "delete"))
    parser.add_argument("email")
    parser.add_argument("--db", default=os.getenv("KIP_DB_PATH"))
    args = parser.parse_args()
    if not args.db or not Path(args.db).is_file():
        parser.error("укажите существующую базу в --db или KIP_DB_PATH")
    store.DB = Path(args.db)
    # Applies the current schema, so the tool also works on a database from an older release.
    store.initialize()
    if args.action == "password":
        with store.database() as conn:
            find(conn, args.email)
        password = getpass.getpass("Новый пароль: ")
        if password != getpass.getpass("Повторите пароль: "):
            raise SystemExit("Пароли не совпали.")
        reset_password(args.email, password)
        print("Пароль изменён. Все прежние входы завершены.")
    else:
        if input(f"Удалить аккаунт {args.email} без возможности восстановления? Введите email ещё раз: ") != args.email:
            raise SystemExit("Удаление отменено.")
        delete(args.email)
        print("Аккаунт и гардероб удалены.")


if __name__ == "__main__":
    main()

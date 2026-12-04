"""Reserve an attempt before any request that could incur a generation charge."""

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

BISHKEK = ZoneInfo("Asia/Bishkek")
WEEK = 7 * 24 * 60 * 60
DEFAULT_BUDGET = 10_000


class QuotaReached(ValueError):
    pass


def reserve(conn, user_id, cost_milliusd, monthly_limit, *, now=None):
    local = (now or datetime.now(timezone.utc)).astimezone(BISHKEK)
    timestamp = int(local.timestamp())
    period = local.strftime("%Y-%m")
    conn.execute("BEGIN IMMEDIATE")
    used = conn.execute(
        "SELECT COALESCE(SUM(cost_milliusd),0) FROM tryon_usage WHERE period=?", (period,)
    ).fetchone()[0]
    if used + cost_milliusd > monthly_limit:
        raise QuotaReached("Лимит онлайн-примерок на этот месяц исчерпан.")
    if conn.execute(
        "SELECT 1 FROM tryon_usage WHERE user_id=? AND created>? LIMIT 1", (user_id, timestamp - WEEK)
    ).fetchone():
        raise QuotaReached("Одно превью на аккаунт каждые 7 дней.")
    conn.execute(
        "INSERT INTO tryon_usage(user_id,created,period,cost_milliusd) VALUES(?,?,?,?)",
        (user_id, timestamp, period, cost_milliusd),
    )

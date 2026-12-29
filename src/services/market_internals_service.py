# -*- coding: utf-8 -*-
"""市场内部结构采集与查询服务。

职责：
1. 复用 MarketAnalyzer 的全市场涨跌统计能力，周期性采集宽广度/TRIN/量价拆分时序；
2. 写入 SQLite（分钟级快照 + 日级记录），保证切换页面/重启后数据不丢；
3. 依据 SKILL 大资金追踪口径生成拐点/异动信号标签，并维护 MCL 麦克联摆。
"""

from __future__ import annotations

import json
import logging
from datetime import datetime
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from sqlalchemy import asc, desc, select

from src.storage import (
    DatabaseManager,
    MarketInternalsDaily,
    MarketInternalsSnapshot,
)

logger = logging.getLogger(__name__)

_SHANGHAI_TZ = ZoneInfo("Asia/Shanghai")
MCL_SHORT_SPAN = 19
MCL_LONG_SPAN = 39


def _shanghai_now() -> datetime:
    """Return current Asia/Shanghai wall-clock time as a naive datetime."""
    return datetime.now(_SHANGHAI_TZ).replace(tzinfo=None)


def compute_mcl_series(diffs: List[int]) -> List[Optional[float]]:
    """按通达信公式计算 MCL：DIF=ADVANCE-DECLINE; MCL=EMA(DIF,19)-EMA(DIF,39)。"""
    if not diffs:
        return []
    alpha_short = 2.0 / (MCL_SHORT_SPAN + 1)
    alpha_long = 2.0 / (MCL_LONG_SPAN + 1)
    ema_short = float(diffs[0])
    ema_long = float(diffs[0])
    series: List[Optional[float]] = []
    for i, diff in enumerate(diffs):
        if i > 0:
            ema_short = alpha_short * diff + (1 - alpha_short) * ema_short
            ema_long = alpha_long * diff + (1 - alpha_long) * ema_long
        series.append(round(ema_short - ema_long, 2))
    return series


def classify_signals(
    *,
    breadth_ratio: Optional[float],
    trin_amount: Optional[float],
    amount_spread: Optional[float],
    total_amount: Optional[float],
) -> List[str]:
    """按视频大资金追踪口径生成信号标签（仅描述形态，不构成投资建议）。"""
    signals: List[str] = []
    if breadth_ratio is None or trin_amount is None:
        return signals

    breadth_pct = breadth_ratio * 100
    if breadth_pct < 15 and trin_amount < 0.6:
        signals.append("极度冰点·大资金扫货特征")
    elif breadth_pct < 15 and trin_amount < 0.9:
        signals.append("冰点区·资金偏向权重股")
    elif breadth_pct < 30 and trin_amount < 0.8:
        signals.append("低宽广度·大资金护盘特征")

    if breadth_pct > 70 and 0.85 <= trin_amount <= 1.15:
        signals.append("高宽广度·TRIN中性(警惕空头回补式普涨)")

    if amount_spread is not None and breadth_ratio > 0.5 and amount_spread < -0.05:
        signals.append("红盘背离·下跌股成交额占比偏高")

    if breadth_pct > 70 and trin_amount > 1.5:
        signals.append("红盘但下跌股爆量·趋势末端风险")

    return signals


def resolve_trade_date(now: datetime) -> str:
    """归属交易日：周末采集时回退到周五（静态行情实为最近交易日收盘口径）。"""
    day = now.date()
    while day.weekday() >= 5:
        day = day.fromordinal(day.toordinal() - 1)
    return day.isoformat()


class MarketInternalsService:
    """市场内部结构时序数据的采集与查询。"""

    def __init__(self, db_manager: Optional[DatabaseManager] = None) -> None:
        self.db = db_manager or DatabaseManager.get_instance()

    # ---------- 采集 ----------

    def fetch_overview(self):
        """通过 MarketAnalyzer 获取全市场概览（复用现有数据源 fallback）。"""
        from src.market_analyzer import MarketAnalyzer

        analyzer = MarketAnalyzer(review_mode="cn_internals")
        return analyzer.get_market_overview()

    @staticmethod
    def compute_internals(overview) -> Dict[str, Any]:
        from src.market_analyzer import MarketAnalyzer

        return MarketAnalyzer._compute_market_internals(overview)

    def collect_snapshot(self, now: Optional[datetime] = None) -> Optional[Dict[str, Any]]:
        """采集一次快照并写入数据库；无有效数据或与上一快照完全相同时跳过写入。"""
        now = now or _shanghai_now()
        try:
            overview = self.fetch_overview()
        except Exception as exc:  # noqa: BLE001 - 采集失败不应影响主服务
            logger.warning("[market-internals] fetch overview failed: %s", exc)
            return None

        internals = self.compute_internals(overview)
        if not internals.get("valid_count"):
            logger.info("[market-internals] empty overview, skip snapshot")
            return None

        trade_date = resolve_trade_date(now)
        breadth = internals.get("breadth_ratio")
        trin_amount = internals.get("trin_amount")
        amount_spread = internals.get("amount_spread")
        signals = classify_signals(
            breadth_ratio=breadth,
            trin_amount=trin_amount,
            amount_spread=amount_spread,
            total_amount=overview.total_amount,
        )

        values = {
            "ts": now.replace(microsecond=0),
            "trade_date": trade_date,
            "up_count": overview.up_count,
            "down_count": overview.down_count,
            "flat_count": overview.flat_count,
            "limit_up_count": overview.limit_up_count,
            "limit_down_count": overview.limit_down_count,
            "total_amount": round(overview.total_amount or 0.0, 2),
            "up_amount": round(overview.up_amount or 0.0, 2),
            "down_amount": round(overview.down_amount or 0.0, 2),
            "up_volume": float(overview.up_volume or 0.0),
            "down_volume": float(overview.down_volume or 0.0),
            "breadth_ratio": internals.get("breadth_ratio"),
            "up_amount_ratio": internals.get("up_amount_ratio"),
            "up_volume_ratio": internals.get("up_volume_ratio"),
            "amount_spread": amount_spread,
            "volume_spread": internals.get("volume_spread"),
            "trin_amount": trin_amount,
            "trin_volume": internals.get("trin_volume"),
            "signals": json.dumps(signals, ensure_ascii=False),
        }

        with self.db.get_session() as session:
            last = session.execute(
                select(MarketInternalsSnapshot)
                .order_by(desc(MarketInternalsSnapshot.ts))
                .limit(1)
            ).scalar_one_or_none()
            if (
                last is not None
                and last.up_count == values["up_count"]
                and last.down_count == values["down_count"]
                and last.flat_count == values["flat_count"]
                and abs((last.total_amount or 0.0) - values["total_amount"]) < 1e-6
                and abs((last.up_volume or 0.0) - values["up_volume"]) < 1e-6
                and abs((last.down_volume or 0.0) - values["down_volume"]) < 1e-6
            ):
                # 行情无变化（午休/收盘后/非交易日重复行情），避免写入重复行
                return self._snapshot_to_dict_values(values)

            row = MarketInternalsSnapshot(**values)
            session.add(row)
            session.commit()

        self._upsert_daily(values)
        return self._snapshot_to_dict_values(values)

    def _upsert_daily(self, snapshot_values: Dict[str, Any]) -> None:
        """用最新快照刷新当日日级记录，并更新 MCL。"""
        trade_date = snapshot_values["trade_date"]
        diff = int(snapshot_values["up_count"]) - int(snapshot_values["down_count"])

        with self.db.get_session() as session:
            rows = session.execute(
                select(MarketInternalsDaily).order_by(asc(MarketInternalsDaily.trade_date))
            ).scalars().all()
            row_by_date = {r.trade_date: r for r in rows}
            entries = [
                (r.trade_date, r.advance_decline_diff or 0)
                for r in rows
                if r.trade_date != trade_date
            ]
            entries.append((trade_date, diff))
            entries.sort(key=lambda item: item[0])
            mcl_series = compute_mcl_series([item[1] for item in entries])
            mcl_by_date = {
                item[0]: mcl_val
                for item, mcl_val in zip(entries, mcl_series)
            }

            daily = row_by_date.get(trade_date)
            if daily is None:
                daily = MarketInternalsDaily(trade_date=trade_date)
                session.add(daily)
            for key in (
                "up_count", "down_count", "flat_count", "limit_up_count", "limit_down_count",
                "total_amount", "up_amount", "down_amount", "up_volume", "down_volume",
                "breadth_ratio", "up_amount_ratio", "up_volume_ratio", "amount_spread",
                "volume_spread", "trin_amount", "trin_volume", "signals",
            ):
                setattr(daily, key, snapshot_values[key])
            daily.advance_decline_diff = diff
            for row_date, row in row_by_date.items():
                if row_date != trade_date:
                    row.mcl = mcl_by_date.get(row_date)
            daily.mcl = mcl_by_date.get(trade_date)
            session.commit()

    # ---------- 查询 ----------

    @staticmethod
    def _row_to_dict(row: Any) -> Dict[str, Any]:
        data = {
            c.name: getattr(row, c.name) for c in row.__table__.columns
        }
        for key in ("ts", "created_at", "updated_at"):
            if isinstance(data.get(key), datetime):
                data[key] = data[key].isoformat()
        raw_signals = data.get("signals")
        try:
            data["signals"] = json.loads(raw_signals) if raw_signals else []
        except (TypeError, json.JSONDecodeError):
            data["signals"] = []
        return data

    @staticmethod
    def _snapshot_to_dict_values(values: Dict[str, Any]) -> Dict[str, Any]:
        data = dict(values)
        if isinstance(data.get("ts"), datetime):
            data["ts"] = data["ts"].isoformat()
        try:
            data["signals"] = json.loads(data.get("signals") or "[]")
        except json.JSONDecodeError:
            data["signals"] = []
        return data

    def has_snapshot_for_date(self, trade_date: Optional[str] = None) -> bool:
        day = trade_date or _shanghai_now().date().isoformat()
        with self.db.get_session() as session:
            row = session.execute(
                select(MarketInternalsSnapshot.id)
                .where(MarketInternalsSnapshot.trade_date == day)
                .limit(1)
            ).first()
            return row is not None

    def get_latest(self) -> Optional[Dict[str, Any]]:
        with self.db.get_session() as session:
            row = session.execute(
                select(MarketInternalsSnapshot)
                .order_by(desc(MarketInternalsSnapshot.ts))
                .limit(1)
            ).scalar_one_or_none()
            return self._row_to_dict(row) if row else None

    def get_intraday(self, trade_date: Optional[str] = None) -> List[Dict[str, Any]]:
        day = trade_date
        if day is None:
            # 未指定日期时回退到最近有数据的交易日：
            # 盘前/周末/节假日打开页面也能看到上个交易日的数据
            latest = self.get_latest()
            day = (latest or {}).get("trade_date") or _shanghai_now().date().isoformat()
        with self.db.get_session() as session:
            rows = session.execute(
                select(MarketInternalsSnapshot)
                .where(MarketInternalsSnapshot.trade_date == day)
                .order_by(asc(MarketInternalsSnapshot.ts))
            ).scalars().all()
            return [self._row_to_dict(r) for r in rows]

    def get_daily(self, days: int = 120) -> List[Dict[str, Any]]:
        with self.db.get_session() as session:
            rows = session.execute(
                select(MarketInternalsDaily)
                .order_by(desc(MarketInternalsDaily.trade_date))
                .limit(max(1, min(days, 500)))
            ).scalars().all()
            rows = list(reversed(rows))
            return [self._row_to_dict(r) for r in rows]


_service_instance: Optional[MarketInternalsService] = None


def get_market_internals_service() -> MarketInternalsService:
    global _service_instance
    if _service_instance is None:
        _service_instance = MarketInternalsService()
    return _service_instance

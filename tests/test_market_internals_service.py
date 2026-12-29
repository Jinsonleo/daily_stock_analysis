# -*- coding: utf-8 -*-
"""市场内部结构服务（宽广度/TRIN/MCL 持久化）单元测试。"""

import datetime as dt

import pytest

from src.services.market_internals_service import (
    MarketInternalsService,
    classify_signals,
    compute_mcl_series,
)
from src.storage import DatabaseManager


class FakeOverview:
    up_count = 600
    down_count = 4600
    flat_count = 100
    limit_up_count = 10
    limit_down_count = 30
    total_amount = 9000.0
    up_amount = 3600.0
    down_amount = 5400.0
    up_volume = 3e8
    down_volume = 5e8


@pytest.fixture()
def service(tmp_path):
    db = DatabaseManager(db_url=f"sqlite:///{tmp_path}/test_mi.db")
    svc = MarketInternalsService(db_manager=db)
    svc.fetch_overview = lambda: FakeOverview()
    return svc


def test_mcl_formula_tongdaxin():
    # DIF=ADVANCE-DECLINE; MCL=EMA(DIF,19)-EMA(DIF,39)
    series = compute_mcl_series([500, 300, -200])
    assert len(series) == 3
    assert series[0] == 0.0  # 首日两个 EMA 相同
    # 涨家优势突然扩大时，短期 EMA 上升更快，MCL 应变正
    up_series = compute_mcl_series([100] * 5 + [1000] * 35)
    assert up_series[-1] > 0
    down_series = compute_mcl_series([-100] * 5 + [-1000] * 35)
    assert down_series[-1] < 0


def test_classify_signals_video_rules():
    # 低宽广度 + 极低 TRIN → 大资金扫货
    sig = classify_signals(breadth_ratio=0.085, trin_amount=0.51, amount_spread=0.1, total_amount=9000)
    assert any("扫货" in s for s in sig)
    # 高宽广度 + TRIN≈1 → 空头回补式普涨警示
    sig = classify_signals(breadth_ratio=0.80, trin_amount=0.95, amount_spread=0.0, total_amount=9000)
    assert any("空头回补" in s for s in sig)
    # 红盘但下跌股爆量 → 趋势末端
    sig = classify_signals(breadth_ratio=0.75, trin_amount=1.8, amount_spread=-0.06, total_amount=9000)
    assert any("趋势末端" in s for s in sig)
    # 缺数据不生成信号
    assert classify_signals(breadth_ratio=None, trin_amount=None, amount_spread=None, total_amount=None) == []


def test_collect_snapshot_persists_and_dedupes(service):
    now = dt.datetime(2026, 3, 23, 10, 30)
    snap = service.collect_snapshot(now=now)
    assert snap is not None
    assert abs(snap["breadth_ratio"] - 600 / 5300) < 1e-6
    assert snap["trin_amount"] is not None
    assert snap["signals"]  # 600/5300 ≈ 11.3% 宽广度 + 低 TRIN → 有信号

    # 行情完全相同的连续快照不应重复写入（休市/重复行情防护）
    service.collect_snapshot(now=dt.datetime(2026, 3, 23, 10, 31))
    rows = service.get_intraday("2026-03-23")
    assert len(rows) == 1

    # 日级记录与 MCL 落库
    daily = service.get_daily(10)
    assert len(daily) == 1
    assert daily[0]["advance_decline_diff"] == 600 - 4600
    assert daily[0]["mcl"] is not None

    # 每日一次采集：今日已有快照的判定
    assert service.has_snapshot_for_date("2026-03-23")
    assert not service.has_snapshot_for_date("2026-03-24")


def test_compute_market_internals_handles_zero_and_none_without_div_zero():
    from src.market_analyzer import MarketAnalyzer, MarketOverview

    overview = MarketOverview(
        date="2026-03-23",
        up_count=50,
        down_count=100,
        flat_count=10,
        total_amount=500.0,
        up_amount=0.0,
        down_amount=500.0,
        up_volume=0.0,
        down_volume=1e8,
    )
    internals = MarketAnalyzer._compute_market_internals(overview)
    assert internals["breadth_ratio"] == pytest.approx(50 / 160)
    assert "trin_amount" not in internals
    assert "trin_volume" not in internals

    none_overview = MarketOverview(
        date="2026-03-23",
        up_count=0,
        down_count=0,
        flat_count=0,
        total_amount=None,  # type: ignore[arg-type]
        up_amount=None,  # type: ignore[arg-type]
        down_amount=None,  # type: ignore[arg-type]
        up_volume=None,  # type: ignore[arg-type]
        down_volume=None,  # type: ignore[arg-type]
    )
    assert MarketAnalyzer._compute_market_internals(none_overview) == {"valid_count": 0}


def test_backfill_recomputes_mcl_chronologically(service):
    class DayOverview(FakeOverview):
        def __init__(self, up_count: int, down_count: int, total_amount: float):
            self.up_count = up_count
            self.down_count = down_count
            self.total_amount = total_amount

    service.fetch_overview = lambda: DayOverview(2000, 1000, 10000.0)
    service.collect_snapshot(now=dt.datetime(2026, 3, 25, 15, 5))
    service.fetch_overview = lambda: DayOverview(1000, 3000, 9000.0)
    service.collect_snapshot(now=dt.datetime(2026, 3, 24, 15, 5))

    daily = service.get_daily(10)
    expected_mcl = compute_mcl_series([-2000, 1000])
    assert [row["trade_date"] for row in daily] == ["2026-03-24", "2026-03-25"]
    assert [row["mcl"] for row in daily] == expected_mcl


def test_collect_snapshot_persists_when_volume_split_appears(service):
    class ZeroVolOverview(FakeOverview):
        up_volume = 0.0
        down_volume = 0.0

    service.fetch_overview = lambda: ZeroVolOverview()
    service.collect_snapshot(now=dt.datetime(2026, 3, 23, 15, 5))
    assert len(service.get_intraday("2026-03-23")) == 1

    service.fetch_overview = lambda: FakeOverview()
    service.collect_snapshot(now=dt.datetime(2026, 3, 23, 15, 15))
    rows = service.get_intraday("2026-03-23")
    assert len(rows) == 2
    assert rows[-1]["up_volume"] == FakeOverview.up_volume
    assert rows[-1]["down_volume"] == FakeOverview.down_volume


def test_build_stats_block_cn_internals_respects_language():
    from types import SimpleNamespace
    from src.market_analyzer import MarketAnalyzer, MarketOverview

    overview = MarketOverview(
        date="2026-03-23",
        up_count=600,
        down_count=4600,
        flat_count=100,
        limit_up_count=10,
        limit_down_count=30,
        total_amount=9000.0,
        up_amount=3600.0,
        down_amount=5400.0,
        up_volume=3e8,
        down_volume=5e8,
        market_stats_received=True,
    )
    zh_analyzer = MarketAnalyzer(
        region="cn",
        review_mode="cn_internals",
        config=SimpleNamespace(report_language="zh"),
    )
    en_analyzer = MarketAnalyzer(
        region="cn",
        review_mode="cn_internals",
        config=SimpleNamespace(report_language="en"),
    )

    zh_block = zh_analyzer._build_stats_block(overview)
    en_block = en_analyzer._build_stats_block(overview)
    assert "| 市场内部结构指标 | 数值 |" in zh_block
    assert "IF0 基差" in zh_block
    assert "| Market internals | Value |" in en_block
    assert "IF0 basis" in en_block
    assert "CN market-internals focus" in en_analyzer._get_strategy_prompt_block()
    assert "CN market internals:" in en_analyzer._get_strategy_markdown_block()


def test_default_timestamps_use_shanghai_timezone(service, monkeypatch):
    import src.services.market_internals_service as mi_mod

    fixed_sh_now = dt.datetime(2026, 3, 24, 0, 15, 0)
    monkeypatch.setattr(mi_mod, "_shanghai_now", lambda: fixed_sh_now)

    snap = service.collect_snapshot()
    assert snap is not None
    assert snap["ts"] == "2026-03-24T00:15:00"
    assert snap["trade_date"] == "2026-03-24"
    assert service.has_snapshot_for_date() is True
    assert len(service.get_intraday()) == 1

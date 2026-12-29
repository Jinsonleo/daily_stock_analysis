# -*- coding: utf-8 -*-
"""
===================================
市场内部结构（宽广度/TRIN/MCL）时序接口
===================================

职责：
1. GET /api/v1/market-internals/latest   最新快照（含信号标签）
2. GET /api/v1/market-internals/intraday 指定交易日分钟级时序
3. GET /api/v1/market-internals/daily    日级时序（含 MCL）
4. POST /api/v1/market-internals/collect 手动触发一次采集（调试/补采）
"""

import logging
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from starlette.concurrency import run_in_threadpool

from api.v1.schemas.common import ErrorResponse
from src.services.market_internals_service import get_market_internals_service

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get(
    "/latest",
    responses={500: {"description": "服务器错误", "model": ErrorResponse}},
    summary="获取最新市场内部结构快照",
)
async def get_latest_snapshot() -> Dict[str, Any]:
    try:
        service = get_market_internals_service()
        latest = await run_in_threadpool(service.get_latest)
        return {"snapshot": latest}
    except Exception as e:
        logger.error("[market-internals] failed to fetch latest snapshot: %s", e, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"获取最新快照失败: {e}"},
        )


@router.get(
    "/intraday",
    responses={500: {"description": "服务器错误", "model": ErrorResponse}},
    summary="获取指定交易日分钟级内部结构时序",
)
async def get_intraday_series(
    trade_date: Optional[str] = Query(None, description="交易日 YYYY-MM-DD，默认今天"),
) -> Dict[str, Any]:
    try:
        service = get_market_internals_service()
        rows: List[Dict[str, Any]] = await run_in_threadpool(service.get_intraday, trade_date)
        resolved_date = rows[0]["trade_date"] if rows else trade_date
        return {"trade_date": resolved_date, "rows": rows}
    except Exception as e:
        logger.error("[market-internals] failed to fetch intraday series: %s", e, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"获取盘中时序失败: {e}"},
        )


@router.get(
    "/daily",
    responses={500: {"description": "服务器错误", "model": ErrorResponse}},
    summary="获取日级内部结构时序（含 MCL）",
)
async def get_daily_series(
    days: int = Query(120, ge=1, le=500, description="最近 N 个交易日的日级记录"),
) -> Dict[str, Any]:
    try:
        service = get_market_internals_service()
        rows = await run_in_threadpool(service.get_daily, days)
        return {"rows": rows}
    except Exception as e:
        logger.error("[market-internals] failed to fetch daily series: %s", e, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"获取日级时序失败: {e}"},
        )


@router.post(
    "/collect",
    responses={500: {"description": "服务器错误", "model": ErrorResponse}},
    summary="手动触发一次市场内部结构采集",
)
async def trigger_collect() -> Dict[str, Any]:
    try:
        service = get_market_internals_service()
        snapshot = await run_in_threadpool(service.collect_snapshot)
        return {"snapshot": snapshot, "collected": snapshot is not None}
    except Exception as e:
        logger.error("[market-internals] manual collect failed: %s", e, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={"error": "internal_error", "message": f"采集失败: {e}"},
        )

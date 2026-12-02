"""Framework-free handlers for the pollution endpoints (testable without FastAPI)."""
from __future__ import annotations

from ..pollution.hotspots import find_hotspots
from ..pollution.risk import predict_risk
from ..pollution.severity import classify_severity
from ..pollution.water import detect_water_anomalies
from .handlers import BadRequest, clean


def hotspots_handler(points: list[dict], eps_km: float, min_samples: int, weight_by_severity: bool) -> dict:
    try:
        return clean(find_hotspots(points, eps_km, min_samples, weight_by_severity))
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc


def risk_handler(incidents: list[dict], queries: list[dict], radius_km: float, window_days: float, as_of: str | None, seed: int) -> dict:
    try:
        return clean(predict_risk(incidents, queries, radius_km, window_days, as_of, seed))
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc


def water_handler(rows: list[dict], z_threshold: float, contamination: float, seed: int) -> dict:
    try:
        return clean(detect_water_anomalies(rows, z_threshold, contamination, seed))
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc


def severity_handler(incidents: list[dict], queries: list[dict], radius_km: float, window_days: float, as_of: str | None, seed: int) -> dict:
    try:
        return clean(classify_severity(incidents, queries, radius_km, window_days, as_of, seed))
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc

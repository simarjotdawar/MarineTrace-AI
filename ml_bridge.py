"""Stand-in for the FastAPI transport, used only by scripts/contract_check.js.

It runs the REAL request models and endpoint functions of ml-service/app/main.py (extracted with `ast`, so
FastAPI itself is not needed) on a JSON request read from stdin and prints the JSON response.
It does NOT test FastAPI routing, authentication or HTTP. Usage: python ml_bridge.py /v1/pollution/risk < body.json
"""
import ast
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "ml-service"
sys.path.insert(0, str(ROOT))

from pydantic import BaseModel, Field  # noqa: E402
from pydantic import ValidationError  # noqa: E402

from app.api import handlers as h  # noqa: E402
from app.api import pollution_handlers as ph  # noqa: E402

WANTED_CLASSES = {"HotspotReq", "SeverityReq", "RiskReq", "WaterReq"}
WANTED_FUNCS = {"guarded", "pollution_hotspots", "pollution_severity", "pollution_risk", "pollution_water"}


class HTTPException(Exception):  # minimal stand-in for fastapi.HTTPException
    def __init__(self, status_code, detail):
        super().__init__(detail)
        self.status_code, self.detail = status_code, detail


def load():
    tree = ast.parse((ROOT / "app" / "main.py").read_text(encoding="utf-8"))
    keep = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name in WANTED_CLASSES:
            keep.append(node)
        elif isinstance(node, ast.FunctionDef) and node.name in WANTED_FUNCS:
            node.decorator_list = []
            keep.append(node)
    ns = {"BaseModel": BaseModel, "Field": Field, "HTTPException": HTTPException, "h": h, "ph": ph}
    exec(compile(ast.Module(body=keep, type_ignores=[]), "main.py(pollution)", "exec"), ns)
    return ns


ROUTES = {"/v1/pollution/hotspots": ("HotspotReq", "pollution_hotspots"), "/v1/pollution/severity": ("SeverityReq", "pollution_severity"),
          "/v1/pollution/risk": ("RiskReq", "pollution_risk"), "/v1/pollution/water-anomalies": ("WaterReq", "pollution_water")}


def main():
    path = sys.argv[1]
    ns = load()
    model, fn = ROUTES[path]
    try:
        req = ns[model](**json.loads(sys.stdin.read()))
        out = ns[fn](req)
        print(json.dumps({"status_code": 200, "body": out}))
    except ValidationError as exc:
        print(json.dumps({"status_code": 422, "body": {"detail": json.loads(exc.json())}}))
    except HTTPException as exc:
        print(json.dumps({"status_code": exc.status_code, "body": {"detail": exc.detail}}))


if __name__ == "__main__":
    main()

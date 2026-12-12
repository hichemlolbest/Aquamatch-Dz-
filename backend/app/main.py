from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field


ROOT = Path(__file__).resolve().parents[1]
DB_PATH = Path(os.getenv("AQUAMATCH_DB", str(ROOT / "aquamatch.db")))
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

FRESHWATER_TARIFF = 145
RATE_PER_KM = 2.6
PRICE_MARKUP = 1.08
PARAMETERS = {
    "ph": {"name": "pH level", "min": 6.5, "max": 8.5},
    "tss": {"name": "Total suspended solids (TSS)", "max": 30},
    "bod": {"name": "Biochemical oxygen demand (BOD5)", "max": 30},
    "ec": {"name": "Electrical conductivity", "max": 2500},
    "fc": {"name": "Fecal coliforms", "max": 200},
}
USES = [
    "Industrial Cooling Makeup",
    "Concrete Batching & Cement",
    "Municipal Landscape Irrigation",
]
SOURCES = {
    "RGH": {
        "name": "STEP Réghaïa",
        "source": "STEP Réghaïa (ONA/SEAAL)",
        "base_price": 42,
        "treatment": "Tertiary sand filtration + UV disinfection",
        "lab": "Lab-RGH-04",
    },
    "BRK": {
        "name": "STEP Baraki",
        "source": "STEP Baraki · Outfall Line A (SEAAL)",
        "base_price": 38,
        "treatment": "Tertiary filtration + chlorination",
        "lab": "Lab-BRK-02",
    },
    "KRM": {
        "name": "STEP El Karma",
        "source": "STEP El Karma (SEOR / ONA Oran)",
        "base_price": 40,
        "treatment": "Tertiary filtration + UV disinfection",
        "lab": "Lab-KRM-01",
    },
}
NODES = {
    "rouiba": {"name": "Rouïba industrial zone", "km": {"RGH": 14, "BRK": 31}},
    "reghaia": {"name": "Réghaïa industrial zone", "km": {"RGH": 4, "BRK": 38}},
    "dbeida": {"name": "Dar El Beïda", "km": {"RGH": 18, "BRK": 24}},
    "smar": {"name": "Oued Smar", "km": {"RGH": 26, "BRK": 19}},
    "hameur": {"name": "Hassi Ameur (Oran)", "km": {"KRM": 12}},
}
FACILITIES = [
    {"id": "gis-rgh", "role": "step", "code": "RGH", "name": "STEP Réghaïa (ONA/SEAAL)", "zone": "Algiers East", "lat": 36.7388, "lng": 3.3325, "volume": 6800},
    {"id": "gis-cement", "role": "buyer", "name": "Cement North (Rouïba)", "zone": "Algiers East", "lat": 36.7315, "lng": 3.2960, "volume": 1450},
    {"id": "gis-snvi", "role": "buyer", "name": "SNVI Rouïba Industrial Complex", "zone": "Algiers East", "lat": 36.7245, "lng": 3.2780, "volume": 620},
    {"id": "gis-brk", "role": "step", "code": "BRK", "name": "STEP Baraki (SEAAL)", "zone": "Algiers South", "lat": 36.6662, "lng": 3.0961, "volume": 5400},
    {"id": "gis-osmar", "role": "buyer", "name": "Oued Smar Ready-Mix Hub", "zone": "Algiers South", "lat": 36.7065, "lng": 3.1722, "volume": 1000},
    {"id": "gis-krm", "role": "step", "code": "KRM", "name": "STEP El Karma (SEOR Oran)", "zone": "Oran", "lat": 35.6412, "lng": -0.6235, "volume": 7200},
    {"id": "gis-essenia", "role": "buyer", "name": "Es-Sénia Utility Park", "zone": "Oran", "lat": 35.6890, "lng": -0.5840, "volume": 1120},
]


class TTLCache:
    def __init__(self, ttl_seconds: int = 15) -> None:
        self.ttl_seconds = ttl_seconds
        self._values: dict[str, tuple[float, Any]] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> Any | None:
        with self._lock:
            item = self._values.get(key)
            if item is None:
                return None
            expires, value = item
            if expires <= time.monotonic():
                del self._values[key]
                return None
            return value

    def set(self, key: str, value: Any) -> None:
        with self._lock:
            self._values[key] = (time.monotonic() + self.ttl_seconds, value)

    def invalidate(self, *prefixes: str) -> None:
        with self._lock:
            for key in list(self._values):
                if any(key.startswith(prefix) for prefix in prefixes):
                    del self._values[key]


cache = TTLCache()


@contextmanager
def connection():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def certificate_hash(batch: dict[str, Any]) -> str:
    values = batch["parameters"]
    payload = "|".join(
        str(value)
        for value in (
            batch["id"],
            float(batch["volume_m3"]),
            values["ph"],
            values["tss"],
            values["bod"],
            values["ec"],
            values["fc"],
            batch["laboratory"],
        )
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def batch_status(batch: dict[str, Any]) -> str:
    values = batch["parameters"]
    for key, rule in PARAMETERS.items():
        value = values[key]
        if value > rule["max"] or ("min" in rule and value < rule["min"]):
            return "hold"
    expires = datetime.fromisoformat(batch["valid_to"].replace("Z", "+00:00"))
    return "expired" if expires <= datetime.now(timezone.utc) else "approved"


def batch_uses(batch: dict[str, Any]) -> list[str]:
    if batch_status(batch) != "approved":
        return []
    uses = [USES[0]]
    if batch["parameters"]["ec"] <= 1800:
        uses.append(USES[1])
    if batch["parameters"]["fc"] <= 100:
        uses.append(USES[2])
    return uses


def row_batch(row: sqlite3.Row) -> dict[str, Any]:
    batch = dict(row)
    batch["parameters"] = json.loads(batch.pop("parameters_json"))
    batch["status"] = batch_status(batch)
    batch["approved_uses"] = batch_uses(batch)
    return batch


def row_demand(row: sqlite3.Row) -> dict[str, Any]:
    demand = dict(row)
    demand["open_m3"] = max(0, demand["volume_m3"] - demand["filled_m3"])
    demand["status"] = (
        "matched" if demand["open_m3"] == 0 else
        "partial" if demand["filled_m3"] else "open"
    )
    return demand


def init_db() -> None:
    with connection() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS batches (
                id TEXT PRIMARY KEY,
                code TEXT NOT NULL,
                source TEXT NOT NULL,
                volume_m3 REAL NOT NULL CHECK(volume_m3 > 0),
                created_at TEXT NOT NULL,
                valid_from TEXT NOT NULL,
                valid_to TEXT NOT NULL,
                treatment TEXT NOT NULL,
                laboratory TEXT NOT NULL,
                parameters_json TEXT NOT NULL,
                certificate_hash TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_batches_created ON batches(created_at DESC);
            CREATE INDEX IF NOT EXISTS idx_batches_code ON batches(code);
            CREATE TABLE IF NOT EXISTS demands (
                id TEXT PRIMARY KEY,
                buyer TEXT NOT NULL,
                end_use TEXT NOT NULL,
                volume_m3 REAL NOT NULL CHECK(volume_m3 > 0),
                node TEXT NOT NULL,
                needed_by TEXT NOT NULL,
                filled_m3 REAL NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_demands_created ON demands(created_at DESC);
            CREATE TABLE IF NOT EXISTS allocations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                demand_id TEXT NOT NULL REFERENCES demands(id),
                batch_id TEXT NOT NULL REFERENCES batches(id),
                volume_m3 REAL NOT NULL,
                price_dzd REAL NOT NULL,
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS profile (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                name TEXT NOT NULL,
                role TEXT NOT NULL,
                wilaya TEXT NOT NULL,
                nif TEXT NOT NULL,
                rc TEXT NOT NULL,
                email TEXT NOT NULL,
                phone TEXT NOT NULL
            );
            """
        )
        if conn.execute("SELECT COUNT(*) FROM batches").fetchone()[0] == 0:
            now = datetime.now(timezone.utc)
            seeds = [
                ("RGH", 6800, {"ph": 7.4, "tss": 11.5, "bod": 13.8, "ec": 1420, "fc": 78}, now - timedelta(hours=2), "Lab-RGH-04"),
                ("BRK", 2100, {"ph": 7.9, "tss": 38.2, "bod": 24.6, "ec": 1880, "fc": 140}, now - timedelta(hours=1), "Lab-BRK-02"),
                ("BRK", 5400, {"ph": 7.2, "tss": 14.2, "bod": 18.9, "ec": 1610, "fc": 92}, now - timedelta(hours=3), "Lab-BRK-02"),
                ("KRM", 7200, {"ph": 7.6, "tss": 9.8, "bod": 12.1, "ec": 1790, "fc": 54}, now - timedelta(hours=3), "Lab-KRM-01"),
            ]
            for index, (code, volume, parameters, created, lab) in enumerate(seeds, start=1):
                info = SOURCES[code]
                batch_id = f"AQM-DZ-{now:%Y}-{code}-{index:05d}"
                valid_from = created.isoformat()
                valid_to = (created + timedelta(days=1)).isoformat()
                laboratory = f"ALGERAC ISO/IEC 17025 · {lab}"
                batch = {
                    "id": batch_id,
                    "volume_m3": volume,
                    "parameters": parameters,
                    "laboratory": laboratory,
                }
                conn.execute(
                    """INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        batch_id, code, info["source"], volume, valid_from, valid_from,
                        valid_to, info["treatment"], laboratory,
                        json.dumps(parameters), certificate_hash(batch),
                    ),
                )
        if conn.execute("SELECT COUNT(*) FROM demands").fetchone()[0] == 0:
            now = datetime.now(timezone.utc).isoformat()
            initial_demands = [
                ("D-101", "Béton Mitidja SPA", USES[1], 3200, "rouiba", "Within 24 h"),
                ("D-102", "Centrale Thermique Est", USES[0], 4500, "reghaia", "Within 24 h"),
                ("D-103", "APC Dar El Beïda", USES[2], 2000, "dbeida", "Within 48 h"),
                ("D-104", "Agro-Transform Oued Smar", USES[0], 3000, "smar", "This week"),
                ("D-105", "Béton Ouest Oran", USES[1], 2500, "hameur", "This week"),
            ]
            conn.executemany(
                """INSERT INTO demands
                (id, buyer, end_use, volume_m3, node, needed_by, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)""",
                [(a, b, c, d, e, f, now) for a, b, c, d, e, f in initial_demands],
            )
        conn.execute(
            """INSERT OR IGNORE INTO profile
            VALUES (1, 'Société Industrielle de la Mitidja', 'Both', 'Algiers',
                    '0991 6001 2345 678', '16/00-0123456 B 21',
                    'exploitation@sim-mitidja.example', '+213 23 00 00 00')"""
        )


class Parameters(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ph: float = Field(ge=0, le=14)
    tss: float = Field(ge=0)
    bod: float = Field(ge=0)
    ec: float = Field(ge=0)
    fc: float = Field(ge=0)


class BatchCreate(BaseModel):
    code: str
    volume_m3: float = Field(gt=0, le=50000)
    laboratory: str = Field(min_length=1, max_length=80)
    parameters: Parameters


class DemandCreate(BaseModel):
    buyer: str = Field(min_length=1, max_length=60)
    end_use: str
    volume_m3: float = Field(gt=0, le=1_000_000)
    node: str
    needed_by: str


class ProfileUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    role: str
    wilaya: str = Field(max_length=60)
    nif: str = Field(max_length=40)
    rc: str = Field(max_length=60)
    email: str = Field(max_length=120)
    phone: str = Field(max_length=40)


class MatchAllocation(BaseModel):
    demand_id: str
    batch_id: str
    volume_m3: float = Field(gt=0)


class ConfirmMatch(BaseModel):
    allocations: list[MatchAllocation]


app = FastAPI(title="AquaMatch DZ API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv(
        "AQUAMATCH_CORS_ORIGINS",
        "http://localhost:5173,http://127.0.0.1:5173",
    ).split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def cache_headers(request, call_next):
    response = await call_next(request)
    if request.method == "GET" and request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


@app.on_event("startup")
def startup() -> None:
    init_db()


def cached(key: str, loader):
    result = cache.get(key)
    if result is None:
        result = loader()
        cache.set(key, result)
    return result


@app.get("/api/health")
def health():
    return {"status": "ok", "database": "sqlite"}


def read_batches() -> list[dict[str, Any]]:
    with connection() as conn:
        rows = conn.execute("SELECT * FROM batches ORDER BY created_at DESC, id DESC").fetchall()
    return [row_batch(row) for row in rows]


def read_demands() -> list[dict[str, Any]]:
    with connection() as conn:
        rows = conn.execute("SELECT * FROM demands ORDER BY created_at, id").fetchall()
    return [row_demand(row) for row in rows]


@app.get("/api/batches")
def list_batches():
    return cached("batches", read_batches)


@app.post("/api/batches", status_code=201)
def create_batch(payload: BatchCreate):
    if payload.code not in SOURCES:
        raise HTTPException(422, "Unknown treatment plant")
    values = payload.parameters.model_dump()
    now = datetime.now(timezone.utc)
    with connection() as conn:
        count = conn.execute(
            "SELECT COUNT(*) FROM batches WHERE code = ?", (payload.code,)
        ).fetchone()[0]
        batch_id = f"AQM-DZ-{now:%Y}-{payload.code}-{count + 1:05d}"
        info = SOURCES[payload.code]
        laboratory = f"ALGERAC ISO/IEC 17025 · {payload.laboratory}"
        batch = {
            "id": batch_id,
            "volume_m3": payload.volume_m3,
            "parameters": values,
            "laboratory": laboratory,
        }
        conn.execute(
            "INSERT INTO batches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                batch_id, payload.code, info["source"], payload.volume_m3,
                now.isoformat(), now.isoformat(),
                (now + timedelta(days=1)).isoformat(), info["treatment"],
                laboratory, json.dumps(values), certificate_hash(batch),
            ),
        )
    cache.invalidate("batches", "dashboard", "matcher")
    return next(item for item in read_batches() if item["id"] == batch_id)


@app.post("/api/batches/{batch_id}/verify")
def verify_batch(batch_id: str):
    batch = next((item for item in read_batches() if item["id"] == batch_id), None)
    if batch is None:
        raise HTTPException(404, "Batch not found")
    expected = certificate_hash(batch)
    return {"valid": hmac.compare_digest(expected, batch["certificate_hash"]), "hash": batch["certificate_hash"]}


@app.get("/api/demands")
def list_demands():
    return cached("demands", read_demands)


@app.post("/api/demands", status_code=201)
def create_demand(payload: DemandCreate):
    if payload.end_use not in USES:
        raise HTTPException(422, "Unsupported end use")
    if payload.node not in NODES:
        raise HTTPException(422, "Unknown delivery node")
    with connection() as conn:
        count = conn.execute("SELECT COUNT(*) FROM demands").fetchone()[0]
        demand_id = f"D-{101 + count}"
        conn.execute(
            """INSERT INTO demands
            (id, buyer, end_use, volume_m3, node, needed_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (
                demand_id, payload.buyer.strip(), payload.end_use,
                payload.volume_m3, payload.node, payload.needed_by,
                datetime.now(timezone.utc).isoformat(),
            ),
        )
    cache.invalidate("demands", "dashboard", "matcher")
    return next(item for item in read_demands() if item["id"] == demand_id)


def price_for(code: str, km: float) -> float:
    return (SOURCES[code]["base_price"] + km * RATE_PER_KM) * PRICE_MARKUP


def make_match() -> dict[str, Any]:
    batches = read_batches()
    demands = read_demands()
    with connection() as conn:
        dispatched_rows = conn.execute(
            "SELECT batch_id, SUM(volume_m3) AS used FROM allocations GROUP BY batch_id"
        ).fetchall()
    used = {row["batch_id"]: row["used"] for row in dispatched_rows}
    available = {b["id"]: b["volume_m3"] - used.get(b["id"], 0) for b in batches}
    allocations = []
    unmet = []
    ordered = sorted(
        (d for d in demands if d["open_m3"] > 0),
        key=lambda d: d["open_m3"],
        reverse=True,
    )
    for demand in ordered:
        need = demand["open_m3"]
        candidates = []
        for batch in batches:
            km = NODES[demand["node"]]["km"].get(batch["code"])
            if (
                batch["status"] == "approved"
                and km is not None
                and km <= 60
                and available[batch["id"]] > 0
                and demand["end_use"] in batch["approved_uses"]
            ):
                candidates.append((price_for(batch["code"], km), batch, km))
        for price, batch, km in sorted(candidates, key=lambda x: x[0]):
            if need <= 0:
                break
            volume = min(need, available[batch["id"]])
            if volume <= 0:
                continue
            available[batch["id"]] -= volume
            need -= volume
            allocations.append(
                {
                    "demand_id": demand["id"],
                    "buyer": demand["buyer"],
                    "batch_id": batch["id"],
                    "volume_m3": volume,
                    "distance_km": km,
                    "price_dzd": round(price, 2),
                }
            )
        if need > 0:
            unmet.append({"demand_id": demand["id"], "buyer": demand["buyer"], "volume_m3": need})
    total = sum(a["volume_m3"] for a in allocations)
    weighted_price = (
        sum(a["volume_m3"] * a["price_dzd"] for a in allocations) / total if total else 0
    )
    return {
        "allocations": allocations,
        "unmet": unmet,
        "matched_m3": total,
        "weighted_price_dzd": round(weighted_price, 2),
        "buyer_saving_dzd": round(
            sum(a["volume_m3"] * (FRESHWATER_TARIFF - a["price_dzd"]) for a in allocations),
            2,
        ),
    }


@app.post("/api/matcher")
def run_match():
    return cached("matcher", make_match)


@app.post("/api/matcher/confirm")
def confirm_match(payload: ConfirmMatch):
    if not payload.allocations:
        raise HTTPException(400, "There are no allocations to confirm")
    batches = {b["id"]: b for b in read_batches()}
    demands = {d["id"]: d for d in read_demands()}
    requested_batches: dict[str, float] = {}
    requested_demands: dict[str, float] = {}
    batch_distances: dict[tuple[str, str], float] = {}
    for allocation in payload.allocations:
        batch_id = allocation.batch_id
        demand_id = allocation.demand_id
        volume = allocation.volume_m3
        if batch_id not in batches or demand_id not in demands:
            raise HTTPException(400, "Allocation references an unknown batch or demand")
        batch = batches[batch_id]
        demand = demands[demand_id]
        km = NODES[demand["node"]]["km"].get(batch["code"])
        if (
            batch["status"] != "approved"
            or demand["end_use"] not in batch["approved_uses"]
            or km is None
            or km > 60
        ):
            raise HTTPException(409, "Allocation is no longer compatible with current supply and demand")
        batch_distances[(batch_id, demand_id)] = km
        requested_batches[batch_id] = requested_batches.get(batch_id, 0) + volume
        requested_demands[demand_id] = requested_demands.get(demand_id, 0) + volume
    with connection() as conn:
        for batch_id, amount in requested_batches.items():
            used = conn.execute(
                "SELECT COALESCE(SUM(volume_m3), 0) FROM allocations WHERE batch_id = ?",
                (batch_id,),
            ).fetchone()[0]
            if batches[batch_id]["status"] != "approved" or used + amount > batches[batch_id]["volume_m3"]:
                raise HTTPException(409, f"Insufficient certified supply in {batch_id}")
        for demand_id, amount in requested_demands.items():
            demand = demands[demand_id]
            if amount > demand["open_m3"]:
                raise HTTPException(409, f"Allocation exceeds open demand {demand_id}")
        for allocation in payload.allocations:
            batch_id = allocation.batch_id
            demand_id = allocation.demand_id
            km = batch_distances[(batch_id, demand_id)]
            conn.execute(
                """INSERT INTO allocations
                (demand_id, batch_id, volume_m3, price_dzd, created_at)
                VALUES (?, ?, ?, ?, ?)""",
                (
                    demand_id, batch_id, allocation.volume_m3,
                    price_for(batches[batch_id]["code"], km),
                    datetime.now(timezone.utc).isoformat(),
                ),
            )
            conn.execute(
                "UPDATE demands SET filled_m3 = filled_m3 + ? WHERE id = ?",
                (allocation.volume_m3, demand_id),
            )
    cache.invalidate("demands", "dashboard", "matcher")
    return {"confirmed": len(payload.allocations), "matched_m3": sum(a.volume_m3 for a in payload.allocations)}


@app.get("/api/dashboard")
def dashboard():
    def load():
        batches, demands = read_batches(), read_demands()
        with connection() as conn:
            totals = conn.execute(
                "SELECT COALESCE(SUM(volume_m3), 0) AS volume, COALESCE(SUM(volume_m3 * price_dzd), 0) AS value FROM allocations"
            ).fetchone()
            dispatched = conn.execute("SELECT COUNT(*) FROM allocations").fetchone()[0]
        approved = [b for b in batches if b["status"] == "approved"]
        total_supply = sum(b["volume_m3"] for b in approved)
        return {
            "certified_supply_m3": total_supply,
            "approved_batches": len(approved),
            "total_batches": len(batches),
            "dispatched_m3": totals["volume"],
            "allocation_count": dispatched,
            "average_delivered_price_dzd": (
                totals["value"] / totals["volume"] if totals["volume"] else 85
            ),
            "quality_compliance_pct": round(
                (len(approved) / len(batches) * 100) if batches else 100
            ),
            "open_demands": sum(d["open_m3"] for d in demands),
            "freshwater_tariff_dzd": FRESHWATER_TARIFF,
            "batches": batches,
            "demands": demands,
        }
    return cached("dashboard", load)


@app.get("/api/profile")
def get_profile():
    def load():
        with connection() as conn:
            row = conn.execute("SELECT * FROM profile WHERE id = 1").fetchone()
        return dict(row)
    return cached("profile", load)


@app.put("/api/profile")
def update_profile(payload: ProfileUpdate):
    if payload.role not in {"Supplier", "Buyer", "Both"}:
        raise HTTPException(422, "Role must be Supplier, Buyer, or Both")
    with connection() as conn:
        conn.execute(
            """UPDATE profile SET name=?, role=?, wilaya=?, nif=?, rc=?, email=?, phone=?
            WHERE id=1""",
            tuple(payload.model_dump().values()),
        )
    cache.invalidate("profile")
    return get_profile()


@app.get("/api/facilities")
def facilities():
    return cached("facilities", lambda: FACILITIES)


@app.get("/api/config")
def config():
    return {
        "sources": SOURCES,
        "nodes": NODES,
        "end_uses": USES,
        "parameters": PARAMETERS,
        "freshwater_tariff_dzd": FRESHWATER_TARIFF,
        "rate_per_km_dzd": RATE_PER_KM,
        "price_markup": PRICE_MARKUP,
    }


@app.get("/api/economics")
def economics(
    volume_m3: float = Query(6800, gt=0, le=1_000_000),
    treatment_dzd: float = Query(28, ge=0, le=10_000),
    distance_km: float = Query(14, ge=0, le=1_000),
    rate_dzd_km: float = Query(2.6, ge=0, le=1_000),
    fee_dzd: float = Query(4, ge=0, le=10_000),
    margin_pct: float = Query(12, ge=0, le=100),
    freshwater_dzd: float = Query(FRESHWATER_TARIFF, gt=0, le=100_000),
):
    conveyance = distance_km * rate_dzd_km
    cost = treatment_dzd + conveyance + fee_dzd
    price = cost * (1 + margin_pct / 100)
    saving = freshwater_dzd - price
    return {
        "delivered_price_dzd": round(price, 2),
        "saving_dzd_m3": round(saving, 2),
        "saving_pct": round(saving / freshwater_dzd * 100, 2) if freshwater_dzd else 0,
        "annual_saving_million_dzd": round(saving * volume_m3 * 365 / 1_000_000, 2),
        "seller_margin_million_dzd": round((price - cost) * volume_m3 * 365 / 1_000_000, 2),
        "break_even_distance_km": round(
            (freshwater_dzd / (1 + margin_pct / 100) - treatment_dzd - fee_dzd) / rate_dzd_km,
            2,
        ) if rate_dzd_km else 0,
        "treatment_dzd": treatment_dzd,
        "conveyance_dzd": round(conveyance, 2),
        "fee_dzd": fee_dzd,
        "margin_dzd": round(price - cost, 2),
    }


@app.get("/")
def root():
    return {"name": "AquaMatch DZ API", "docs": "/docs", "health": "/api/health"}

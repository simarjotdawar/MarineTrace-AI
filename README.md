# MarineTrace AI — Ocean Pollution Detection and Cleanup Prioritization Platform

**By Abyssal Labs · college major-project prototype.** MarineTrace AI helps answer *where ocean cleanup is needed first*. It maps plastic, oil-spill and water-quality incidents, scores and ranks locations for cleanup priority with a transparent formula, accepts public pollution reports for admin review, and uses ML for hotspot clustering, risk estimates and water-quality anomaly detection. It also keeps the earlier **time-series data-recovery lab** (quality checks, anomalies, gap reconstruction with uncertainty, benchmarks, audit trail).

> **Honesty notice.** All seeded data is **synthetic demonstration data** (badged *Synthetic* everywhere). The platform has **no live satellite feeds, no continuous sensor feed and no real-time global detection**; the only external source is an admin-triggered NOAA buoy temperature import (live download untested); other integration points are documented but not implemented ([docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)). Priority scores are a transparent ranking aid, not a verified risk assessment. It makes no novelty or patentability claim ([docs/PATENT_NOVELTY.md](docs/PATENT_NOVELTY.md)).

```
frontend/   React 18 + Vite + Tailwind + Recharts + Leaflet/OpenStreetMap   http://localhost:5173
backend/    Node + Express + MongoDB (Mongoose) + JWT                         http://localhost:4000/api
ml-service/ Python + FastAPI + pandas + scikit-learn                          http://localhost:8000/docs
data/       synthetic pollution sample (data/pollution) and time-series sample (data/synthetic)
scripts/    sample-data generators, benchmark, NDBC converter, .env setup
docs/       API, architecture, priority scoring, ML method, integrations, testing, security, ...
```

## Features
| Area | What it does |
|---|---|
| **Ocean map** | One page, two tabs: *Pollution monitoring* and *Marine data observations* (your uploaded datasets). Leaflet + OpenStreetMap. Colour-coded markers by type, size by severity, priority outline, popups, filters (type, severity, priority, source, dates), search (place, record name or coordinates), legend, priority heat layer, hotspot circles, water-quality stations, unverified reports shown distinctly |
| **Dashboard** | Totals, high-risk zones, plastic/oil/water-quality counts, top cleanup recommendations, recent activity, charts |
| **Plastic / Oil spill monitoring** | Records with coordinates, severity, date, quantity or area (when recorded), risk class, urgency, trends and hotspots |
| **Water quality** | pH, turbidity, dissolved oxygen, temperature, salinity → Good / Moderate / Poor / Critical with **configurable thresholds**; station trends |
| **Cleanup priorities** | 0–100 score, Critical/High/Medium/Low, reasons, suggested urgency, per-factor breakdown ([docs/PRIORITY_SCORING.md](docs/PRIORITY_SCORING.md)) |
| **AI insights** | DBSCAN hotspots; random-forest risk estimate and severity suggestion, each with spread, validation against a baseline and the data sources used; Isolation Forest + robust-z water anomalies |
| **Reports** | Any signed-in user submits type, location (click the map, search, GPS or type), description, severity, date and time, image (validated); shown as **unverified** until an admin verifies or rejects; history kept |
| **Analytics** | Trends, type distribution, priority distribution, high-risk locations, water-quality trends, report history, date filters |
| **Manage data (admin)** | Add / edit / delete incidents and measurements, review reports (with AI severity second opinion), import NOAA buoy temperature, edit scoring and threshold settings |
| **Lab (earlier module)** | CSV upload, quality checks, MAD + Isolation Forest, recovery methods + adaptive MARE with abstention, uncertainty, benchmark, audit trail |

Provenance labels on every record: **Measured · User-reported · Verified · AI-predicted · Synthetic**.

## What has and has not been verified (read this first)
This project was built in a sandbox with **no access to npm, PyPI, MongoDB, Docker or a browser**, so most of the stack has never been executed. **[docs/FEATURE_STATUS.md](docs/FEATURE_STATUS.md)** lists every requested feature as implemented, partial or unavailable.

| Part | Status |
|---|---|
| ML engine + pollution ML (hotspots, risk, severity, water anomalies) | **Run:** 64 Python tests, 62 passed, 2 skipped (FastAPI HTTP tests) |
| Priority scoring, water-quality classes, analytics, NDBC parser, image check, request schemas | **Run:** 25 dependency-free Node tests passed |
| Frontend helper functions (date/time, coordinate search, form conversion, report validation) | **Run:** 17 tests passed through a small stand-in runner (not Vitest) |
| Express routes, controllers, Mongoose models, seed script | Syntax- and import-checked only. **Never connected to MongoDB; Jest tests not run** |
| React pages and components, map, forms | Syntax-, import- and undefined-variable-checked only. **Never built or seen in a browser; Vitest not run** |
| NOAA NDBC live download, Nominatim place search | **Not tested** (no internet in the build environment) |
| Backend ↔ ML wiring (real controller code + real ML endpoint functions, in-memory stand-ins for Mongo/HTTP) | **Run:** 19 checks passed (`npm run test:contract`) |
| `npm install`, Vite build, Express server, MongoDB, FastAPI server, Docker Compose, full end to end | **Not run.** npm and PyPI were blocked by the sandbox network policy, and there was no MongoDB, Docker daemon or browser |

Expect to fix a few small integration bugs on first launch. [docs/TESTING.md](docs/TESTING.md) has the exact results and a manual checklist.

---

# Run it on Windows 10 (VS Code + PowerShell)
*(Condensed. The step-by-step version with expected output and troubleshooting is [docs/INSTALLATION.md](docs/INSTALLATION.md).)*

### 0. Install once
* **Node.js 20 or 22 LTS** — https://nodejs.org (check: `node -v`)
* **Python 3.11 or newer** — https://www.python.org/downloads/ (tick *Add python.exe to PATH*; check: `py --version`)
* **MongoDB Community Server** — https://www.mongodb.com/try/download/community (choose *Install as a Service*; it then starts automatically) **or** Docker Desktop **or** a free MongoDB Atlas cluster
* **VS Code** — open the `marinetrace-ai` folder (*File → Open Folder*), then *Terminal → New Terminal* (PowerShell)

### 1. Create your `.env` (random secrets, nothing hard-coded)
```powershell
node scripts/setup-env.js
```
It prints the demo logins (admin and researcher) **once**; they are also saved in `.env`. If you use Atlas, edit `MONGODB_URI` in `.env`.

### 2. Start MongoDB
```powershell
# If installed as a Windows service (default), check/start it (run PowerShell as Administrator for this one):
Get-Service MongoDB
Start-Service MongoDB

# Or with Docker Desktop instead:
docker run -d --name mt-mongo -p 27017:27017 mongo:7
```

### 3. ML service (Terminal 1)
```powershell
cd ml-service
py -m venv .venv
# If activation is blocked by execution policy, run this once for this window:
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m uvicorn app.main:app --reload --port 8000
```
It reads the shared token from `..\.env` automatically. Check http://localhost:8000/health and http://localhost:8000/docs.

### 4. Backend + seed (Terminal 2)
```powershell
cd backend
npm install
npm run seed          # demo accounts + SYNTHETIC pollution data (+ time-series demo dataset)
npm run dev           # http://localhost:4000/api/health
```
Optional (ML service must be running): `npm run seed:analyze` also runs the hotspot analysis so the map shows hotspot circles immediately. You can also run it later as admin on the **AI insights** page.

### 5. Frontend (Terminal 3)
```powershell
cd frontend
npm install
npm run dev           # http://localhost:5173
```

### 6. Open the website
Go to **http://localhost:5173** and sign in:
* `admin@marinetrace.local` — can add/edit/delete records, review reports, change settings, run hotspot analysis
* `researcher@marinetrace.local` — can browse, submit reports, run risk queries
(the passwords were printed in step 1 and are in `.env`), or register a new account (always a researcher).

> **VS Code shortcut:** after `pip install` / `npm install` once, *Terminal → Run Task → "Start all (ML + API + web)"* starts the three services. The task uses `python`, so activate the venv in your default terminal first or install requirements globally.

### Docker alternative
```powershell
node scripts/setup-env.js
docker compose up --build
docker compose exec backend npm run seed
# open http://localhost:8080
```

### Troubleshooting
| Symptom | Fix |
|---|---|
| `Activate.ps1 cannot be loaded` | `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass` |
| Backend: `ECONNREFUSED 127.0.0.1:27017` | MongoDB is not running (step 2) |
| Backend refuses to start: `JWT_SECRET` | Run `node scripts/setup-env.js` from the repository root |
| AI insights: "analysis service unreachable" | Start the ML service (step 3); tokens must match, both read the same `.env` |
| Port already in use | `netstat -ano \| findstr :4000`, then close that process or change `PORT` |
| Map tiles blank | OpenStreetMap tiles need internet access |
| `pip` cannot build a package | Use Python 3.11–3.13 (64-bit) |

## Tests
```powershell
cd ml-service ; python -m pytest -q          # ML + pollution ML
cd ..\backend ; npm run test:contract       # backend <-> ML wiring check
cd ..\backend  ; npm test                    # node --test unit tests, then Jest + Supertest (no MongoDB needed)
cd ..\frontend ; npm test ; npm run build    # Vitest, then production build
```

## Demo script (≈5 minutes)
1. **Landing → sign in as admin → Dashboard** (note the *Synthetic* badges and the honesty notices).
2. **Pollution map:** filter to *Oil spill* + *Critical/High*, open a popup, toggle the heat layer, search a place or coordinates; switch to the *Marine data observations* tab.
3. **Cleanup priorities:** open a record's breakdown. In **Manage data → Settings** raise the ecosystem weight → *Recompute* → ranking changes.
4. **Report pollution** (as researcher: click the map for the location, add a photo) → shows as *Unverified*; as admin **Manage data → Reports → Verify** → it appears on the map as *Verified*.
5. **Water quality:** a station with a *Poor/Critical* class; **AI insights → water anomalies**.
6. **AI insights → hotspots** and the **risk estimate** with its validation numbers versus the baseline.
7. **Analytics** with date filters; **About** page for limitations and integrations.

## Documentation
[INSTALLATION](docs/INSTALLATION.md) · [KNOWN_LIMITATIONS](docs/KNOWN_LIMITATIONS.md) · [FEATURE_STATUS](docs/FEATURE_STATUS.md) · [PRIORITY_SCORING](docs/PRIORITY_SCORING.md) · [API_DOCUMENTATION](docs/API_DOCUMENTATION.md) · [ARCHITECTURE](docs/ARCHITECTURE.md) · [ML_METHODOLOGY](docs/ML_METHODOLOGY.md) · [INTEGRATIONS](docs/INTEGRATIONS.md) · [TESTING](docs/TESTING.md) · [SECURITY](docs/SECURITY.md) · [EVALUATION](docs/EVALUATION.md) (time-series lab benchmark) · [CAPSTONE](docs/CAPSTONE.md) · [PATENT_NOVELTY](docs/PATENT_NOVELTY.md)

## Security in brief
Secrets are generated, never committed; bcrypt passwords; JWT auth; admin-only writes; validated inputs (zod); image uploads checked by magic bytes, size-limited and served only through the authenticated API; rate-limited auth. Known gaps (token in localStorage, no TLS, in-process jobs): [docs/SECURITY.md](docs/SECURITY.md).

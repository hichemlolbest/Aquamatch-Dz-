# AquaMatch DZ

AquaMatch DZ is a small full-stack application based on the provided standalone HTML prototype. The frontend is React + Vite; the API is FastAPI; SQLite persists batches, demands, dispatch allocations, and the company profile.

## Requirements

- Node.js 18+ and npm
- Python 3.10+

## Run locally

Open two terminals from the project root.

### Backend

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload
```

The API is at `http://localhost:8000`, interactive OpenAPI docs at `http://localhost:8000/docs`, and the default SQLite database is `backend/aquamatch.db`. The database and sample records are created automatically on first startup. Set `AQUAMATCH_DB` to use another SQLite file.

### Frontend

```powershell
cd frontend
npm install
npm run dev
```

Open the Vite URL (normally `http://localhost:5173`). The frontend API origin defaults to the current hostname on port 8000; set `VITE_API_URL` in `frontend/.env` to override it. The API accepts browser requests from `localhost:5173` and `127.0.0.1:5173` by default; configure `AQUAMATCH_CORS_ORIGINS` as a comma-separated allow-list when deploying.

## Features and API

- Executive overview, batch registry and digital quality passports
- NA 17603 quality checks performed by the API when batches are registered
- Supply matching preview and confirmed dispatches
- Industrial water demand posting
- Interactive facility map with Haversine distances
- Unit economics calculator and company profile
- API endpoints: `/api/health`, `/api/dashboard`, `/api/config`, `/api/batches`, `/api/demands`, `/api/matcher`, `/api/matcher/confirm`, `/api/facilities`, `/api/economics`, and `/api/profile`

## Caching and persistence

- The frontend Axios client caches and de-duplicates GET requests for 15 seconds. Successful write requests clear the browser cache.
- FastAPI caches read responses in-process for 15 seconds and invalidates affected entries after writes. API responses disable browser/proxy caching so writes cannot be followed by a stale HTTP-cache response.
- SQLite uses WAL mode, indexed batch/demand lookup columns, short-lived connections, and transactions for persistence and dispatch confirmation.
- This cache is intended for a single API process; use a shared cache and migrations before scaling to multiple workers or production traffic.

## Tests and production build

```powershell
cd backend
python -m unittest discover -s tests
cd ..\frontend
npm run build
```

The original `aquamatch-dz-standalone.html` remains untouched as the source prototype.

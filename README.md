# GTM Buyer Panel

Drop in a URL, a file, or pasted copy, and get reactions from **13 synthetic B2B buyer personas running in parallel** — plus a rewritten v2 pitch. Built as an OpenSwarm app: a React 18 + TypeScript + Vite frontend backed by an optional FastAPI service that orchestrates the panel against the Anthropic API.

## What it does

The panel pressure-tests a go-to-market artifact (landing page, pitch deck, or docs) against a fixed set of B2B buyer personas, then aggregates their reactions into a verdict view.

```
ARTIFACT  (URL  |  uploaded file  |  pasted text)
  → Ingestion → 180-word PRODUCT BRIEF
  → 13 buyer personas run as PARALLEL, loosely-coupled sub-agents
  → Synthesis → structured JSON (top objections, v2 pitch, one-line verdict)
  → Verdict view: interest score, lanes, human-review lane, rewritten positioning
```

**Design rule:** the personas run as genuinely parallel, independent calls — never role-played by one agent and never run sequentially. The parallelism is the point.

Each persona returns a strict contract: `VERDICT` (BUY / TRIAL / INTERESTED / SKEPTICAL / REJECT), a single biggest `OBJECTION`, a `CONFIDENCE` score (0–10), an in-character `QUOTE`, and the one `FIX` that would most improve its verdict. Synthesis clusters objections by frequency and produces a shorter v2 hero copy that pre-empts the top two objections. Reactions below confidence 6 are routed to a **needs-human-review** lane.

## Project layout

```
.
├── backend/                    FastAPI service (optional; opt in via .env)
│   ├── main.py                 App entrypoint + CORS
│   └── apps/
│       ├── health/             /api/health/check
│       └── panel/
│           ├── panel.py        Orchestration: brief → parallel personas → synthesis
│           └── personas.py     The 13 buyer personas
├── frontend/                   React 18 + TypeScript + Vite
│   └── src/
│       ├── pages/              UI pages
│       └── shared/state/       API endpoints, Redux store
├── run.sh                      Boots backend (if configured) then frontend
├── restart.sh
├── .env / .env.example         Port config
└── SKILL.md                    OpenSwarm App Builder platform reference
```

## Prerequisites

- Node.js (for the Vite frontend)
- Python 3 (for the FastAPI backend)
- An **Anthropic API key** (`sk-ant-...`) — supplied at runtime through the app's key icon (top-right), so no key is baked into the repo.

## Configuration

Ports are set in `.env` (see `.env.example`):

```
BACKEND_PORT=53882     # set to NONE to run frontend-only
FRONTEND_PORT=53881
```

If `BACKEND_PORT=NONE` (or is unset), `run.sh` starts the frontend only and skips the backend.

## Running

```bash
./run.sh          # starts backend (if configured), waits for health, then frontend
./restart.sh      # restart
```

`run.sh` health-checks the backend at `/api/health/check` before launching the frontend, and tears both down cleanly on exit.

To run pieces individually:

```bash
# backend
bash backend/run.sh

# frontend
cd frontend && npm install && npm run dev
```

## API

The frontend talks to the backend under `/api`:

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/health/check`   | GET  | Health probe |
| `/api/panel/set_key`  | POST | Store the runtime Anthropic key (`sk-ant-...`) |
| `/api/panel/has_key`  | GET  | Whether a valid key is available |
| `/api/panel/run_url`  | POST | Run the panel against a fetched URL |
| `/api/panel/run_file` | POST | Run against an uploaded file (`.txt`, `.md`, `.csv`, `.json`, `.html`, `.pdf`) |
| `/api/panel/run_text` | POST | Run against pasted text |

Each `run_*` endpoint returns the brief, per-persona reactions, interest percentage, lanes (interested / dead / needs-human-review), clustered top objections, a rewritten v2 pitch, and a one-line verdict.

## Notes

- The API key is never persisted to the repo — paste it into the app at runtime.
- PDF uploads are text-extracted via the Anthropic document API; other supported files are read as UTF-8.
- URLs are fetched and stripped to readable text (JS-heavy pages may yield too little text — paste copy instead).

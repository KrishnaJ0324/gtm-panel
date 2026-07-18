import os
import re
import json
import asyncio
import base64
from contextlib import asynccontextmanager
from typing import List, Optional

import httpx
from fastapi import UploadFile, File, Form, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel
from anthropic import AsyncAnthropic
from swarm_debug import debug

from backend.config.Apps import SubApp
from backend.apps.panel.personas import PERSONAS


_RUNTIME_KEY: Optional[str] = None


def _load_user_env_key() -> Optional[str]:
    global _RUNTIME_KEY
    if _RUNTIME_KEY and _RUNTIME_KEY.startswith("sk-ant"):
        return _RUNTIME_KEY
    candidates = [
        r"D:\coding\project\learn_langchain\.env",
    ]
    for path in candidates:
        try:
            with open(path, "r", encoding="utf-8") as f:
                for line in f:
                    if line.startswith("ANTHROPIC_API_KEY="):
                        key = line.split("=", 1)[1].strip().strip('"').strip("'")
                        if key.startswith("sk-ant"):
                            return key
        except Exception:
            continue
    env_key = os.environ.get("ANTHROPIC_API_KEY", "")
    return env_key if env_key.startswith("sk-ant") else None


def _make_client() -> AsyncAnthropic:
    key = _load_user_env_key()
    if not key:
        raise HTTPException(status_code=400, detail="No valid Anthropic API key. Paste one in the app (top-right key icon) — starts with sk-ant-.")
    return AsyncAnthropic(api_key=key, base_url="https://api.anthropic.com")


@asynccontextmanager
async def panel_lifespan():
    _load_user_env_key()
    debug("panel SubApp lifespan starting")
    yield


panel = SubApp("panel", panel_lifespan)

MODEL = "claude-haiku-4-5-20251001"
BRIEF_MODEL = "claude-haiku-4-5-20251001"
SYNTH_MODEL = "claude-haiku-4-5-20251001"


class URLInput(BaseModel):
    url: str


SHARED_PREAMBLE = (
    "You are a synthetic B2B buyer persona on a GTM testing panel. You will be shown "
    "a PRODUCT BRIEF extracted from a company's real landing page, pitch deck, or docs. "
    "React EXACTLY as your persona would, not as a helpful AI. Be harsh where your "
    "persona would be harsh. Judge only what the brief actually states; do not invent "
    "generosity it did not earn. Reward specificity, named proof, concrete numbers, "
    "clear pricing, and a crisp value prop. Punish vagueness, buzzwords, unproven "
    "claims, and unclear asks. Think briefly (2-3 sentences of in-character reasoning, "
    "shown), then output the contract block and nothing after it."
)

OUTPUT_CONTRACT = (
    "Output ONLY (no markdown fences):\n"
    "PERSONA: <persona name>\n"
    "VERDICT: <BUY | TRIAL | INTERESTED | SKEPTICAL | REJECT>\n"
    "OBJECTION: <one sentence, single biggest reason for verdict>\n"
    "CONFIDENCE: <0-10>\n"
    "QUOTE: \"<one in-character sentence, max 20 words>\"\n"
    "FIX: <one sentence, single change that would most improve your verdict>\n"
)


async def fetch_url_text(url: str) -> str:
    async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as c:
        r = await c.get(url, headers={"User-Agent": "Mozilla/5.0 GTMPanel/1.0"})
        r.raise_for_status()
        html = r.text
    text = re.sub(r"<script[\s\S]*?</script>", " ", html, flags=re.I)
    text = re.sub(r"<style[\s\S]*?</style>", " ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:15000]


async def build_brief(client: AsyncAnthropic, raw_material: str, source_note: str) -> str:
    prompt = (
        "You are a product analyst. Produce a PRODUCT BRIEF of at most 180 words with "
        "exactly these headers:\n"
        "WHAT IT IS: <one line>\n"
        "CLAIMS: <value props / promises; note contradictions>\n"
        "PROOF: <named customers, metrics, logos, or 'none stated'>\n"
        "PRICE / ASK: <pricing, or primary call-to-action>\n"
        "TARGET: <who it is pitched to>\n\n"
        "Rules: Report only what the material actually states. Never invent proof, "
        "numbers, or customers. If a field is missing, write 'none stated'. Ignore "
        "navigation chrome, cookie banners, and boilerplate.\n\n"
        f"SOURCE: {source_note}\n\nRAW MATERIAL:\n{raw_material}"
    )
    resp = await client.messages.create(
        model=BRIEF_MODEL,
        max_tokens=600,
        messages=[{"role": "user", "content": prompt}],
    )
    return resp.content[0].text.strip()


def parse_contract(text: str, fallback_name: str) -> dict:
    def grab(field: str) -> str:
        m = re.search(rf"{field}:\s*(.+?)(?:\n[A-Z]+:|\Z)", text, re.S)
        return m.group(1).strip() if m else ""
    verdict = grab("VERDICT").split()[0].upper() if grab("VERDICT") else "SKEPTICAL"
    if verdict not in {"BUY", "TRIAL", "INTERESTED", "SKEPTICAL", "REJECT"}:
        verdict = "SKEPTICAL"
    try:
        conf = int(re.search(r"\d+", grab("CONFIDENCE")).group())
    except Exception:
        conf = 5
    return {
        "persona": grab("PERSONA") or fallback_name,
        "verdict": verdict,
        "objection": grab("OBJECTION"),
        "confidence": max(0, min(10, conf)),
        "quote": grab("QUOTE").strip('"'),
        "fix": grab("FIX"),
    }


async def run_persona(client: AsyncAnthropic, name: str, sys_prompt: str, brief: str) -> dict:
    full_system = f"{SHARED_PREAMBLE}\n\nYour persona: {name}. {sys_prompt}\n\n{OUTPUT_CONTRACT}"
    resp = await client.messages.create(
        model=MODEL,
        max_tokens=500,
        system=full_system,
        messages=[{"role": "user", "content": f"PRODUCT BRIEF:\n\n{brief}\n\nReact now."}],
    )
    text = resp.content[0].text
    return parse_contract(text, name)


async def synthesize(client: AsyncAnthropic, reactions: List[dict], brief: str) -> dict:
    contract_blocks = "\n\n".join(
        f"PERSONA: {r['persona']}\nVERDICT: {r['verdict']}\nOBJECTION: {r['objection']}\n"
        f"CONFIDENCE: {r['confidence']}\nQUOTE: \"{r['quote']}\"\nFIX: {r['fix']}"
        for r in reactions
    )
    prompt = (
        "Given these persona reactions and the original brief, output EXACTLY this JSON "
        "(no prose before or after, no markdown fences):\n"
        "{\n"
        '  "top_objections": [{"objection": "<theme <=8 words>", "count": n, "personas": ["..."]}],\n'
        '  "rewritten_pitch": "<v2 hero copy, same length or shorter, pre-empts the top 2 objections>",\n'
        '  "one_line_verdict": "<one blunt sentence a GTM leader would say>"\n'
        "}\n\n"
        "Rules: top_objections = top 3 themes by frequency, clustering similar objections. "
        "Count honestly.\n\n"
        f"ORIGINAL BRIEF:\n{brief}\n\nREACTIONS:\n{contract_blocks}"
    )
    resp = await client.messages.create(
        model=SYNTH_MODEL,
        max_tokens=1200,
        messages=[{"role": "user", "content": prompt}],
    )
    raw = resp.content[0].text.strip()
    raw = re.sub(r"^```(?:json)?", "", raw).rstrip("`").strip()
    m = re.search(r"\{[\s\S]*\}", raw)
    if not m:
        return {"top_objections": [], "rewritten_pitch": "", "one_line_verdict": ""}
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return {"top_objections": [], "rewritten_pitch": raw[:400], "one_line_verdict": ""}


def build_lanes(reactions: List[dict]) -> dict:
    interested_set = {"BUY", "TRIAL", "INTERESTED"}
    interested = [r for r in reactions if r["verdict"] in interested_set]
    dead = [r for r in reactions if r["verdict"] in {"SKEPTICAL", "REJECT"}]
    review = [r for r in reactions if r["confidence"] < 6]
    interested_pct = round(100 * len(interested) / max(1, len(reactions)))
    return {
        "interested_pct": interested_pct,
        "lanes": {
            "interested": [{"persona": r["persona"], "verdict": r["verdict"], "quote": r["quote"]} for r in interested],
            "dead": [{"persona": r["persona"], "verdict": r["verdict"], "quote": r["quote"]} for r in dead],
            "needs_human_review": [{"persona": r["persona"], "confidence": r["confidence"], "quote": r["quote"]} for r in review],
        },
    }


async def run_panel(raw_material: str, source_note: str) -> dict:
    client = _make_client()
    debug("building brief...")
    brief = await build_brief(client, raw_material, source_note)
    debug("brief built, spawning 13 personas in parallel...")
    tasks = [run_persona(client, name, sys, brief) for (name, sys) in PERSONAS]
    reactions = []
    for coro in asyncio.as_completed(tasks):
        try:
            reactions.append(await coro)
        except Exception as e:
            debug(f"persona failed: {e}")
    debug(f"{len(reactions)} personas returned. Synthesizing...")
    lanes = build_lanes(reactions)
    synth = await synthesize(client, reactions, brief)
    return {
        "brief": brief,
        "reactions": reactions,
        **lanes,
        **synth,
    }


class KeyInput(BaseModel):
    key: str


@panel.router.post("/set_key")
async def set_key(body: KeyInput):
    global _RUNTIME_KEY
    k = (body.key or "").strip()
    if not k.startswith("sk-ant"):
        raise HTTPException(status_code=400, detail="Key must start with sk-ant-")
    _RUNTIME_KEY = k
    return {"ok": True}


@panel.router.get("/has_key")
async def has_key():
    return {"has_key": bool(_load_user_env_key())}


@panel.router.post("/run_url")
async def run_url(body: URLInput):
    try:
        text = await fetch_url_text(body.url)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Could not fetch URL: {e}")
    if len(text) < 100:
        raise HTTPException(status_code=400, detail="Fetched page had almost no readable text (JS-heavy site?). Try pasting copy instead.")
    result = await run_panel(text, f"live URL {body.url}")
    return JSONResponse(result)


@panel.router.post("/run_file")
async def run_file(file: UploadFile = File(...)):
    data = await file.read()
    fname = file.filename or "upload"
    if fname.lower().endswith((".txt", ".md", ".csv", ".json", ".html")):
        try:
            text = data.decode("utf-8", errors="ignore")
        except Exception:
            raise HTTPException(status_code=400, detail="Could not decode file as text.")
    elif fname.lower().endswith(".pdf"):
        try:
            client = _make_client()
            b64 = base64.standard_b64encode(data).decode()
            resp = await client.messages.create(
                model=BRIEF_MODEL,
                max_tokens=2000,
                messages=[{
                    "role": "user",
                    "content": [
                        {"type": "document", "source": {"type": "base64", "media_type": "application/pdf", "data": b64}},
                        {"type": "text", "text": "Extract all readable prose text from this document, in reading order. No commentary, just the text."},
                    ],
                }],
            )
            text = resp.content[0].text
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"PDF read failed: {e}")
    else:
        try:
            text = data.decode("utf-8", errors="ignore")
        except Exception:
            raise HTTPException(status_code=400, detail=f"Unsupported file type: {fname}. Use .txt, .md, .pdf, or paste text.")
    if len(text.strip()) < 40:
        raise HTTPException(status_code=400, detail="File had almost no readable text.")
    result = await run_panel(text[:15000], f"uploaded file {fname}")
    return JSONResponse(result)


class PasteInput(BaseModel):
    text: str
    source_note: Optional[str] = "pasted text"


@panel.router.post("/run_text")
async def run_text(body: PasteInput):
    if len(body.text.strip()) < 40:
        raise HTTPException(status_code=400, detail="Text too short to build a brief.")
    result = await run_panel(body.text[:15000], body.source_note or "pasted text")
    return JSONResponse(result)

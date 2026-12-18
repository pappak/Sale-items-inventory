import base64
import html as html_lib
import io
import json
import os
import re
import statistics
import threading

import certifi
import httpx
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.models.models import Item
from backend.app.routers.auth import require_admin

router = APIRouter(prefix="/items", tags=["ai"])


def get_ai_settings():
    """Resolve AI endpoint settings.

    Preference order: workshop/OpenAI env vars (original setup), then explicit
    AI_* overrides, then the local Ollama server (OpenAI-compatible, offline).
    """
    from openai import OpenAI

    api_key = (
        os.environ.get("OPENAI_WORKSHOP_API_KEY")
        or os.environ.get("AI_API_KEY")
        or "ollama"  # local Ollama ignores the key
    )
    base_url = (
        os.environ.get("OPENAI_WORKSHOP_BASE_URL")
        or os.environ.get("AI_BASE_URL")
        or "http://localhost:11434/v1"
    )
    model = (
        os.environ.get("AI_MODEL")
        or ("gpt-5.4-mini" if os.environ.get("OPENAI_WORKSHOP_API_KEY") else "qwen3-vl:30b")
    )
    return OpenAI(api_key=api_key, base_url=base_url), model


def ai_unavailable(exc: Exception) -> HTTPException:
    """Turn connection/auth failures into a clean 503 the frontend can show."""
    return HTTPException(
        status_code=503,
        detail=f"AI service unavailable: {exc}. "
        "Set AI_BASE_URL/AI_MODEL (or OPENAI_WORKSHOP_API_KEY/BASE_URL) in .env.",
    )


def chat_completion(client, model, messages, **kwargs):
    try:
        # Local Ollama specifics: qwen3-vl "thinks" by default, which can add
        # thousands of hidden tokens (and tens of seconds) before the answer.
        # Disable it, and keep the model resident briefly so back-to-back
        # generations don't pay a reload. Only applied to the local endpoint —
        # a cloud OpenAI-compatible API would reject these fields.
        base = str(getattr(client, "base_url", ""))
        if "11434" in base or "ollama" in base.lower():
            extras = {"think": False, "keep_alive": "10m"}
            extras.update(kwargs.pop("extra_body", None) or {})
            kwargs["extra_body"] = extras
        return client.chat.completions.create(model=model, messages=messages, **kwargs)
    except Exception as exc:
        raise ai_unavailable(exc)


# ---------------------------------------------------------------------------
# Live market-price lookup (free web search, no API key)
# ---------------------------------------------------------------------------

_BRAVE_UA = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"
)
_PRICE_RE = re.compile(r"(?:US\$|USD\s*|\$)\s?([0-9][0-9,]{1,9}(?:\.[0-9]{1,2})?)")
_TITLE_RE = re.compile(
    r'class="title search-snippet-title[^"]*"\s*title="([^"]*)"', re.S
)
_SNIPPET_RE = re.compile(
    r'<div class="content desktop-default-regular t-primary line-clamp-dynamic[^"]*">(.*?)</div>',
    re.S,
)
_TAG_RE = re.compile(r"<[^>]+>")

# Ignore prices outside this range: below ~$5 is an accessory/shipping noise,
# above ~$20k means we matched the wrong product entirely.
_PRICE_MIN = 5.0
_PRICE_MAX = 20_000.0


def _strip_tags(text: str) -> str:
    return html_lib.unescape(_TAG_RE.sub(" ", text)).strip()


def _extract_prices(text: str) -> list[float]:
    out = []
    for m in _PRICE_RE.finditer(text):
        try:
            val = float(m.group(1).replace(",", ""))
        except ValueError:
            continue
        if _PRICE_MIN <= val <= _PRICE_MAX:
            out.append(val)
    return out


def _fetch_search_html(url: str, timeout: float = 12.0) -> str | None:
    """Fetch a Brave search page.

    Brave rate-limits Python's TLS fingerprint (httpx gets 429) while curl
    succeeds, so prefer curl and fall back to httpx if curl is unavailable.
    """
    import shutil
    import subprocess

    ua = _BRAVE_UA
    if shutil.which("curl"):
        try:
            proc = subprocess.run(
                [
                    "curl", "-s", "--max-time", str(int(timeout)),
                    "-A", ua,
                    "-H", "Accept-Language: en-US,en;q=0.9",
                    "-H", "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "-L", url,
                ],
                capture_output=True,
                text=True,
                timeout=timeout + 5,
            )
            if proc.returncode == 0 and proc.stdout:
                return proc.stdout
        except Exception:
            pass
    try:
        resp = httpx.get(
            url,
            headers={"User-Agent": ua, "Accept-Language": "en-US,en;q=0.9"},
            timeout=timeout,
            follow_redirects=True,
            verify=certifi.where(),
        )
        resp.raise_for_status()
        return resp.text
    except Exception:
        return None


def _search_web_prices(query: str, timeout: float = 12.0) -> dict | None:
    """Search Brave (no API key) for used/sold listings and pull out prices.

    Returns {"value": float, "sources": [titles], "count": n} or None when
    the search fails or no usable prices are found.
    """
    import urllib.parse

    url = "https://search.brave.com/search?" + urllib.parse.urlencode(
        {"q": query, "source": "web"}
    )
    body = _fetch_search_html(url, timeout=timeout)
    if not body:
        return None

    if "challenge-form" in body or "anomaly-modal" in body:
        return None  # bot challenge — fall back to the model estimate
    if "search-snippet-title" not in body:
        return None  # blocked / empty response

    # Pair each result title with the snippet that follows it.
    titles = [(m.start(), html_lib.unescape(m.group(1))) for m in _TITLE_RE.finditer(body)]
    if not titles:
        return None

    # Terms worth matching on: real product words from the query, not the
    # filler we added ("used", "price", ...).
    stop = {
        "used", "price", "prices", "sold", "sale", "for", "with", "the", "and",
        "camcorder", "camera", "item", "listing", "ebay", "best", "deal",
    }
    terms = {
        t.lower()
        for t in re.findall(r"[A-Za-z0-9]+", query)
        if len(t) >= 4 and t.lower() not in stop
    }

    def _collect(results: list[tuple[str, str]]) -> tuple[list[float], list[str]]:
        values: list[float] = []
        sources: list[str] = []
        for title, text in results:
            found = _extract_prices(text)
            if found:
                values.extend(found)
                sources.append(title)
        return values, sources

    results: list[tuple[str, str]] = []
    for i, (pos, title) in enumerate(titles):
        end = titles[i + 1][0] if i + 1 < len(titles) else len(body)
        seg = body[pos:end]
        snip = _SNIPPET_RE.search(seg)
        text = f"{title} {_strip_tags(snip.group(1)) if snip else ''}"
        results.append((title, text))

    # Prefer results that actually mention the product; only if that leaves
    # too little data do we fall back to every result.
    matched = [(t, x) for t, x in results if terms and any(k in x.lower() for k in terms)]
    values, sources = _collect(matched if len(matched) >= 2 else results)

    if not values:
        return None

    # Use the median so one wildly wrong listing can't skew the estimate.
    median = float(statistics.median(values))
    if not (_PRICE_MIN <= median <= _PRICE_MAX):
        return None
    return {"value": round(median, 2), "sources": sources[:5], "count": len(values)}


def _lookup_item_value(item_title: str, description: str = "") -> dict | None:
    """Run a live price lookup for an item. Never raises."""
    query = " ".join(filter(None, [item_title.strip(), description.strip()[:120]])).strip()
    if not query:
        return None
    # Two query variants: sold listings first (best signal), then asking prices.
    for q in (
        f"{query} used sold price",
        f"{query} used price ebay",
    ):
        result = _search_web_prices(q)
        if result and result["count"] >= 2:
            return result
    return None


class DescriptionResponse(BaseModel):
    title: str
    description: str
    condition: str
    category: str
    estimated_value: float | None = None
    value_source: str | None = None  # e.g. "Live web lookup: 9 listings" or "AI model estimate"


class CategorySuggestion(BaseModel):
    category: str | None = None
    questions: list[str] | None = None
    description: str | None = None
    title: str | None = None
    estimated_value: float | None = None


@router.post("/suggest-category", response_model=CategorySuggestion)
def suggest_category(body: dict):
    title = (body.get("title") or "").strip()
    if not title:
        return CategorySuggestion(questions=["What type of item is this?"])

    client, model = get_ai_settings()

    response = chat_completion(
        client,
        model,
        messages=[
            {
                "role": "system",
                "content": (
                    "You are an expert appraiser helping write secondhand sale listings. "
                    "Available categories: Photography Gear, Bikes, Arts & Crafts / Hobbies, Technology, General.\n\n"
                    "Given an item title, do the following:\n"
                    "1. Identify the item using your knowledge (model specs, features, typical use).\n"
                    "2. If you can confidently identify it, return JSON with:\n"
                    '   {"category": "<one of the 6 categories>", '
                    '"title": "<clean precise product title>", '
                    '"description": "<3-4 sentence detailed description drawing on your knowledge '
                    "of this specific product — mention key specs, what it's known for, why "
                    'a buyer would want it. Written for an auction listing.>", '
                    '"estimated_value": <current used street price in USD as a number, no symbols>}\n'
                    "3. If the item is too vague to identify, return:\n"
                    '   {"questions": ["<short clarifying question>", ...]} (max 2 questions)\n'
                    "Never return both category and questions. Never return markdown or code fences."
                ),
            },
            {"role": "user", "content": f"Item title: {title}"},
        ],
        max_completion_tokens=400,
    )

    raw = (response.choices[0].message.content or "").strip()
    cleaned = raw.strip("`").strip()
    if cleaned.startswith("json"):
        cleaned = cleaned[4:].strip()
    try:
        parsed = json.loads(cleaned)
        return CategorySuggestion(
            category=parsed.get("category"),
            questions=parsed.get("questions"),
            description=parsed.get("description"),
            title=parsed.get("title"),
            estimated_value=parsed.get("estimated_value"),
        )
    except json.JSONDecodeError:
        return CategorySuggestion(questions=["What type of item is this?"])


@router.post("/{item_id}/generate-description", response_model=DescriptionResponse)
def generate_description(item_id: str, db: Session = Depends(get_db), _: bool = Depends(require_admin)):
    item = db.query(Item).filter(Item.id == item_id).first()
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    if not item.photos:
        raise HTTPException(status_code=400, detail="Item has no photos to analyze")

    # Sample at most 4 photos evenly — identifying an item doesn't need every
    # shot. The local model charges a minimum of 1024 prompt tokens per image
    # (runner flag --image-min-tokens), so each extra photo costs ~1024 tokens
    # (~4s of prompt evaluation) regardless of its resolution.
    MAX_PHOTOS = 4
    MAX_THUMB_PX = 512
    all_photos = list(item.photos)
    if len(all_photos) > MAX_PHOTOS:
        step = len(all_photos) / MAX_PHOTOS
        photos = [all_photos[int(i * step)] for i in range(MAX_PHOTOS)]
    else:
        photos = all_photos

    images = []
    for photo in photos:
        # Read bytes from DB (BYTEA column)
        if photo.data is None:
            continue
        data = bytes(photo.data)

        # Resize to keep payload small
        try:
            from PIL import Image as PILImage
            img = PILImage.open(io.BytesIO(data))
            img.thumbnail((MAX_THUMB_PX, MAX_THUMB_PX), PILImage.LANCZOS)
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=80)
            data = buf.getvalue()
            mime = "image/jpeg"
        except Exception:
            mime = (photo.mime_type or "image/jpeg").lower()

        b64 = base64.b64encode(data).decode("utf-8")
        images.append(f"data:{mime};base64,{b64}")

    if not images:
        raise HTTPException(status_code=400, detail="Item has no photos to analyze")

    from openai import OpenAI  # noqa: F401 (imported via get_ai_settings)

    client, model = get_ai_settings()

    # Start the live web price lookup now (parallel with the vision model) so
    # it costs no extra wall-clock time. Uses the existing item title when we
    # have one; otherwise we'll search with the model's title afterwards.
    lookup: dict | None = None
    lookup_error: list[Exception] = []

    def _run_lookup():
        nonlocal lookup
        try:
            lookup = _lookup_item_value(item.title or "", item.description or "")
        except Exception as exc:  # never fail generation because of lookup
            lookup_error.append(exc)

    lookup_thread = None
    if (item.title or "").strip():
        lookup_thread = threading.Thread(target=_run_lookup, daemon=True)
        lookup_thread.start()

    content = [
        {
            "type": "text",
            "text": (
                "You are helping sell secondhand items. Analyze the photos and return "
                "ONLY valid JSON with keys: title (5-8 word concise title), description "
                "(2-3 sentence detailed description good for auction listings), condition "
                "(one of: New, Like New, Excellent, Good, Fair, Poor), category (one of: Photography Gear, "
                "Bikes, Arts & Crafts / Hobbies, Technology, General), estimated_value "
                "(a cautious estimated used-market resale/street value in USD as a number, "
                "or null if the item cannot be identified confidently). Do not invent a "
                "precise model or imply this is a live web lookup; base the estimate on "
                "the visible item, identifiable model/condition, and general market knowledge."
            ),
        }
    ]
    for img_url in images:
        content.append({"type": "image_url", "image_url": {"url": img_url}})

    response = chat_completion(
        client,
        model,
        messages=[
            {"role": "system", "content": "You are a helpful assistant that generates item listings."},
            {"role": "user", "content": content},
        ],
        max_completion_tokens=800,
    )
    raw = response.choices[0].message.content or ""
    # Strip markdown code fences if present
    cleaned = raw.strip()
    if cleaned.startswith("```json"):
        cleaned = cleaned[7:]
    if cleaned.startswith("```"):
        cleaned = cleaned[3:]
    if cleaned.endswith("```"):
        cleaned = cleaned[:-3]
    cleaned = cleaned.strip()

    try:
        parsed = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=500,
            detail=f"OpenAI response was not valid JSON: {exc}. Raw: {raw[:200]}",
        )

    # If we couldn't start the lookup earlier (no title yet), do it now with
    # the model's generated title — still bounded by a short timeout.
    if lookup_thread is None:
        _run_lookup()
    else:
        lookup_thread.join(timeout=15)
        if lookup_thread.is_alive():
            lookup = None  # don't wait forever; fall back to the model estimate

    model_value = parsed.get("estimated_value")
    if lookup and lookup.get("value") is not None:
        # Live web prices win over the model's offline guess.
        estimated = lookup["value"]
        n = lookup["count"]
        sites = ", ".join(dict.fromkeys(lookup["sources"]))[:120]
        value_source = f"Live web lookup: median of {n} listing prices" + (
            f" ({sites})" if sites else ""
        )
    else:
        estimated = model_value
        value_source = (
            "AI model estimate (no live prices found)" if model_value is not None else None
        )

    return DescriptionResponse(
        title=parsed.get("title", ""),
        description=parsed.get("description", ""),
        condition=parsed.get("condition", ""),
        category=parsed.get("category", ""),
        estimated_value=estimated,
        value_source=value_source,
    )

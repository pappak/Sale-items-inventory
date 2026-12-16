import base64
import io
import json
import os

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
        return client.chat.completions.create(model=model, messages=messages, **kwargs)
    except Exception as exc:
        raise ai_unavailable(exc)


class DescriptionResponse(BaseModel):
    title: str
    description: str
    condition: str
    category: str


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

    # Sample at most 6 photos evenly — identifying an item doesn't need every
    # shot, and fewer/smaller images dramatically cuts local-model latency.
    MAX_PHOTOS = 6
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

    content = [
        {
            "type": "text",
            "text": (
                "You are helping sell secondhand items. Analyze the photos and return "
                "ONLY valid JSON with keys: title (5-8 word concise title), description "
                "(2-3 sentence detailed description good for auction listings), condition "
                "(one of: New, Like New, Excellent, Good, Fair, Poor), category (one of: Photography Gear, "
                "Bikes, Arts & Crafts / Hobbies, Technology, General)"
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

    return DescriptionResponse(
        title=parsed.get("title", ""),
        description=parsed.get("description", ""),
        condition=parsed.get("condition", ""),
        category=parsed.get("category", ""),
    )

"""
Photo editing endpoints:
  PUT  /api/photos/{id}          – replace bytes (after client-side rotate/flip)
  POST /api/photos/{id}/describe – GPT-4o vision → 1-2 sentence description
"""
import base64
import os
import logging

from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Response
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.models.models import ItemPhoto
from backend.app.routers.auth import require_admin
from backend.app.routers.photos import INLINE_SAFE_MIME, MAX_UPLOAD_BYTES, strip_exif

log = logging.getLogger(__name__)
router = APIRouter(tags=["photo-edit"])


@router.put("/photos/{photo_id}")
async def replace_photo(
    photo_id: str,
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
    _: bool = Depends(require_admin),
):
    """Replace photo bytes in-place (used after client-side rotate/flip/crop)."""
    contents = await file.read(MAX_UPLOAD_BYTES + 1)
    if not contents:
        raise HTTPException(400, "Empty file")
    if len(contents) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "File too large")

    photo = db.query(ItemPhoto).filter(ItemPhoto.id == photo_id).first()
    if not photo:
        raise HTTPException(404, "Photo not found")

    mime = (file.content_type or photo.mime_type or "image/jpeg").lower()
    photo.data = strip_exif(contents, mime)
    photo.mime_type = mime
    db.commit()
    return {"ok": True, "id": photo_id, "mime": mime}


@router.post("/photos/{photo_id}/describe")
def describe_photo(
    photo_id: str,
    db: Session = Depends(get_db),
    _: bool = Depends(require_admin),
):
    """Use GPT-4o vision to generate a short sale-listing description of the photo."""
    photo = db.query(ItemPhoto).filter(ItemPhoto.id == photo_id).first()
    if not photo or photo.data is None:
        raise HTTPException(404, "Photo not found")

    mime = (photo.mime_type or "image/jpeg").lower()
    # Normalise HEIC → jpeg for vision API (most vision models don't accept HEIC)
    if "heic" in mime or "heif" in mime:
        try:
            import pillow_heif
            from PIL import Image
            import io
            pillow_heif.register_heif_opener()
            img = Image.open(io.BytesIO(bytes(photo.data)))
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=88)
            data_bytes = buf.getvalue()
            mime = "image/jpeg"
        except Exception:
            data_bytes = bytes(photo.data)
    else:
        data_bytes = bytes(photo.data)

    b64 = base64.b64encode(data_bytes).decode()
    image_url = f"data:{mime};base64,{b64}"

    from openai import OpenAI
    client = OpenAI(
        api_key=os.environ.get("OPENAI_WORKSHOP_API_KEY"),
        base_url=os.environ.get("OPENAI_WORKSHOP_BASE_URL"),
    )

    response = client.chat.completions.create(
        model="gpt-5.4-mini",
        messages=[
            {
                "role": "user",
                "content": [
                    {
                        "type": "image_url",
                        "image_url": {"url": image_url, "detail": "low"},
                    },
                    {
                        "type": "text",
                        "text": (
                            "Write a 1–2 sentence description of this item for a secondhand sale listing. "
                            "Be specific about what the item is, its condition as visible, and any notable features. "
                            "Do not mention the background or surroundings. Plain text only, no markdown."
                        ),
                    },
                ],
            }
        ],
        max_completion_tokens=150,
    )

    description = (response.choices[0].message.content or "").strip()
    return {"description": description}

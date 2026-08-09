"""
Synology NAS integration — browse Synology Photos and import to inventory.

Auth: SYNO.API.Auth → SID cached in memory for 25 min.
Browse: SYNO.Foto.Browse.Album + SYNO.Foto.Browse.Item
Thumbnails: SYNO.Foto.Thumbnail (proxied to avoid CORS)
Import: download full photo, save bytes to item_photos DB
"""
import os
import time
import logging
import httpx

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

from backend.app.database import get_db
from backend.app.models.models import Item, ItemPhoto
from backend.app.routers.auth import require_admin

log = logging.getLogger(__name__)
router = APIRouter(prefix="/synology", tags=["synology"])

# ── session cache ───────────────────────────────────────────────
_sid: str | None = None
_sid_expires: float = 0.0
SID_TTL = 25 * 60  # 25 minutes

_resolved_nas_url: str | None = None  # cached after first QuickConnect resolution


def _nas_url() -> str:
    global _resolved_nas_url
    if _resolved_nas_url:
        return _resolved_nas_url

    url = os.environ.get("NAS_URL", "").rstrip("/")
    if not url:
        raise HTTPException(503, "NAS_URL not configured")

    # QuickConnect relay URLs don't work server-to-server — resolve to direct URL once
    if "quickconnect.to" in url and "direct.quickconnect.to" not in url:
        import re
        m = re.search(r"quickconnect\.to/([^/?#]+)", url)
        server_id = m.group(1) if m else url.split("//")[-1].split(".")[0]
        try:
            resp = httpx.post(
                "https://global.quickconnect.to/Serv.php",
                json={"version": "1", "command": "get_server_info",
                      "stop_when_error": False, "stop_when_success": False,
                      "id": "dsm_portal_https", "serverID": server_id, "is_gofile": False},
                timeout=10,
                verify=False,
            )
            info = resp.json()
            ddns = info.get("server", {}).get("ddns")
            port = info.get("service", {}).get("ext_port", 5001)
            if ddns and ddns != "NULL":
                _resolved_nas_url = f"https://{ddns}:{port}"
                log.info(f"QuickConnect resolved to {_resolved_nas_url}")
                return _resolved_nas_url
            ext_ip = info.get("server", {}).get("external", {}).get("ip")
            if ext_ip:
                _resolved_nas_url = f"https://{ext_ip}:{port}"
                log.info(f"QuickConnect resolved to {_resolved_nas_url}")
                return _resolved_nas_url
        except Exception as e:
            log.warning(f"QuickConnect resolve failed: {e}")
        raise HTTPException(503, "Could not resolve QuickConnect to a direct URL — set NAS_URL to your DDNS or external IP:port")

    _resolved_nas_url = url
    return url


def _nas_api_url() -> str:
    return f"{_nas_url()}/webapi/entry.cgi"


async def _get_sid() -> str:
    global _sid, _sid_expires
    if _sid and time.time() < _sid_expires:
        return _sid

    username = os.environ.get("NAS_USERNAME", "")
    password = os.environ.get("NAS_PASSWORD", "")
    if not username or not password:
        raise HTTPException(503, "NAS_USERNAME / NAS_PASSWORD not configured")

    api_url = _nas_api_url()  # may raise HTTPException — let it propagate
    try:
        async with httpx.AsyncClient(verify=False, timeout=15) as client:
            resp = await client.get(
                api_url,
                params={
                    "api": "SYNO.API.Auth",
                    "version": "7",
                    "method": "login",
                    "account": username,
                    "passwd": password,
                    "session": "Catalogia",
                    "format": "sid",
                },
            )
        data = resp.json()
    except httpx.ConnectError:
        raise HTTPException(503, "Cannot reach NAS — check NAS_URL and network access")
    except httpx.TimeoutException:
        raise HTTPException(504, "NAS connection timed out")
    except Exception as e:
        raise HTTPException(502, f"NAS auth request failed: {e}")

    if not data.get("success"):
        raise HTTPException(502, f"NAS auth failed: {data.get('error')}")
    _sid = data["data"]["sid"]
    _sid_expires = time.time() + SID_TTL
    return _sid


async def _nas_get(params: dict) -> dict:
    sid = await _get_sid()
    params["_sid"] = sid
    try:
        async with httpx.AsyncClient(verify=False, timeout=20) as client:
            resp = await client.get(_nas_api_url(), params=params)
        data = resp.json()
    except httpx.ConnectError:
        raise HTTPException(503, "Cannot reach NAS — check NAS_URL and network access")
    except httpx.TimeoutException:
        raise HTTPException(504, "NAS connection timed out")
    except Exception as e:
        raise HTTPException(502, f"NAS request failed: {e}")

    if not data.get("success"):
        # SID may have expired — invalidate and retry once
        global _sid
        _sid = None
        sid = await _get_sid()
        params["_sid"] = sid
        try:
            async with httpx.AsyncClient(verify=False, timeout=20) as client:
                resp = await client.get(_nas_api_url(), params=params)
            data = resp.json()
        except Exception as e:
            raise HTTPException(502, f"NAS request failed on retry: {e}")
        if not data.get("success"):
            raise HTTPException(502, f"NAS API error: {data.get('error')}")
    return data


# ── models ──────────────────────────────────────────────────────

class NASAlbum(BaseModel):
    id: int
    name: str
    item_count: int


class NASPhoto(BaseModel):
    id: int
    filename: str
    filesize: int
    time: int          # unix timestamp
    thumbnail_url: str  # relative: /api/synology/thumbnail/{id}/{cache_key}


class ImportRequest(BaseModel):
    photo_ids: list[int]
    item_id: str


# ── endpoints ───────────────────────────────────────────────────

@router.get("/status")
async def nas_status():
    """Quick connectivity check — returns NAS info."""
    try:
        sid = await _get_sid()
        return {"connected": True, "sid_preview": sid[:8] + "..."}
    except Exception as e:
        return {"connected": False, "error": str(e)}


@router.get("/albums")
async def list_albums(_: bool = Depends(require_admin)):
    data = await _nas_get({
        "api": "SYNO.Foto.Browse.Album",
        "version": "5",
        "method": "list",
        "offset": 0,
        "limit": 100,
    })
    albums = []
    for a in data.get("data", {}).get("list", []):
        albums.append(NASAlbum(
            id=a["id"],
            name=a.get("name", "Untitled"),
            item_count=a.get("item_count", 0),
        ))
    return albums


@router.get("/photos")
async def browse_photos(
    album_id: int | None = None,
    offset: int = 0,
    limit: int = 50,
    _: bool = Depends(require_admin),
):
    """Browse personal space (no album_id) or a specific album."""
    if album_id:
        params = {
            "api": "SYNO.Foto.Browse.Item",
            "version": "7",
            "method": "list",
            "album_id": album_id,
            "offset": offset,
            "limit": limit,
            "type": "photo",
        }
    else:
        params = {
            "api": "SYNO.Foto.Browse.Item",
            "version": "7",
            "method": "list",
            "folder_id": 0,
            "offset": offset,
            "limit": limit,
            "type": "photo",
        }

    data = await _nas_get(params)
    photos = []
    for p in data.get("data", {}).get("list", []):
        cache_key = p.get("additional", {}).get("thumbnail", {}).get("cache_key", "")
        photos.append(NASPhoto(
            id=p["id"],
            filename=p.get("filename", "photo.jpg"),
            filesize=p.get("filesize", 0),
            time=p.get("time", 0),
            thumbnail_url=f"/api/synology/thumbnail/{p['id']}/{cache_key}",
        ))
    return {
        "photos": photos,
        "total": data.get("data", {}).get("total", 0),
        "offset": offset,
    }


@router.get("/thumbnail/{photo_id}/{cache_key}")
async def proxy_thumbnail(photo_id: int, cache_key: str):
    """Proxy NAS thumbnail to avoid CORS."""
    sid = await _get_sid()
    async with httpx.AsyncClient(verify=False, timeout=15) as client:
        resp = await client.get(
            _nas_api_url(),
            params={
                "api": "SYNO.Foto.Thumbnail",
                "version": "2",
                "method": "get",
                "id": photo_id,
                "cache_key": cache_key,
                "size": "sm",
                "type": "unit",
                "_sid": sid,
            },
        )
    content_type = resp.headers.get("content-type", "image/jpeg")
    return Response(
        content=resp.content,
        media_type=content_type,
        headers={"Cache-Control": "public, max-age=3600"},
    )


@router.post("/import")
async def import_photos(
    body: ImportRequest,
    db: Session = Depends(get_db),
    _: bool = Depends(require_admin),
):
    """Download selected NAS photos and save to item_photos DB."""
    item = db.query(Item).filter(Item.id == body.item_id).first()
    if not item:
        raise HTTPException(404, "Item not found")

    sid = await _get_sid()
    existing_count = db.query(ItemPhoto).filter(ItemPhoto.item_id == body.item_id).count()

    imported = []
    errors = []

    for idx, photo_id in enumerate(body.photo_ids):
        try:
            # Fetch photo metadata to get filename
            meta = await _nas_get({
                "api": "SYNO.Foto.Browse.Item",
                "version": "7",
                "method": "get",
                "id": photo_id,
                "type": "photo",
            })
            photo_meta = meta.get("data", {}).get("item", {})
            filename = photo_meta.get("filename", f"photo_{photo_id}.jpg")

            # Download the full photo
            async with httpx.AsyncClient(verify=False, timeout=60) as client:
                dl_resp = await client.get(
                    _nas_api_url(),
                    params={
                        "api": "SYNO.Foto.Download",
                        "version": "2",
                        "method": "get",
                        "unit_id": f"[{photo_id}]",
                        "_sid": sid,
                    },
                )

            if dl_resp.status_code != 200 or len(dl_resp.content) < 100:
                errors.append({"id": photo_id, "error": "Download failed or empty"})
                continue

            content_type = dl_resp.headers.get("content-type", "image/jpeg").split(";")[0].lower()
            # Infer MIME from filename if needed
            if "octet-stream" in content_type:
                ext = filename.rsplit(".", 1)[-1].lower()
                mime_map = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png",
                            "webp": "image/webp", "heic": "image/heic", "gif": "image/gif"}
                content_type = mime_map.get(ext, "image/jpeg")

            photo = ItemPhoto(
                item_id=body.item_id,
                filename=filename,
                url="",
                sort_order=existing_count + idx,
                data=dl_resp.content,
                mime_type=content_type,
            )
            db.add(photo)
            db.flush()
            photo.url = f"/api/photos/{photo.id}"
            imported.append({"id": str(photo.id), "filename": filename})

        except Exception as e:
            log.error(f"Import error for photo {photo_id}: {e}")
            errors.append({"id": photo_id, "error": str(e)})

    db.commit()
    return {"imported": imported, "errors": errors}

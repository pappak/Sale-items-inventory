import os
from contextlib import asynccontextmanager

from dotenv import load_dotenv

load_dotenv()  # load project .env (e.g. *_DATABASE_URL) before app modules read it

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from backend.app.routers import items, photos, ai, share, export, auth, synology, photo_edit

# Resolve absolute paths relative to this file so they work regardless of cwd
BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FRONTEND_DIST = os.path.join(BASE_DIR, "frontend", "dist")


def init_db():
    try:
        from backend.app.database import get_engine, Base
        from backend.app.models import models  # noqa: ensure models are registered
        engine = get_engine()
        Base.metadata.create_all(bind=engine)
        # Add bytea columns if upgrading from filesystem-based storage
        from sqlalchemy import text
        with engine.begin() as conn:
            conn.execute(text(
                "ALTER TABLE item_photos "
                "ADD COLUMN IF NOT EXISTS data BYTEA, "
                "ADD COLUMN IF NOT EXISTS mime_type TEXT NOT NULL DEFAULT 'application/octet-stream'"
            ))
    except Exception as e:
        import logging
        logging.getLogger(__name__).warning(f"DB init skipped: {e}")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


def create_app() -> FastAPI:
    app = FastAPI(title="Inventory Listing Generator", lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # API routers
    app.include_router(items.router, prefix="/api")
    app.include_router(photos.router, prefix="/api")
    app.include_router(photos.make_photo_router(), prefix="/api")
    app.include_router(photo_edit.router, prefix="/api")
    app.include_router(synology.router, prefix="/api")
    app.include_router(ai.router, prefix="/api")
    app.include_router(share.router, prefix="/api")
    app.include_router(export.router, prefix="/api")
    app.include_router(auth.router, prefix="/api")
    app.include_router(share.public_router)

    @app.get("/api/health")
    def health():
        import os
        from sqlalchemy import text
        status = {"status": "ok", "db": None, "error": None}
        try:
            from backend.app.database import get_engine
            with get_engine().connect() as conn:
                conn.execute(text("SELECT 1"))
            status["db"] = "connected"
        except Exception as e:
            status["db"] = "failed"
            status["error"] = str(e)
            status["status"] = "degraded"
        return status

    # React frontend SPA fallback — serve static assets, but let /api/* routes win.
    # Using a catch-all GET route instead of StaticFiles("/") prevents StaticFiles
    # from intercepting PUT/POST to /api/* paths (405) when dist/ exists.
    if os.path.isdir(FRONTEND_DIST):
        app.mount("/assets", StaticFiles(directory=os.path.join(FRONTEND_DIST, "assets")), name="assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        async def spa_fallback(full_path: str, request: Request):
            # Serve exact file if it exists (favicon, logo, etc.), else index.html
            candidate = os.path.join(FRONTEND_DIST, full_path)
            if full_path and os.path.isfile(candidate):
                return FileResponse(candidate)
            return FileResponse(os.path.join(FRONTEND_DIST, "index.html"))

    return app


app = create_app()

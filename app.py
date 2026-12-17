"""Vercel entrypoint. It is the same FastAPI app that `uvicorn backend.api:app` runs locally."""
from backend.api import app

__all__ = ["app"]

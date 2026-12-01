"""Where crowd data (reports, venues) is read and written.

Locally: services/route/data/. On Vercel the deployment filesystem is read-only, so the
bundled demo data is copied once into /tmp per instance and written there. (Production
would use a database; for the hackathon demo, per-instance state is acceptable.)
"""
from __future__ import annotations

import os
import shutil
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parents[1] / "data"


def store_path(name: str) -> Path:
    bundled = DATA_DIR / name
    if not os.environ.get("VERCEL"):
        return bundled
    tmp = Path("/tmp/baseera") / name
    if not tmp.exists():
        tmp.parent.mkdir(parents=True, exist_ok=True)
        if bundled.exists():
            shutil.copyfile(bundled, tmp)
    return tmp

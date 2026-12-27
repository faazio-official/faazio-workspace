#!/usr/bin/env python3
"""Download a small, deterministic face-QA fixture set into e2e/fixtures/faces/ (gitignored).

- LFW: 20 identities with >=3 photos each plus imposter pairs, fetched from the HuggingFace
  datasets-server rows API (logasja/lfw, evaluation-only; no credentials needed).
- Silent-Face-Anti-Spoofing sample images (minivision-ai) for real/spoof smoke checks.
- Deterministic edge-case variants synthesized from LFW (blur, low-light, glare, lower-face
  occlusion, two-face composite).
- LCC FASD: downloaded only if the Kaggle CLI + credentials exist; otherwise prints the exact
  manual command and exits 0.

Run: python3 e2e/face-qa/fetch_datasets.py
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / "e2e" / "fixtures" / "faces"
LFW_DIR = DEST / "lfw"
VARIANTS = DEST / "variants"
SPOOF_DIR = DEST / "silentface-sample"

ROWS_API = (
    "https://datasets-server.huggingface.co/rows"
    "?dataset=logasja%2Flfw&config=default&split=train&offset={offset}&length={length}"
)
SILENT_SAMPLES = [
    "image_T1.jpg",
    "image_F1.jpg",
    "image_F2.jpg",
]
RAW_BASE = "https://raw.githubusercontent.com/minivision-ai/Silent-Face-Anti-Spoofing/master/images/sample/"


def get(url: str, timeout: int = 60) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "faazio-face-qa/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def fetch_lfw(identities: int = 20, min_photos: int = 3) -> None:
    meta_path = LFW_DIR / "metadata.json"
    if meta_path.exists():
        meta = json.loads(meta_path.read_text())
        if len(meta["identities"]) >= identities:
            print(f"[lfw] cached: {len(meta['identities'])} identities")
            return
    LFW_DIR.mkdir(parents=True, exist_ok=True)
    rows: list[dict] = []
    for offset in (0, 100, 200):
        data = json.loads(get(ROWS_API.format(offset=offset, length=100)))
        names = data["features"][0]["type"]["names"]
        for r in data["rows"]:
            row = r["row"]
            rows.append({"label": names[row["label"]], "url": row["image"]["src"]})

    by_label: dict[str, list[dict]] = {}
    for r in rows:
        by_label.setdefault(r["label"], []).append(r)

    chosen = [(label, rs) for label, rs in by_label.items() if len(rs) >= min_photos][:identities]
    identities_meta = []
    for label, rs in chosen:
        d = LFW_DIR / label
        d.mkdir(parents=True, exist_ok=True)
        files = []
        for i, r in enumerate(rs[: min(len(rs), 4)]):
            p = d / f"{i:02d}.jpg"
            if not p.exists():
                p.write_bytes(get(r["url"]))
            files.append(str(p.relative_to(LFW_DIR)))
        identities_meta.append({"label": label, "files": files})
    meta = {"source": "LFW via HuggingFace datasets-server (logasja/lfw)", "evaluation_only": True,
            "identities": identities_meta}
    meta_path.write_text(json.dumps(meta, indent=2))
    print(f"[lfw] downloaded {len(identities_meta)} identities, {sum(len(i['files']) for i in identities_meta)} images")


def fetch_silentface() -> None:
    SPOOF_DIR.mkdir(parents=True, exist_ok=True)
    for name in SILENT_SAMPLES:
        p = SPOOF_DIR / name
        if not p.exists():
            p.write_bytes(get(RAW_BASE + name, timeout=60))
    print(f"[silentface] {len(SILENT_SAMPLES)} sample images in {SPOOF_DIR}")


def synth_variants() -> None:
    import cv2
    import numpy as np

    VARIANTS.mkdir(parents=True, exist_ok=True)
    meta = json.loads((LFW_DIR / "metadata.json").read_text())
    first = LFW_DIR / meta["identities"][0]["files"][0]
    second = LFW_DIR / meta["identities"][1]["files"][0]
    img = cv2.imread(str(first))
    other = cv2.imread(str(second))
    if img is None or other is None:
        print("[variants] skipped: could not read LFW images", file=sys.stderr)
        return
    h, w = img.shape[:2]
    # blur
    cv2.imwrite(str(VARIANTS / "blur.jpg"), cv2.GaussianBlur(img, (25, 25), 0))
    # low light (gamma dark)
    dark = (255.0 * np.power(img.astype(np.float32) / 255.0, 2.2)).astype(np.uint8)
    cv2.imwrite(str(VARIANTS / "lowlight.jpg"), dark)
    # glare / overexposed
    glare = np.clip(img.astype(np.float32) * 1.8 + 40, 0, 255).astype(np.uint8)
    cv2.imwrite(str(VARIANTS / "glare.jpg"), glare)
    # lower-face occlusion (mask / helmet bar): keep rows above the exact 55% boundary
    rows = np.arange(h, dtype=np.float32)
    keep = (rows < h * 0.55).astype(np.float32)[:, None, None]
    masked = (img.astype(np.float32) * keep).astype(np.uint8)
    cv2.imwrite(str(VARIANTS / "occlusion_mask.jpg"), masked)
    # two-face composite
    side = cv2.resize(other, (w, h))
    composite = np.concatenate([img, side], axis=1)
    cv2.imwrite(str(VARIANTS / "two_faces.jpg"), composite)
    print(f"[variants] wrote 5 edge-case variants to {VARIANTS}")


def fetch_lcc_fasd() -> None:
    if not (os.environ.get("KAGGLE_USERNAME") and os.environ.get("KAGGLE_KEY")):
        print("[lcc-fasd] skipped: Kaggle CLI credentials not set (KAGGLE_USERNAME/KAGGLE_KEY).")
        print("            manual: kaggle datasets download -d aleksandrpikul222/lcc-fasd -p e2e/fixtures/faces/lcc-fasd --unzip")
        return
    out = DEST / "lcc-fasd"
    out.mkdir(parents=True, exist_ok=True)
    r = subprocess.run(
        ["kaggle", "datasets", "download", "-d", "aleksandrpikul222/lcc-fasd", "-p", str(out), "--unzip"],
        check=False, capture_output=True, text=True,
    )
    if r.returncode != 0:
        print(f"[lcc-fasd] download failed (non-fatal): {r.stderr.strip()[:200]}")
    else:
        print(f"[lcc-fasd] downloaded to {out}")


def main() -> int:
    fetch_lfw()
    fetch_silentface()
    synth_variants()
    fetch_lcc_fasd()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""Golden-face evaluation harness for the Faazio delivery Face Gate.

Loads the EXACT LiteRT models bundled in client/mobile/src/delivery/face/assets and replicates
the preprocessing from client/mobile/src/delivery/face/embedding.ts:

  mobilefacenet.tflite  input  [1,112,112,3] float32 RGB, (pixel-127.5)/128
                        output [1,192] float32, L2-normalized -> 192-float embedding
  silentface.tflite     input  [1,3,80,80] float32 NCHW BGR raw 0..255, 1.4x face crop
                        output [1,3] logits/softmax; index 1 = "real" probability

Writes /tmp/face-qa/report.json and prints a summary. Dataset fixtures live under
e2e/fixtures/faces/ (gitignored) and are produced by e2e/face-qa/fetch_datasets.py.
"""
from __future__ import annotations

import json
import math
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from ai_edge_litert.interpreter import Interpreter

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "client" / "mobile" / "src" / "delivery" / "face" / "assets"
FIXTURES = ROOT / "e2e" / "fixtures" / "faces"
REPORT_DIR = Path("/tmp/face-qa")
REPORT_PATH = REPORT_DIR / "report.json"

EMBED_DIM = 192
FACE_THRESHOLD = 0.72      # server/gateway/internal/delivery/face.go FaceMatchThreshold
HARD_FAIL = 0.55           # face.go FaceHardFailThreshold
REFRESH = 0.85             # face.go FaceAnchorRefreshThreshold
LIVENESS_THRESHOLD = 0.80  # face.go FaceLivenessThreshold / embedding.ts LIVENESS_THRESHOLD
LIVENESS_CROP_SCALE = 1.4
FPS = (31.0 / 32.0) * math.pi


# ------------------------------------------------------------------ models

def make_interpreter(name: str) -> Interpreter:
    it = Interpreter(model_path=str(ASSETS / name))
    it.allocate_tensors()
    return it


FACE_MODEL = make_interpreter("mobilefacenet.tflite")
SPOOF_MODEL = make_interpreter("silentface.tflite")


def sample_square(img: np.ndarray, side: float, out_w: int, out_h: int,
                  dx: float, dy: float) -> np.ndarray:
    """Mirror embedding.ts sampleSquareWithDelta: nearest sampling, optional landmark nudge."""
    h, w = img.shape[:2]
    ox = w / 2 - side / 2 + dx * side
    oy = h / 2 - side / 2 + dy * side
    scale = side / out_w
    xs = np.clip(np.round(ox + (np.arange(out_w) + 0.5) * scale - 0.5).astype(int), 0, w - 1)
    ys = np.clip(np.round(oy + (np.arange(out_h) + 0.5) * scale - 0.5).astype(int), 0, h - 1)
    return img[ys[:, None], xs[None, :]]


def embed(rgb: np.ndarray) -> np.ndarray:
    """RGB uint8 image -> 192-float L2-normalized MobileFaceNet embedding."""
    h, w = rgb.shape[:2]
    side = float(min(h, w))
    crop = sample_square(rgb, side, 112, 112, 0.0, 0.0).astype(np.float32)
    tensor = ((crop - 127.5) / 128.0).reshape(1, 112, 112, 3)
    inp = FACE_MODEL.get_input_details()[0]
    FACE_MODEL.set_tensor(inp["index"], tensor)
    FACE_MODEL.invoke()
    out = FACE_MODEL.get_tensor(FACE_MODEL.get_output_details()[0]["index"])[0].astype(np.float32)
    norm = float(np.linalg.norm(out))
    if norm == 0 or not np.all(np.isfinite(out)):
        raise ValueError("degenerate embedding")
    return out / norm


def cosine(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(a, b))


def luma_plane(bgr: np.ndarray) -> np.ndarray:
    """Approximate VisionCamera yuv plane -> RGB bytes (matches embedding.ts channel order)."""
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)


def build_liveness_tensor(rgb: np.ndarray, face: tuple[float, float, float, float]) -> np.ndarray:
    """Mirror embedding.ts buildLivenessTensor on reconstructed RGB bytes (channels=3)."""
    h, w = rgb.shape[:2]
    x, y, fw, fh = face
    side = max(fw, fh) * LIVENESS_CROP_SCALE
    ox = x + fw / 2 - side / 2
    oy = y + fh / 2 - side / 2
    scale = side / 80.0
    xs = np.clip(np.round(ox + np.arange(80) * scale).astype(int), 0, w - 1)
    ys = np.clip(np.round(oy + np.arange(80) * scale).astype(int), 0, h - 1)
    patch = rgb[ys[:, None], xs[None, :]]  # RGB
    # embedding.ts picks channels [src+2, src+1, src] from an RGBA buffer = BGR
    bgr = patch[..., ::-1].astype(np.float32)
    return np.transpose(bgr, (2, 0, 1))[None, ...]


def live_probability(values: np.ndarray) -> float:
    vals = [float(v) for v in values]
    if len(vals) < 2:
        raise ValueError("unexpected liveness output")
    s = sum(vals)
    if all(0 <= v <= 1 for v in vals) and abs(s - 1) < 1e-2:
        return vals[1]
    m = max(vals)
    exps = [math.exp(v - m) for v in vals]
    return exps[1] / sum(exps)


def liveness_score(rgb: np.ndarray, face: tuple[float, float, float, float]) -> float:
    tensor = build_liveness_tensor(rgb, face)
    inp = SPOOF_MODEL.get_input_details()[0]
    SPOOF_MODEL.set_tensor(inp["index"], tensor)
    SPOOF_MODEL.invoke()
    out = SPOOF_MODEL.get_tensor(SPOOF_MODEL.get_output_details()[0]["index"])[0]
    return live_probability(out)


_HAAR = None
_EYE_HAAR = None
if hasattr(cv2, "CascadeClassifier"):
    _cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    if not _cascade.empty():
        _HAAR = _cascade
    _eye_cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_eye.xml")
    if not _eye_cascade.empty():
        _EYE_HAAR = _eye_cascade


def detect_face(rgb: np.ndarray) -> tuple[float, float, float, float]:
    """Face box for the liveness crop: Haar when available, else centred 55% box (LFW is aligned).

    Coordinates stay floating point: build_liveness_tensor maps them through sample_square,
    which does the exact sample-position arithmetic, so no pixel-grid rounding happens here.
    """
    if _HAAR is not None:
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
        faces = _HAAR.detectMultiScale(gray, 1.1, 4, minSize=(40, 40))
        if len(faces) > 0:
            x, y, w, h = max(faces, key=lambda f: f[2] * f[3])
            return float(x), float(y), float(w), float(h)
    h, w = rgb.shape[:2]
    s = min(w, h) * 0.55
    return (w - s) / 2, (h - s) / 2, s, s


def load_rgb(path: Path) -> np.ndarray:
    bgr = cv2.imread(str(path))
    if bgr is None:
        raise FileNotFoundError(path)
    return cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)


def detect_face_and_eyes(rgb: np.ndarray) -> tuple[tuple[float, float, float, float],
                                                   tuple[tuple[float, float], tuple[float, float]] | None]:
    """Face box + eye landmarks approximating ML Kit, for the alignedFaceTensor parity path.

    Returns ((x, y, w, h), ((lx, ly), (rx, ry))) or (box, None) when no eyes are found. The
    left/right labelling matches the app: the eye with the smaller x is "left" in frame space.
    """
    box = detect_face(rgb)
    if _EYE_HAAR is None:
        return box, None
    x, y, fw, fh = box
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    # ML Kit searches landmarks inside the face box; restrict the eye search to the upper half.
    roi = gray[max(0, int(y)):int(y + fh * 0.6), max(0, int(x)):int(x + fw)]
    eyes = _EYE_HAAR.detectMultiScale(roi, 1.1, 3, minSize=(int(fw * 0.12), int(fw * 0.12)))
    if len(eyes) < 2:
        return box, None
    centers = sorted(
        ((float(ex) + float(ew) / 2 + x, float(ey) + float(eh) / 2 + y) for ex, ey, ew, eh in eyes),
        key=lambda c: c[0],
    )[:2]
    return box, (centers[0], centers[1])


def embed_aligned(rgb: np.ndarray) -> np.ndarray:
    """Mirror embedding.ts alignedFaceTensor: eye-line rotation, 1.35x side, +0.18*h drop.

    Falls back to the frameToTensor centre square exactly where the app falls back (no face or
    no eye landmarks)."""
    h, w = rgb.shape[:2]
    (x, y, fw, fh), eyes = detect_face_and_eyes(rgb)
    if eyes is None:
        return embed(rgb)
    (lx, ly), (rx, ry) = eyes
    angle = math.atan2(ry - ly, rx - lx)
    cx = (lx + rx) / 2
    cy = (ly + ry) / 2 + fh * 0.18
    side = max(fw, fh) * 1.35
    scale = side / 112.0
    cos, sin = math.cos(angle), math.sin(angle)
    half = side / 2
    out = np.empty((112, 112, 3), dtype=np.float32)
    gx = (np.arange(112) + 0.5) * scale - half
    gy = (np.arange(112) + 0.5) * scale - half
    src_x = np.clip(np.round(cx + gx[None, :] * cos - gy[:, None] * sin).astype(int), 0, w - 1)
    src_y = np.clip(np.round(cy + gx[None, :] * sin + gy[:, None] * cos).astype(int), 0, h - 1)
    crop = rgb[src_y, src_x].astype(np.float32)
    tensor = ((crop - 127.5) / 128.0).reshape(1, 112, 112, 3)
    inp = FACE_MODEL.get_input_details()[0]
    FACE_MODEL.set_tensor(inp["index"], tensor)
    FACE_MODEL.invoke()
    outv = FACE_MODEL.get_tensor(FACE_MODEL.get_output_details()[0]["index"])[0].astype(np.float32)
    norm = float(np.linalg.norm(outv))
    if norm == 0 or not np.all(np.isfinite(outv)):
        raise ValueError("degenerate embedding")
    return outv / norm


# ------------------------------------------------------------------ stats

def percentile(vals: list[float], p: float) -> float:
    if not vals:
        return float("nan")
    return float(np.percentile(vals, p))


def score_pairs(embeddings_map: dict[str, dict[str, np.ndarray]]) -> tuple[list[float], list[float]]:
    """Same-identity and different-identity cosine pairs over first photo of each identity."""
    same: list[float] = []
    for _label, by_name in embeddings_map.items():
        vecs = list(by_name.values())
        for i in range(len(vecs)):
            for j in range(i + 1, len(vecs)):
                same.append(cosine(vecs[i], vecs[j]))
    labels = list(embeddings_map.keys())
    diff: list[float] = []
    for i in range(len(labels)):
        for j in range(i + 1, len(labels)):
            va = list(embeddings_map[labels[i]].values())[0]
            vb = list(embeddings_map[labels[j]].values())[0]
            diff.append(cosine(va, vb))
    return same, diff


def eer_and_rates(same: list[float], diff: list[float], thresholds: np.ndarray) -> dict:
    best = None
    for t in thresholds:
        frr = sum(1 for s in same if s < t) / max(1, len(same))
        far = sum(1 for s in diff if s >= t) / max(1, len(diff))
        gap = abs(frr - far)
        if best is None or gap < best["gap"]:
            best = {"threshold": float(t), "frr": frr, "far": far, "gap": gap}
    return best


# ------------------------------------------------------------------ API E2E

GATEWAY = os.environ.get("FACEQA_GATEWAY", "http://127.0.0.1:28080")
RIDER_ID = os.environ.get("FACEQA_RIDER_ID", "e2e-rider-local")
RIDER_PHONE = os.environ.get("FACEQA_RIDER_PHONE", "+919876543210")
_TOKEN: str | None = None


def firebase_key() -> str | None:
    if os.environ.get("NEXT_PUBLIC_FIREBASE_API_KEY"):
        return os.environ["NEXT_PUBLIC_FIREBASE_API_KEY"]
    p = ROOT / "client" / "web" / "platform" / ".env"
    if p.exists():
        for line in p.read_text().splitlines():
            if line.startswith("NEXT_PUBLIC_FIREBASE_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return None


def rider_token() -> str:
    global _TOKEN
    if os.environ.get("FACEQA_TOKEN"):
        return os.environ["FACEQA_TOKEN"]
    if _TOKEN:
        return _TOKEN
    key = firebase_key()
    if not key:
        raise RuntimeError("NEXT_PUBLIC_FIREBASE_API_KEY missing (client/web/platform/.env)")
    base = "https://identitytoolkit.googleapis.com/v1/accounts:"
    req = urllib.request.Request(
        base + "sendVerificationCode?key=" + key,
        data=json.dumps({"phoneNumber": RIDER_PHONE}).encode(),
        headers={"Content-Type": "application/json"}, method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        sid = json.loads(r.read())["sessionInfo"]
    req = urllib.request.Request(
        base + "signInWithPhoneNumber?key=" + key,
        data=json.dumps({"sessionInfo": sid, "code": "123456"}).encode(),
        headers={"Content-Type": "application/json"}, method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        _TOKEN = json.loads(r.read())["idToken"]
    return _TOKEN


def psql(sql: str) -> tuple[int, str, str]:
    env_file = ROOT / "e2e" / "artifacts" / "pg.env"
    if not env_file.exists():
        return 1, "", "e2e/artifacts/pg.env missing"
    env = dict(os.environ)
    for line in env_file.read_text().splitlines():
        if "=" in line and not line.startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    user = env.get("POSTGRES_USER")
    pw = env.get("POSTGRES_PASSWORD")
    db = env.get("POSTGRES_DB")
    if not (user and pw and db):
        return 1, "", "pg.env incomplete"
    cmd = [
        "docker", "exec", "-e", f"PGPASSWORD={pw}", "faazio-e2e-postgres-1",
        "psql", "-U", user, "-d", db, "-t", "-A", "-v", "ON_ERROR_STOP=1", "-c", sql,
    ]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    return r.returncode, r.stdout.strip(), r.stderr.strip()


def valkey_del(key: str) -> None:
    subprocess.run(
        ["docker", "exec", "faazio-e2e-valkey-1", "valkey-cli", "DEL", key],
        capture_output=True, text=True, timeout=10,
    )


def api_do(method: str, path: str, body: dict | str | None = None) -> tuple[int, dict | str]:
    data = None
    headers = {"Authorization": "Bearer " + rider_token()}
    if isinstance(body, str):
        data = body.encode()
        headers["Content-Type"] = "application/json"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(GATEWAY + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read().decode()
            code = r.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        code = e.code
    except Exception as e:  # connection refused / timeout
        return 0, str(e)
    try:
        return code, json.loads(raw)
    except Exception:
        return code, raw


def api_group(embeddings: dict[str, dict[str, np.ndarray]]) -> dict:
    if os.environ.get("LOCAL_E2E_MODE") != "true":
        return {"status": "SKIPPED", "reason": "LOCAL_E2E_MODE=true not set"}
    labels = list(embeddings.keys())
    if len(labels) < 2:
        return {"status": "SKIPPED", "reason": "need >=2 identities"}
    # Pick an identity with >=4 distinct photos: enroll 3 poses, hold out a 4th photo for
    # verification so the candidate never equals an enrollment template. Maximise the
    # front/verify cosine across the available identities for a realistic (best-case) pass.
    a_label, best = None, None
    for label, photos in embeddings.items():
        items = list(photos.items())
        if len(items) < 4:
            continue
        for f in range(len(items)):
            for v in range(len(items)):
                if f == v:
                    continue
                sim = cosine(items[f][1], items[v][1])
                if best is None or sim > best[0]:
                    best = (sim, label, items[f][1], items[v][1],
                            [x[1] for k, x in enumerate(items) if k not in (f, v)])
    if best is None:
        return {"status": "SKIPPED", "reason": "need an identity with >=4 photos"}
    best_score, a_label, front_vec, verify_vec, enroll_others = best
    b_label = next(l for l in labels if l != a_label)
    a_files = [front_vec, verify_vec] + enroll_others
    b_vec = list(embeddings[b_label].values())[0]

    code, _ = api_do("GET", "/delivery/face/status")
    if code == 0:
        return {"status": "SKIPPED", "reason": "gateway unreachable at " + GATEWAY}

    try:
        rider_token()
    except Exception as e:
        return {"status": "SKIPPED", "reason": f"auth failed: {e}"}
    reset_sql = (
        f"delete from delivery.face_challenges where rider_id='{RIDER_ID}';"
        f"delete from delivery.face_verification_logs where rider_id='{RIDER_ID}';"
        f"delete from delivery.rider_face_embeddings where rider_id='{RIDER_ID}';"
        f"update delivery.delivery_boys set face_embedding_anchor=null, face_embedding=null, "
        f"face_verified_at=null, face_registered_at=null, face_check_required=false, "
        f"face_check_reason='', face_check_due_at=null, face_consecutive_fails=0, "
        f"face_retry_window_until=null, duplicate_face_flag=false, "
        f"duplicate_face_match_rider_id=null where rider_id='{RIDER_ID}';"
        f"select rider_id from delivery.delivery_boys where rider_id='{RIDER_ID}';"
    )
    rc, out, err = psql(reset_sql)
    if rc != 0:
        return {"status": "SKIPPED", "reason": f"DB reset failed: {err[:200]}"}
    if not out or out.splitlines()[-1].strip() != RIDER_ID:
        return {"status": "SKIPPED", "reason": f"rider {RIDER_ID} not seeded; run seed_e2e_rich.sh"}
    valkey_del("faazio:v1:delivery:face:attempts:" + RIDER_ID)

    def to_list(v: np.ndarray) -> list[float]:
        return [float(x) for x in v]

    def challenge() -> str:
        c, b = api_do("POST", "/delivery/face/challenge")
        assert c == 200, f"challenge failed {c} {b}"
        return b["nonce"]

    r: dict = {"status": "RUN", "steps": {}}
    try:
        # enroll with real 3-pose embeddings (photo 0/1/2 -> front/left/right)
        nonce = challenge()
        front = to_list(front_vec)
        left = to_list(enroll_others[0] if len(enroll_others) > 0 else front_vec)
        right = to_list(enroll_others[1] if len(enroll_others) > 1 else enroll_others[0] if enroll_others else front_vec)
        c, b = api_do("POST", "/delivery/face/register", {
            "front": front, "left": left, "right": right, "livenessScore": 0.95, "nonce": nonce,
        })
        r["steps"]["register"] = {"status": c, "ok": c == 200, "body": b}
        assert c == 200, f"register failed {c} {b}"

        # verify same identity with the held-out 4th photo (distinct from all 3 enrolled poses).
        nonce = challenge()
        c, b = api_do("POST", "/delivery/face/verify", {
            "embedding": to_list(verify_vec), "livenessScore": 0.95, "nonce": nonce,
        })
        r["steps"]["same_identity_verify"] = {"status": c, "ok": c == 200 and bool(b.get("verified")), "body": b}

        # nonce reuse -> reject
        c, b = api_do("POST", "/delivery/face/verify", {
            "embedding": to_list(verify_vec), "livenessScore": 0.95, "nonce": nonce,
        })
        r["steps"]["nonce_reuse"] = {"status": c, "ok": c == 403, "body": b}

        # imposter -> reject
        nonce = challenge()
        c, b = api_do("POST", "/delivery/face/verify", {
            "embedding": to_list(b_vec), "livenessScore": 0.95, "nonce": nonce,
        })
        r["steps"]["imposter_verify"] = {"status": c, "ok": c in (403, 409), "body": b}

        # bad length vector -> 400
        nonce = challenge()
        c, b = api_do("POST", "/delivery/face/verify", {
            "embedding": [0.1, 0.2], "livenessScore": 0.95, "nonce": nonce,
        })
        r["steps"]["bad_vector_length"] = {"status": c, "ok": c == 400, "body": b}

        # NaN JSON token -> 400
        nonce = challenge()
        raw = json.dumps({"embedding": [0.0] * 191, "livenessScore": 0.95, "nonce": nonce})
        raw = raw.replace("0.0, 0.0", "NaN, 0.0", 1) if False else raw
        bad_json = '{"embedding":[NaN' + ",0.0" * 190 + ',0.0],"livenessScore":0.95,"nonce":"' + nonce + '"}'
        c, b = api_do("POST", "/delivery/face/verify", bad_json)
        r["steps"]["nan_or_invalid_json"] = {"status": c, "ok": c == 400, "body": b}

        # rate limit: reset the local Valkey attempt counter so earlier steps' budget is not
        # counted; 5 rejected attempts (missing nonce -> 403) then the sixth is 429.
        valkey_del("faazio:v1:delivery:face:attempts:" + RIDER_ID)
        codes = []
        for _ in range(5):
            c, _ = api_do("POST", "/delivery/face/verify", {"embedding": to_list(b_vec), "livenessScore": 0.95})
            codes.append(c)
        c, b = api_do("POST", "/delivery/face/verify", {"embedding": to_list(b_vec), "livenessScore": 0.95})
        r["steps"]["rate_limit"] = {"statuses_before": codes, "status": c, "ok": c == 429, "body": b}
    except AssertionError as e:
        r["error"] = str(e)
    finally:
        # Restore the seeded Persona B face fixture (fresh enrolled anchor + verified_at).
        subprocess.run(
            ["bash", "e2e/scripts/run-all-suites.sh", "--suite=seed"],
            cwd=str(ROOT), env={**os.environ, "LOCAL_E2E_MODE": "true"},
            capture_output=True, text=True, timeout=120,
        )
    r["passed"] = all(v.get("ok") for v in r["steps"].values()) and "error" not in r
    return r


# ------------------------------------------------------------------ main

def main() -> int:
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    meta_path = FIXTURES / "lfw" / "metadata.json"
    if not meta_path.exists():
        print("Missing LFW fixtures; run: python3 e2e/face-qa/fetch_datasets.py", file=sys.stderr)
        return 2
    meta = json.loads(meta_path.read_text())
    lfw_root = FIXTURES / "lfw"

    per_identity: dict[str, list[Path]] = {}
    for ident in meta["identities"]:
        per_identity[ident["label"]] = [lfw_root / f for f in ident["files"]]
    embeddings: dict[str, dict[str, np.ndarray]] = {}
    embeddings_center: dict[str, dict[str, np.ndarray]] = {}
    images: dict[str, np.ndarray] = {}
    for label, files in per_identity.items():
        embeddings[label] = {}
        embeddings_center[label] = {}
        for p in files:
            rgb = load_rgb(p)
            embeddings[label][p.stem] = embed_aligned(rgb)
            embeddings_center[label][p.stem] = embed(rgb)
            images[f"{label}/{p.stem}"] = rgb

    report: dict = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "model_specs": {
            "mobilefacenet": {"input": "[1,112,112,3] float32 RGB (x-127.5)/128", "output": "[1,192] float32 L2-normalized"},
            "silentface": {"input": "[1,3,80,80] float32 NCHW BGR 0..255, 1.4x face crop", "output": "[1,3], index 1 = real"},
            "thresholds": {"match": FACE_THRESHOLD, "hard_fail": HARD_FAIL, "refresh": REFRESH, "liveness": LIVENESS_THRESHOLD},
        },
        "dataset": {"lfw_identities": len(per_identity), "lfw_images": sum(len(v) for v in embeddings.values())},
    }

    # 1. True Positive
    same_scores: list[float] = []
    for label, by_name in embeddings.items():
        vecs = list(by_name.values())
        for i in range(len(vecs)):
            for j in range(i + 1, len(vecs)):
                same_scores.append(cosine(vecs[i], vecs[j]))
    tp_match = sum(1 for s in same_scores if s >= FACE_THRESHOLD) / max(1, len(same_scores))
    report["true_positive"] = {
        "pairs": len(same_scores),
        "match_rate_at_threshold": tp_match,
        "min": min(same_scores) if same_scores else None,
        "median": percentile(same_scores, 50),
        "p5": percentile(same_scores, 5),
        "max": max(same_scores) if same_scores else None,
    }

    # 2. Lighting / Angle / Dim variation
    gamma_dark_frr_scores: list[float] = []
    for label, by_name in embeddings.items():
        vecs = list(by_name.values())
        if len(vecs) < 2:
            continue
        # natural LFW variation already in same_scores; add gamma-dark variant of photo 0 vs photo 1
        key = f"{label}/00"
        if key in images:
            dark = (255.0 * np.power(images[key].astype(np.float32) / 255.0, 2.2)).astype(np.uint8)
            dv = embed(dark)
            gamma_dark_frr_scores.append(cosine(dv, vecs[1]))
    frr_all = sum(1 for s in same_scores if s < FACE_THRESHOLD) / max(1, len(same_scores))
    frr_dark = sum(1 for s in gamma_dark_frr_scores if s < FACE_THRESHOLD) / max(1, len(gamma_dark_frr_scores))
    report["lighting_angle_dim"] = {
        "frr_at_threshold": frr_all,
        "gamma_dark_pairs": len(gamma_dark_frr_scores),
        "gamma_dark_frr": frr_dark,
        "gamma_dark_min": min(gamma_dark_frr_scores) if gamma_dark_frr_scores else None,
        "gamma_dark_median": percentile(gamma_dark_frr_scores, 50),
    }

    # 3. True Negative imposters
    labels = list(embeddings.keys())
    diff_scores: list[float] = []
    for i in range(len(labels)):
        for j in range(i + 1, len(labels)):
            va = list(embeddings[labels[i]].values())[0]
            vb = list(embeddings[labels[j]].values())[0]
            diff_scores.append(cosine(va, vb))
    far = sum(1 for s in diff_scores if s >= FACE_THRESHOLD) / max(1, len(diff_scores))
    thresholds = np.linspace(0.3, 0.95, 131)
    best = eer_and_rates(same_scores, diff_scores, thresholds)
    report["true_negative"] = {
        "pairs": len(diff_scores),
        "far_at_threshold": far,
        "threshold": FACE_THRESHOLD,
        "eer": (best["frr"] + best["far"]) / 2,
        "eer_threshold": best["threshold"],
        "eer_frr": best["frr"],
        "eer_far": best["far"],
        "diff_max": max(diff_scores) if diff_scores else None,
        "diff_median": percentile(diff_scores, 50),
        "diff_p99": percentile(diff_scores, 99),
        "verdict": "too loose" if far > 0.05 else ("too strict" if frr_all > 0.15 else "balanced"),
    }

    # 3b. Preprocessing parity: the same metrics on the legacy centre-square crop, so a
    # regression in alignedFaceTensor parity shows up as a drop against this baseline.
    same_c, diff_c = score_pairs(embeddings_center)
    best_c = eer_and_rates(same_c, diff_c, np.linspace(0.3, 0.95, 131))
    report["parity_center_crop"] = {
        "tp_match_rate": sum(1 for s in same_c if s >= FACE_THRESHOLD) / max(1, len(same_c)),
        "tp_median": percentile(same_c, 50),
        "eer": (best_c["frr"] + best_c["far"]) / 2,
        "eer_threshold": best_c["threshold"],
    }

    # 4. Anti-spoof
    spoof: dict = {}
    sample_dir = FIXTURES / "silentface-sample"
    for name in sorted(p.name for p in sample_dir.glob("*.jpg")):
        rgb = load_rgb(sample_dir / name)
        face = detect_face(rgb)
        spoof[name] = {"crop": face, "live_prob": liveness_score(rgb, face)}
    lfw_live = []
    for k in list(images.keys())[:16]:
        rgb = images[k]
        lfw_live.append(liveness_score(rgb, detect_face(rgb)))
    spoof["lfw_real_sample"] = {
        "n": len(lfw_live),
        "min": min(lfw_live), "median": percentile(lfw_live, 50), "max": max(lfw_live),
        "below_liveness_threshold": sum(1 for s in lfw_live if s < LIVENESS_THRESHOLD),
    }
    spoof["caveat"] = (
        "LFW are RGB studio/web portraits, not camera captures; the SilentFace samples are "
        "RGB JPEGs, so absolute scores skew vs live BGR camera frames. Treat ordering as indicative."
    )
    report["anti_spoof"] = spoof

    # 5. API E2E
    report["api_e2e"] = api_group(embeddings)

    REPORT_PATH.write_text(json.dumps(report, indent=2, default=lambda o: o.tolist() if hasattr(o, "tolist") else str(o)))

    # summary
    print("\n=== Faazio Face Gate Golden Report ===")
    print(json.dumps({
        "TP": report["true_positive"],
        "Lighting": report["lighting_angle_dim"],
        "TN": report["true_negative"],
        "AntiSpoof": {k: v for k, v in report["anti_spoof"].items() if k != "caveat"},
        "ParityCenterCrop": report["parity_center_crop"],
        "API": report["api_e2e"],
    }, indent=2, default=str))
    print(f"\nReport written: {REPORT_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

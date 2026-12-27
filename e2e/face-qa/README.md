# Face QA — Golden Face & Anti-Spoof Harness

Evaluation-only harness for the delivery partner Face Gate. **Downloaded images and models in
`e2e/fixtures/faces/` are gitignored and must never be committed.**

## Attribution / datasets

- **LFW (Labeled Faces in the Wild)** via `logasja/lfw` on HuggingFace. Academic/research
  evaluation only (Huang et al., 2007; LFW license: research use). A compact subset (up to 20
  identities with >=3 photos) is pulled through the HuggingFace datasets-server rows API.
- **Silent-Face-Anti-Spoofing sample images** from `minivision-ai/Silent-Face-Anti-Spoofing`
  (Apache-2.0) for real/spoof ordering checks.
- **LCC FASD** (`aleksandrpikul222/lcc-fasd` on Kaggle) is downloaded only when
  `KAGGLE_USERNAME`/`KAGGLE_KEY` exist; otherwise the script prints the manual command.
- **TPDNE synthetic faces are intentionally NOT used**: single-shot synthetic faces cannot
  validate same-person matching over time, lighting changes, or duplicate-face detection.
- Edge-case variants (blur, low-light gamma, glare, lower-face mask/helmet occlusion, two-face
  composite) are synthesized deterministically from LFW images.

## Model parity (Python ↔ Android `embedding.ts`)

| Model | Input | Preprocess | Output |
|---|---|---|---|
| `mobilefacenet.tflite` | `[1,112,112,3]` float32 RGB | center square crop, nearest sampling to 112, `(pixel - 127.5) / 128` | `[1,192]` float32, L2-normalized |
| `silentface.tflite` | `[1,3,80,80]` float32 NCHW **BGR**, raw `0..255` | 1.4× face crop, nearest sampling, channel order BGR | `[1,3]`, index 1 = real prob (softmax if needed) |

Thresholds mirrored from `server/gateway/internal/delivery/face.go`:
`FaceMatchThreshold=0.72`, `FaceHardFailThreshold=0.55`, `FaceAnchorRefreshThreshold=0.85`,
`FaceLivenessThreshold=0.80` (`embedding.ts LIVENESS_THRESHOLD=0.80`).

## Usage

```bash
python3 -m venv /tmp/faceqa-venv
/tmp/faceqa-venv/bin/pip install ai-edge-litert scikit-learn pillow numpy requests opencv-python-headless
/tmp/faceqa-venv/bin/python e2e/face-qa/fetch_datasets.py
LOCAL_E2E_MODE=true /tmp/faceqa-venv/bin/python e2e/face-qa/run_golden_eval.py
# report: /tmp/face-qa/report.json
```

The API group seeds an isolated rider (`e2e-rider-faceqa`, `+919000009998`) in the local E2E
Postgres via `docker exec ... psql` (reads `e2e/artifacts/pg.env`) and deletes it afterwards. It
is skipped unless `LOCAL_E2E_MODE=true` and the gateway at `http://127.0.0.1:28080` is up.

## Virtual camera (`inject_virtual_cam.sh`)

Streams a golden face image or blink/turn MP4 into `/dev/video10` via `v4l2loopback` + `ffmpeg`
for a Linux AVD (`hw.camera.front=webcam0`). Windows 11: use OBS Virtual Camera or the emulator's
Virtual Scene. Marked `NOT_RUN_HW` in this workspace (no v4l2loopback device / AVD).

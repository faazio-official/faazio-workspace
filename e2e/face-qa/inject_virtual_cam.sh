#!/usr/bin/env bash
# Virtual camera helper for Face Gate testing on a Linux host or Android emulator.
# NOT_RUN_HW in this workspace unless v4l2loopback + ffmpeg + an AVD are present.
#
# Usage:
#   e2e/face-qa/inject_virtual_cam.sh image <face.jpg> [dev=/dev/video10]
#   e2e/face-qa/inject_virtual_cam.sh clip  <blink.mp4> [dev=/dev/video10]
#
# Linux (host + emulator):
#   sudo modprobe v4l2loopback video_nr=10 card_label="FaceQA Cam" exclusive_caps=1
#   ffmpeg -re -stream_loop -1 -i <input> -vf format=yuv420p -f v4l2 -vcodec rawvideo /dev/video10
#   AVD: edit ~/.android/avd/<NAME>.avd/config.ini and add:
#     hw.camera.back=webcam0
#     hw.camera.front=webcam0
#   then cold-boot the emulator so it picks up /dev/video10 as webcam0.
#
# Windows 11 (emulator):
#   Install OBS Studio, add the golden face image or MP4 as a media source, Start Virtual Camera.
#   In the AVD config.ini set `hw.camera.front=webcam0` (emulator picks OBS Virtual Camera),
#   or use CameraX "Virtual scene" (`hw.camera.front=virtualscene`) for synthetic scenes.
set -euo pipefail

MODE="${1:-}"
SRC="${2:-}"
DEV="${3:-/dev/video10}"

if [[ -z "$MODE" || -z "$SRC" ]]; then
  echo "usage: $0 <image|clip> <source-file> [device=/dev/video10]" >&2
  exit 2
fi
[[ -f "$SRC" ]] || { echo "source not found: $SRC" >&2; exit 2; }
if ! command -v ffmpeg >/dev/null || [[ ! -e "$DEV" ]]; then
  echo "NOT_RUN_HW: ffmpeg or $DEV missing. Load v4l2loopback first (see header)." >&2
  exit 3
fi

case "$MODE" in
  image)
    exec ffmpeg -re -loop 1 -i "$SRC" -vf "scale=640:640:force_original_aspect_ratio=increase,crop=640:640,format=yuv420p" \
      -f v4l2 -vcodec rawvideo "$DEV"
    ;;
  clip)
    exec ffmpeg -re -stream_loop -1 -i "$SRC" -vf "scale=640:640:force_original_aspect_ratio=increase,crop=640:640,format=yuv420p" \
      -r 15 -f v4l2 -vcodec rawvideo "$DEV"
    ;;
  *)
    echo "unknown mode: $MODE (want image|clip)" >&2
    exit 2
    ;;
esac

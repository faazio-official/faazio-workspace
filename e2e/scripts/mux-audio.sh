#!/usr/bin/env bash
# Mux a silent screen recording with a captured system-audio track.
# Usage: mux-audio.sh <video> <audio.wav> <out.mp4>
set -euo pipefail
video="$1"; audio="$2"; out="$3"
ffmpeg=""
if [[ -n "${FFMPEG:-}" && -x "${FFMPEG}" ]]; then
  ffmpeg="$FFMPEG"
elif [[ -x /tmp/ffvenv/bin/python ]]; then
  ffmpeg="$(/tmp/ffvenv/bin/python -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())')"
elif command -v ffmpeg >/dev/null 2>&1; then
  ffmpeg="$(command -v ffmpeg)"
fi
[[ -n "$ffmpeg" ]] || { echo "[mux] ffmpeg not found (set FFMPEG or install imageio-ffmpeg)" >&2; exit 1; }
if [[ ! -s "$audio" ]]; then echo "[mux] empty audio track: $audio" >&2; exit 1; fi
"$ffmpeg" -hide_banner -loglevel error -y -i "$video" -i "$audio" \
  -map 0:v:0 -map 1:a:0 -c:v copy -c:a aac -b:a 128k -shortest "$out"

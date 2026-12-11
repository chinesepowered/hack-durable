"""Generate the narration clips with character timestamps (for captions) and their durations."""

import base64
import json
import os
import subprocess
import sys
from pathlib import Path

import httpx
from dotenv import load_dotenv

HERE = Path(__file__).parent
load_dotenv(HERE.parent / ".env")
VOICE = os.environ.get("NARRATION_VOICE_ID", "cgSgspJ2msm6clMCkdW9")  # young, warm, American
MODEL = os.environ.get("NARRATION_MODEL", "eleven_multilingual_v2")
OUT = HERE / "build" / "audio"
OUT.mkdir(parents=True, exist_ok=True)

durations = {}
for scene in json.loads((HERE / "narration.json").read_text()):
    mp3, align = OUT / f"{scene['id']}.mp3", OUT / f"{scene['id']}.align.json"
    meta = OUT / f"{scene['id']}.text"
    if "--force" in sys.argv or not (mp3.exists() and align.exists() and meta.exists()
                                     and meta.read_text() == scene["text"]):
        r = httpx.post(
            f"https://api.elevenlabs.io/v1/text-to-speech/{VOICE}/with-timestamps",
            params={"output_format": "mp3_44100_128"},
            headers={"xi-api-key": os.environ["ELEVENLABS_API_KEY"]},
            json={"text": scene["text"], "model_id": MODEL,
                  "voice_settings": {"stability": 0.45, "similarity_boost": 0.8, "style": 0.35, "speed": 1.05}},
            timeout=180,
        )
        r.raise_for_status()
        d = r.json()
        mp3.write_bytes(base64.b64decode(d["audio_base64"]))
        align.write_text(json.dumps(d.get("normalized_alignment") or d["alignment"]))
        meta.write_text(scene["text"])
    dur = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                         "default=nw=1:nk=1", str(mp3)]).decode().strip())
    durations[scene["id"]] = round(dur, 2)
    print(f"{scene['id']}: {dur:.1f}s")
(HERE / "build" / "durations.json").write_text(json.dumps(durations, indent=2))
print("total", round(sum(durations.values()), 1), "s")

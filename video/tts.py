"""Generate the narration clips (one mp3 per scene) and print their durations."""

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
    mp3 = OUT / f"{scene['id']}.mp3"
    if not mp3.exists() or "--force" in sys.argv:
        r = httpx.post(
            f"https://api.elevenlabs.io/v1/text-to-speech/{VOICE}",
            params={"output_format": "mp3_44100_128"},
            headers={"xi-api-key": os.environ["ELEVENLABS_API_KEY"]},
            json={"text": scene["text"], "model_id": MODEL,
                  "voice_settings": {"stability": 0.45, "similarity_boost": 0.8, "style": 0.35, "speed": 1.04}},
            timeout=120,
        )
        r.raise_for_status()
        mp3.write_bytes(r.content)
    d = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of",
                                       "default=nw=1:nk=1", str(mp3)]).decode().strip())
    durations[scene["id"]] = round(d, 2)
    print(f"{scene['id']}: {d:.1f}s")
(HERE / "build" / "durations.json").write_text(json.dumps(durations, indent=2))
print("total", round(sum(durations.values()), 1), "s")

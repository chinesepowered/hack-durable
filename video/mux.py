"""Mix the narration clips onto the recorded video at their marks -> video/never-pay-twice-demo.mp4"""

import json
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
B = HERE / "build"
m = json.loads((B / "marks.json").read_text())
inputs, filters, labels = ["-i", str(B / "raw.webm")], [], []
for n, mk in enumerate(m["marks"], start=1):
    inputs += ["-i", str(B / "audio" / f"{mk['id']}.mp3")]
    ms = int(mk["at"] * 1000)
    filters.append(f"[{n}:a]adelay={ms}|{ms},aformat=channel_layouts=stereo[a{n}]")
    labels.append(f"[a{n}]")
filters.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:dropout_transition=0[aout]")
out = HERE / "never-pay-twice-demo.mp4"
cmd = ["ffmpeg", "-y", *inputs, "-filter_complex", ";".join(filters), "-map", "0:v", "-map", "[aout]",
       "-c:v", "libx264", "-preset", "medium", "-crf", "24", "-pix_fmt", "yuv420p", "-r", "30",
       "-c:a", "aac", "-b:a", "160k", "-t", f"{m['total']:.2f}", "-movflags", "+faststart", str(out)]
subprocess.run(cmd, check=True)
print("wrote", out)

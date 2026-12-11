"""Insert the Nasiko beat (build/raw_nasiko.webm + its narration) before the closing slide of the final video."""

import json
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
B = HERE / "build"
OUT = HERE / "never-pay-twice-demo.mp4"
m = json.loads((B / "marks.json").read_text())
cold_len = (m["bonk"] + 2.0) - max(0.0, m["bonk"] - 5.2)
close_at = cold_len + next(x["at"] for x in m["marks"] if x["id"] == "s12_close")
dur = json.loads((B / "durations.json").read_text())["s115_nasiko"]
seg = dur + 1.0
DELAY = 0.3

a = json.loads((B / "audio" / "s115_nasiko.align.json").read_text())
words, cur, ws, we = [], "", None, None
for c, s, e in zip(a["characters"], a["character_start_times_seconds"], a["character_end_times_seconds"]):
    if c.isspace():
        if cur:
            words.append((cur, ws, we))
        cur, ws = "", None
        continue
    ws = s if ws is None else ws
    cur, we = cur + c, e
if cur:
    words.append((cur, ws, we))
cues, chunk = [], []
for w in words:
    chunk.append(w)
    t = " ".join(x[0] for x in chunk)
    if len(t) >= 44 or w[0][-1] in ".!?" or (w[0][-1] in ",:;" and len(t) >= 24):
        cues.append(chunk)
        chunk = []
if chunk:
    cues.append(chunk)


def ts(t):
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


ass = (B / "captions.ass").read_text().split("[Events]")[0] + "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
for i, c in enumerate(cues):
    start = DELAY + c[0][1]
    end = DELAY + (cues[i + 1][0][1] if i + 1 < len(cues) else c[-1][2] + 0.3)
    ass += f"Dialogue: 0,{ts(start)},{ts(end)},Cap,,0,0,0,,{' '.join(x[0] for x in c)}\n"
(B / "nasiko.ass").write_text(ass)

prev = B / "demo_before_nasiko.mp4"
if not prev.exists():
    shutil.copy(OUT, prev)
af = "aformat=sample_rates=44100:channel_layouts=stereo"
fil = ";".join([
    f"[0:v]trim=0:{close_at:.3f},setpts=PTS-STARTPTS,setsar=1[av]",
    f"[0:a]atrim=0:{close_at:.3f},asetpts=PTS-STARTPTS,{af}[aa]",
    f"[1:v]fps=30,trim=0:{seg:.3f},setpts=PTS-STARTPTS,subtitles=nasiko.ass:fontsdir=/usr/share/fonts,format=yuv420p,setsar=1[bv]",
    f"[2:a]adelay={int(DELAY * 1000)}|{int(DELAY * 1000)},apad,atrim=0:{seg:.3f},asetpts=PTS-STARTPTS,{af}[ba]",
    f"[0:v]trim=start={close_at:.3f},setpts=PTS-STARTPTS,setsar=1[cv]",
    f"[0:a]atrim=start={close_at:.3f},asetpts=PTS-STARTPTS,{af}[ca]",
    "[av][aa][bv][ba][cv][ca]concat=n=3:v=1:a=1[v][a]",
])
tmp = B / "spliced.mp4"
subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(prev), "-i", str(B / "raw_nasiko.webm"),
                "-i", str(B / "audio" / "s115_nasiko.mp3"), "-filter_complex", fil, "-map", "[v]", "-map", "[a]",
                "-c:v", "libx264", "-preset", "medium", "-crf", "22", "-pix_fmt", "yuv420p", "-r", "30",
                "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(tmp)], check=True, cwd=B)
shutil.move(tmp, OUT)
print(f"inserted Nasiko beat ({seg:.1f}s) at {close_at:.1f}s -> {OUT}")

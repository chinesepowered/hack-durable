"""Assemble the final pitch video -> video/never-pay-twice-demo.mp4

- cold open: the real kill -9 moment cut from the recording, placed first
- narration clips laid at the marks the recorder saved
- word-timed captions (from the narration's character timestamps), burned in
"""

import json
import re
import subprocess
from pathlib import Path

HERE = Path(__file__).parent
B = HERE / "build"
m = json.loads((B / "marks.json").read_text())
durs = json.loads((B / "durations.json").read_text())

COLD_LEAD, COLD_TAIL = 5.2, 2.0  # seconds of footage before / after the bonk click
cold_start = max(0.0, m["bonk"] - COLD_LEAD)
cold_end = m["bonk"] + COLD_TAIL
cold_len = cold_end - cold_start

# Clips and where they start in the final video
clips = [("c00_cold", 0.15)] + [(mk["id"], mk["at"] + cold_len) for mk in m["marks"]]

# ------------------------------------------------------------------ captions
DISPLAY = {  # spoken form -> on-screen form
    "kill dash nine": "kill -9",
    "eighteen-thousand-dollar": "$18,450",
    "thirty-six thousand nine hundred dollars": "$36,900",
    "over eighteen thousand dollars": "over $18,000",
    "fifty-four thousand dollars": "$54,000",
    "three thousand vendor invoices": "3,000 vendor invoices",
    "one crash per thousand runs": "1 crash per 1,000 runs",
}


def words(align: dict) -> list[list]:
    out, cur, ws, we = [], "", None, None
    for c, s, e in zip(align["characters"], align["character_start_times_seconds"],
                       align["character_end_times_seconds"]):
        if c.isspace():
            if cur:
                out.append([cur, ws, we])
            cur, ws = "", None
            continue
        if ws is None:
            ws = s
        cur, we = cur + c, e
    if cur:
        out.append([cur, ws, we])
    # merge spoken phrases into their display form
    merged, i = [], 0
    while i < len(out):
        for spoken, shown in DISPLAY.items():
            n = len(spoken.split())
            chunk = out[i:i + n]
            joined = " ".join(w[0] for w in chunk)
            if re.sub(r"[^\w\s-]", "", joined).lower() == spoken and len(chunk) == n:
                tail = re.sub(r"^.*?([^\w]*)$", r"\1", joined)  # keep trailing punctuation
                merged.append([shown + tail, chunk[0][1], chunk[-1][2]])
                i += n
                break
        else:
            merged.append(out[i])
            i += 1
    return merged


def cues_for(align: dict, offset: float) -> list[tuple[float, float, str]]:
    cues, cur = [], []
    for w in words(align):
        cur.append(w)
        text = " ".join(x[0] for x in cur)
        last = w[0][-1]
        if len(text) >= 44 or last in ".!?" or (last in ",:;" and len(text) >= 24):
            cues.append(cur)
            cur = []
    if cur:
        cues.append(cur)
    merged = []  # fold 1-2 word tails ("once.", "kill -9.") into the line before
    for c in cues:
        if merged and len(c) <= 2 and len(" ".join(x[0] for x in merged[-1] + c)) <= 60:
            merged[-1] = merged[-1] + c
        else:
            merged.append(c)
    return [(offset + c[0][1], offset + c[-1][2] + 0.2, " ".join(x[0] for x in c)) for c in merged]


def ts(t: float) -> str:
    t = max(0.0, t)
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


events = []
for cid, start in clips:
    events += cues_for(json.loads((B / "audio" / f"{cid}.align.json").read_text()), start)
events.sort()
for i in range(len(events) - 1):  # no overlaps; close small gaps so captions don't flicker
    s, e, t = events[i]
    ns = events[i + 1][0]
    events[i] = (s, ns if (ns - e) < 0.4 or e > ns else e, t)

ass = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Inter,50,&H00FFFFFF,&H00FFFFFF,&H1A0E0806,&H1A0E0806,1,0,0,0,100,100,0,0,3,16,0,2,200,200,34,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
for s, e, t in events:
    t = t.replace("\\", "").replace("{", "(").replace("}", ")")
    ass += f"Dialogue: 0,{ts(s)},{ts(e)},Cap,,0,0,0,,{t}\n"
(B / "captions.ass").write_text(ass)

# ------------------------------------------------------------------ video + audio
total = cold_len + m["total"]
inputs = ["-i", str(B / "raw.webm")]
fil = [
    "[0:v]split=2[va][vb]",
    f"[va]trim=start={cold_start:.3f}:end={cold_end:.3f},setpts=PTS-STARTPTS,fps=30[cold]",
    "[vb]fps=30,setpts=PTS-STARTPTS[full]",
    "[cold][full]concat=n=2:v=1:a=0[cat]",
    "[cat]subtitles=captions.ass:fontsdir=/usr/share/fonts[v]",
]
labels = []
for n, (cid, start) in enumerate(clips, start=1):
    inputs += ["-i", str(B / "audio" / f"{cid}.mp3")]
    ms = int(start * 1000)
    fil.append(f"[{n}:a]adelay={ms}|{ms},aformat=channel_layouts=stereo[a{n}]")
    labels.append(f"[a{n}]")
fil.append(f"{''.join(labels)}amix=inputs={len(labels)}:normalize=0:dropout_transition=0[aout]")
out = HERE / "never-pay-twice-demo.mp4"
cmd = ["ffmpeg", "-y", "-v", "error", *inputs, "-filter_complex", ";".join(fil), "-map", "[v]", "-map", "[aout]",
       "-c:v", "libx264", "-preset", "medium", "-crf", "22", "-pix_fmt", "yuv420p", "-r", "30",
       "-c:a", "aac", "-b:a", "160k", "-t", f"{total:.2f}", "-movflags", "+faststart", str(out)]
subprocess.run(cmd, check=True, cwd=B)
print(f"wrote {out} ({total:.1f}s, cold open {cold_len:.1f}s, {len(events)} captions)")

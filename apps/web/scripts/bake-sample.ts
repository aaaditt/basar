// Run the real /api/eyes "map" mode over the sample glasses clip and save the result.
// The saved run is the live-demo safety net (VideoMapper replays it if the model is down)
// and the source for the pitch-deck slide. Frames are taken at exactly the times the app uses.
//
//   npm run dev                       (needs AI_GATEWAY_API_KEY or VERCEL_OIDC_TOKEN in .env.local)
//   npx tsx scripts/bake-sample.ts [path/to/clip.mp4] [http://localhost:3100]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { framesToTrace, sampleTimes, type FrameSample, type MapFrame } from "../src/lib/videoTrace";

const clip = resolve(process.argv[2] ?? "public/samples/glasses-walk.mp4");
const base = process.argv[3] ?? "http://localhost:3100";
const out = resolve("public/samples");
const frameDir = resolve(out, "frames");
mkdirSync(frameDir, { recursive: true });

const target = resolve(out, "glasses-walk.mp4");
if (clip !== target) {
  // Re-encode to H.264 MP4 so every browser can decode it, and keep it small for the repo.
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", clip, "-an", "-vf", "scale='min(1280,iw)':-2", "-c:v", "libx264",
    "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", target]);
}
const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", target]).toString().trim());
const times = sampleTimes(duration, 1.5, 8);
console.log(`clip ${duration.toFixed(1)} s -> frames at ${times.join(", ")} s`);

const samples: FrameSample[] = [];
for (const [i, t] of times.entries()) {
  const jpg = resolve(frameDir, `f${i}.jpg`);
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", String(t), "-i", target, "-frames:v", "1", "-vf", "scale='min(960,iw)':-2", "-q:v", "5", jpg]);
  const image = `data:image/jpeg;base64,${readFileSync(jpg).toString("base64")}`;
  let frame: MapFrame | null = null;
  for (let attempt = 0; attempt < 3 && !frame; attempt++) {
    const res = await fetch(`${base}/api/eyes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image, mode: "map" }) });
    if (res.status === 429) { console.log("rate limited, waiting 20 s"); await new Promise((r) => setTimeout(r, 20_000)); continue; }
    if (!res.ok) throw new Error(`frame ${i}: ${res.status} ${await res.text()}`);
    frame = (await res.json()) as MapFrame;
  }
  if (!frame) throw new Error(`frame ${i}: still rate limited`);
  samples.push({ t_s: t, frame });
  console.log(`${t.toFixed(1)} s  ${frame.landmarks.map((l) => `${l.label} (${l.kind}, ${l.side})`).join(" | ") || "-"}${frame.turn !== "none" ? `  turn ${frame.turn}` : ""}${frame.level_change ? `  ${frame.level_via} ${frame.level_change}` : ""}`);
}

const trace = framesToTrace(samples);
writeFileSync(resolve(out, "glasses-walk.frames.json"), JSON.stringify({
  source: `Vision model run (${process.env.EYES_MODEL ?? process.env.VISION_MODEL ?? "anthropic/claude-sonnet-5.5"}), ${new Date().toISOString().slice(0, 10)}.`,
  recorded_at: new Date().toISOString(), duration_s: duration, samples, trace,
}, null, 2));
console.log(`saved ${samples.length} frames, ${trace.filter((e) => e.type === "landmark").length} landmarks -> public/samples/glasses-walk.frames.json`);

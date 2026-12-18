// "Take screenshot": a fresh still straight from the camera, kept as its LAST SCREEN (last-live-<sn>.jpg, the
// picture GET /last-screen and /snapshot?mode=screen serve). Only on demand - a battery camera is woken for it
// (10-20 s), which is the point of pressing the button; nothing in the bridge calls this on a timer.
// Watching the camera live keeps the last screen current too (live-still.mjs), without extra wakes.
import fs from "node:fs";
import path from "node:path";

// [fork] A camera behind an NVR can take longer to wake than the SDK's fixed 20 s live warm-up, so the first
// try times out and the button seemed to do nothing. The second try finds it awake and waits longer for a
// clean keyframe - the same second try /snapshot?mode=live gives a battery camera.
export const SECOND_TRY_KEYFRAME_MS = 40000;

/** Take a live still of `sn` (a second, longer try if the first fails), keep it as the last screen, announce it. */
export async function takeScreenshot(ctx, sn) {
  const cam = (await ctx.eufy.getDevice(sn)).camera?.();
  if (!cam?.snapshotLive) throw new Error("no camera on this device");
  let jpeg;
  let failure;
  for (let attempt = 1; attempt <= 2 && !jpeg?.length; attempt++) {
    try {
      ({ jpeg } = (await cam.snapshotLive(attempt > 1 ? { timeoutMs: SECOND_TRY_KEYFRAME_MS } : undefined)) ?? {});
      failure = undefined;
    } catch (e) {
      failure = e;
    }
    if (!jpeg?.length && attempt < 2) {
      const why = failure ? `first try failed: ${failure?.message ?? failure}` : "first try returned no picture";
      ctx.eventLog?.(`screen.take ${sn} → ${why} — trying once more`);
    }
  }
  if (!jpeg?.length) throw failure ?? new Error("the camera returned no picture");
  await fs.promises.writeFile(path.join(ctx.eventImageDir, `last-live-${sn}.jpg`), jpeg);
  ctx.eventLog?.(`screen.take ${sn} → kept a fresh still as the last screen (${jpeg.length}B)`);
  ctx.broadcast?.({ event: "lastScreenUpdated", deviceSn: sn });
  return { bytes: jpeg.length };
}

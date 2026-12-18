// "Take screenshot": a fresh still straight from the camera, kept as its LAST SCREEN (last-live-<sn>.jpg, the
// picture GET /last-screen and /snapshot?mode=screen serve). Only on demand - a battery camera is woken for it
// (10-20 s), which is the point of pressing the button; nothing in the bridge calls this on a timer.
// Watching the camera live keeps the last screen current too (live-still.mjs), without extra wakes.
import fs from "node:fs";
import path from "node:path";

// [fork] A battery camera behind the NVR can take most of the NVR's 45 s warm-up (patch-sdk.mjs) to send its
// first frame, so the first try waits long enough for that instead of the SDK's default 20 s still timeout.
// Both tries share one budget below Home Assistant's 75 s wait for the button; a second try runs only when a
// fast failure (the camera's call dropped) leaves enough of it.
export const SCREENSHOT_BUDGET_MS = 70000;
export const FIRST_TRY_MS = 55000;
export const MIN_SECOND_TRY_MS = 15000;
// /snapshot?mode=live (http-routes.mjs) still gives its second try this long for a clean keyframe.
export const SECOND_TRY_KEYFRAME_MS = 40000;

/** Take a live still of `sn` (a second try if the first fails and time is left), keep it as the last screen, announce it. */
export async function takeScreenshot(ctx, sn) {
  const cam = (await ctx.eufy.getDevice(sn)).camera?.();
  if (!cam?.snapshotLive) throw new Error("no camera on this device");
  const now = ctx.now ?? Date.now;
  const start = now();
  let jpeg;
  let failure;
  for (let attempt = 1; attempt <= 2 && !jpeg?.length; attempt++) {
    const left = SCREENSHOT_BUDGET_MS - (now() - start);
    if (attempt > 1 && left < MIN_SECOND_TRY_MS) break;
    try {
      ({ jpeg } = (await cam.snapshotLive({ timeoutMs: Math.min(FIRST_TRY_MS, left) })) ?? {});
      failure = undefined;
    } catch (e) {
      failure = e;
    }
    if (!jpeg?.length && attempt < 2) {
      const why = failure ? `first try failed: ${failure?.message ?? failure}` : "first try returned no picture";
      ctx.eventLog?.(`screen.take ${sn} → ${why} — trying once more if time is left`);
    }
  }
  if (!jpeg?.length) ctx.eventLog?.(`screen.take ${sn} → no picture: ${failure?.message ?? "the camera returned none"}`);
  if (!jpeg?.length) throw failure ?? new Error("the camera returned no picture");
  await fs.promises.writeFile(path.join(ctx.eventImageDir, `last-live-${sn}.jpg`), jpeg);
  ctx.eventLog?.(`screen.take ${sn} → kept a fresh still as the last screen (${jpeg.length}B)`);
  ctx.broadcast?.({ event: "lastScreenUpdated", deviceSn: sn });
  return { bytes: jpeg.length };
}

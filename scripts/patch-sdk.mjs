// [fork] Build-time patch of the installed @mega-yfue/eufy-sdk: serve more cameras through a T8N00 NVR.
//
// 1. The SDK opens a camera's live video through the NVR's media call only for models it has measured
//    (`isNvrMediaCamera`). Any other camera behind the NVR falls through to a P2P session on the NVR, which
//    never connects ("station T8N00…'s P2P session did not connect within 45100ms"). This adds the models in
//    NVR_EXTRA_MEDIA_MODELS (comma-separated, read at RUNTIME; default "T8172", the eufyCam S4).
// 2. On that media call the SDK offers the second lens (view 1, the PTZ lens) only for the models in
//    `isNvrDualLensCamera` (the S4 Max PoE, T8E00). This adds NVR_DUAL_LENS_MODELS (same format; default
//    "T8172", which has the same fixed + PTZ lens pair). It only matters for a model on the media call.
//    (Dropped on 2026-11-20 while the NVR sent the S4's lenses as one stitched picture; back since the
//    NVR sends the main lens alone after the camera was re-paired on 2026-12-18.)
// 3. `cameraPowerTier` calls a camera "battery" when it has the battery capability and is not a known
//    mains model. A wired doorbell with a backup cell (a T8214 on a transformer) then gets every battery
//    rule: a 45 s live budget, no HLS in HA, no live stills. POWER_MAINS_MODELS (default "", none) makes
//    the listed models "wired". Only the tier changes: the battery-level properties keep their own check.
// 4. A camera behind the NVR gets the SDK's default 20 s to send its first live frame, while the SDK's
//    other portal call already gets 45 s. A battery camera woken through the NVR (an E50 in the cold)
//    often needs longer, so "Take screenshot" and live view failed twice in a row. NVR_WARM_TIMEOUT_MS
//    (default 45000, read at RUNTIME) sets that deadline; "" or 0 keeps the SDK's 20 s.
// 5. A camera's siren ("trigger"/"stop" alarm) behind a T8N00 NVR is sent as a raw P2P int-string, but the
//    bridge reaches those cameras only over the NVR's RTC portal channel, which takes set-payload/set-json
//    only: every siren failed with "p2p-int-string is not routable over the RTC control channel". The SDK
//    already has the portal form (SET_DEVS_TONE_FILE as a set-payload with username) for cameras behind a
//    HomeBase S1 Pro; NVR_SIREN_PORTAL (default "1", read at RUNTIME) uses it behind an NVR S4 too
//    (station deviceType 300). "" or 0 keeps the SDK's P2P form.
// Set any of these variables to "" to restore the SDK's own list without rebuilding.
//
// Run after `npm install`: `node scripts/patch-sdk.mjs`. Idempotent. Exits non-zero when the SDK no
// longer has the media-call check, so a changed SDK fails the build loudly instead of silently unpatched.
// The dual-lens check is newer (the stable SDK has none), so it is patched only where it exists.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MEDIA_MARKER = "__FORK_NVR_EXTRA_MEDIA_MODELS";
export const DUAL_LENS_MARKER = "__FORK_NVR_DUAL_LENS_MODELS";
export const MAINS_MARKER = "__FORK_POWER_MAINS_MODELS";
export const WARM_MARKER = "/*__FORK_NVR_WARM_TIMEOUT_MS*/";
export const SIREN_MARKER = "/*__FORK_NVR_SIREN_PORTAL*/";
const CAMERA_ALARM_HEAD = "function cameraAlarm(seconds, ctx) {\n  if (isStation9000({ deviceType: ctx.stationDeviceType })) {";
const NVR_RECORD_ERROR = '"record is not available over an NVR portal call")';
const SDK_BUNDLE = new URL("../node_modules/@mega-yfue/eufy-sdk/dist/index.js", import.meta.url);
const file = process.argv[2] ?? fileURLToPath(SDK_BUNDLE);

const modelSet = (marker, envName, fallback = "T8172") =>
  `var ${marker} = new Set((process.env.${envName} ?? "${fallback}")` +
  `.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean));\n`;

/** Make the models in POWER_MAINS_MODELS "wired" in `cameraPowerTier` (prefix match, like the SDK's list). */
function patchPowerTier(src) {
  if (src.includes(MAINS_MARKER)) return { src, found: true, changed: false };
  const head = "function cameraPowerTier(model, capabilities) {";
  if (!src.includes(head)) return { src, found: false, changed: false };
  const isMains = `[...(${MAINS_MARKER} ?? [])].some((p) => (model ?? "").toUpperCase().startsWith(p))`;
  const patched = modelSet(MAINS_MARKER, "POWER_MAINS_MODELS", "") + `${head}\n  if (${isMains}) return "wired";`;
  return { src: src.replace(head, () => patched), found: true, changed: true };
}

/** Widen `var <name> = (ctx) => <expr>;` with the models in `marker`'s runtime set. */
function widen(src, name, marker, envName) {
  if (src.includes(marker)) return { src, found: true, changed: false };
  const re = new RegExp(`var ${name} = \\(ctx\\) => ([^;\\n]+);`);
  const m = src.match(re);
  if (!m) return { src, found: false, changed: false };
  const fn = `var ${name} = (ctx) => (${m[1]}) || ${marker}.has(ctx.model ?? "");`;
  return { src: src.replace(re, () => modelSet(marker, envName) + fn), found: true, changed: true };
}

/** Give the NVR's per-camera media call the warm-up deadline in NVR_WARM_TIMEOUT_MS (default 45 s). */
function patchNvrWarm(src) {
  if (src.includes(WARM_MARKER)) return { src, found: true, changed: false };
  if (!src.includes(NVR_RECORD_ERROR)) return { src, found: false, changed: false };
  const deadline = `${WARM_MARKER} (Number(process.env.NVR_WARM_TIMEOUT_MS ?? "45000") || void 0)`;
  const patched = NVR_RECORD_ERROR.replace(/\)$/, `, ${deadline})`);
  return { src: src.replace(NVR_RECORD_ERROR, () => patched), found: true, changed: true };
}

/** Send a camera siren behind an NVR S4 (deviceType 300) in the portal set-payload form (NVR_SIREN_PORTAL). */
function patchNvrSiren(src) {
  if (src.includes(SIREN_MARKER)) return { src, found: true, changed: false };
  if (!src.includes(CAMERA_ALARM_HEAD)) return { src, found: false, changed: false };
  const nvr = `${SIREN_MARKER} (ctx.stationDeviceType === 300 && !["", "0"].includes(process.env.NVR_SIREN_PORTAL ?? "1"))`;
  const patched = CAMERA_ALARM_HEAD.replace("{ deviceType: ctx.stationDeviceType })) {", `{ deviceType: ctx.stationDeviceType }) || ${nvr}) {`);
  return { src: src.replace(CAMERA_ALARM_HEAD, () => patched), found: true, changed: true };
}

export function patchSdk(src) {
  const media = widen(src, "isNvrMediaCamera", MEDIA_MARKER, "NVR_EXTRA_MEDIA_MODELS");
  if (!media.found)
    throw new Error("isNvrMediaCamera not found in the SDK bundle — the SDK changed; update this patch");
  const dual = widen(media.src, "isNvrDualLensCamera", DUAL_LENS_MARKER, "NVR_DUAL_LENS_MODELS");
  const power = patchPowerTier(dual.src);
  const warm = patchNvrWarm(power.src);
  const siren = patchNvrSiren(warm.src);
  return { src: siren.src, changed: media.changed || dual.changed || power.changed || warm.changed || siren.changed };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const { src, changed } = patchSdk(readFileSync(file, "utf8"));
    if (changed) writeFileSync(file, src, "utf8");
    const dual = src.includes(DUAL_LENS_MARKER) ? "with" : "WITHOUT (no isNvrDualLensCamera in this SDK)";
    const power = src.includes(MAINS_MARKER) ? "with" : "WITHOUT (no cameraPowerTier in this SDK)";
    const warm = src.includes(WARM_MARKER) ? "with" : "WITHOUT (no NVR media call in this SDK)";
    const siren = src.includes(SIREN_MARKER) ? "with" : "WITHOUT (no camera alarm in this SDK)";
    console.log(
      `[patch-sdk] ${changed ? "patched" : "already patched"} ${dual} the dual-lens list, ${power} the mains-model list, ${warm} the NVR warm-up deadline, ${siren} the NVR siren portal form: ${file}`,
    );
  } catch (e) {
    console.error(`[patch-sdk] ${e.message}`);
    process.exit(1);
  }
}

// [fork] The SDK patch widens the NVR media-camera check without touching anything else.
import { test } from "node:test";
import assert from "node:assert/strict";

import { patchSdk } from "../scripts/patch-sdk.mjs";

const BETA = [
  'var NVR_MEDIA_CAMERA_MODELS = /* @__PURE__ */ new Set(["T8E00", "T8P00"]);',
  "var isNvrMediaCamera = (ctx) => ctx.model !== void 0 && NVR_MEDIA_CAMERA_MODELS.has(ctx.model);",
  'var isNvrDualLensCamera = (ctx) => ctx.model === "T8E00";',
  'var MAINS_CAMERA_MODELS = ["T8E00"];',
  "function cameraPowerTier(model, capabilities) {",
  '  const mains = MAINS_CAMERA_MODELS.some((p) => (model ?? "").startsWith(p));',
  '  return capabilities.has("battery") && !mains ? "battery" : "wired";',
  "}",
  "export { isNvrMediaCamera };",
].join("\n");

function load(src) {
  return new Function(`${src.replace("export { isNvrMediaCamera };", "")}\nreturn isNvrMediaCamera;`)();
}

test("[fork] patched check admits T8172 by default and keeps the SDK's own models", () => {
  const { src, changed } = patchSdk(BETA);
  assert.equal(changed, true);
  const prev = process.env.NVR_EXTRA_MEDIA_MODELS;
  delete process.env.NVR_EXTRA_MEDIA_MODELS;
  try {
    const isNvrMediaCamera = load(src);
    assert.equal(isNvrMediaCamera({ model: "T8172" }), true);
    assert.equal(isNvrMediaCamera({ model: "T8E00" }), true);
    assert.equal(isNvrMediaCamera({ model: "T8999" }), false);
    assert.equal(isNvrMediaCamera({}), false);
  } finally {
    if (prev !== undefined) process.env.NVR_EXTRA_MEDIA_MODELS = prev;
  }
});

test("[fork] NVR_EXTRA_MEDIA_MODELS overrides the extra list, and empty restores the SDK list", () => {
  const { src } = patchSdk(BETA);
  const prev = process.env.NVR_EXTRA_MEDIA_MODELS;
  try {
    process.env.NVR_EXTRA_MEDIA_MODELS = " T8999 , T8172 ";
    assert.equal(load(src)({ model: "T8999" }), true);
    process.env.NVR_EXTRA_MEDIA_MODELS = "";
    assert.equal(load(src)({ model: "T8172" }), false);
  } finally {
    if (prev === undefined) delete process.env.NVR_EXTRA_MEDIA_MODELS;
    else process.env.NVR_EXTRA_MEDIA_MODELS = prev;
  }
});

test("[fork] the patch is idempotent and the stable SDK's inline check is patched too", () => {
  const once = patchSdk(BETA).src;
  assert.deepEqual(patchSdk(once), { src: once, changed: false });
  const stable = 'var isNvrMediaCamera = (ctx) => ctx.model === "T8E00" || ctx.model === "T8P00";';
  const prev = process.env.NVR_EXTRA_MEDIA_MODELS;
  delete process.env.NVR_EXTRA_MEDIA_MODELS;
  try {
    const patched = load(patchSdk(stable).src);
    assert.equal(patched({ model: "T8P00" }), true);
    assert.equal(patched({ model: "T8172" }), true);
  } finally {
    if (prev !== undefined) process.env.NVR_EXTRA_MEDIA_MODELS = prev;
  }
});

function loadDual(src) {
  return new Function(`${src.replace("export { isNvrMediaCamera };", "")}\nreturn isNvrDualLensCamera;`)();
}

test("[fork] the dual-lens check admits T8172 by default, keeps T8E00, and is overridable", () => {
  const { src } = patchSdk(BETA);
  const prev = process.env.NVR_DUAL_LENS_MODELS;
  try {
    delete process.env.NVR_DUAL_LENS_MODELS;
    const isDual = loadDual(src);
    assert.equal(isDual({ model: "T8172" }), true);
    assert.equal(isDual({ model: "T8E00" }), true);
    assert.equal(isDual({ model: "T8162" }), false);
    process.env.NVR_DUAL_LENS_MODELS = "";
    assert.equal(loadDual(src)({ model: "T8172" }), false);
    assert.equal(loadDual(src)({ model: "T8E00" }), true);
  } finally {
    if (prev === undefined) delete process.env.NVR_DUAL_LENS_MODELS;
    else process.env.NVR_DUAL_LENS_MODELS = prev;
  }
});

test("[fork] an SDK without the dual-lens check still gets the media patch", () => {
  const { src, changed } = patchSdk('var isNvrMediaCamera = (ctx) => ctx.model === "T8E00";');
  assert.equal(changed, true);
  assert.ok(src.includes("__FORK_NVR_EXTRA_MEDIA_MODELS"));
  assert.ok(!src.includes("__FORK_NVR_DUAL_LENS_MODELS"));
});

function loadTier(src) {
  return new Function(`${src.replace("export { isNvrMediaCamera };", "")}\nreturn cameraPowerTier;`)();
}

test("[fork] POWER_MAINS_MODELS makes a battery-capable model wired; unset changes nothing", () => {
  const { src } = patchSdk(BETA);
  const battery = new Set(["battery"]);
  const prev = process.env.POWER_MAINS_MODELS;
  try {
    delete process.env.POWER_MAINS_MODELS;
    assert.equal(loadTier(src)("T8214", battery), "battery");
    assert.equal(loadTier(src)("T8E00", battery), "wired");
    process.env.POWER_MAINS_MODELS = " t8214 ";
    const tier = loadTier(src);
    assert.equal(tier("T8214", battery), "wired");
    assert.equal(tier("T8162", battery), "battery");
    assert.equal(tier(undefined, battery), "battery");
  } finally {
    if (prev === undefined) delete process.env.POWER_MAINS_MODELS;
    else process.env.POWER_MAINS_MODELS = prev;
  }
  assert.deepEqual(patchSdk(src), { src, changed: false });
});

test("[fork] a changed SDK fails the patch loudly", () => {
  assert.throws(() => patchSdk("var somethingElse = 1;"), /isNvrMediaCamera not found/);
});

test("[fork] the NVR media call gets the NVR_WARM_TIMEOUT_MS warm-up deadline (45 s by default)", () => {
  const nvr = [
    "class P { call(route, key, make, recordError, warmTimeoutMs) { return warmTimeoutMs; }",
    "  nvr(route) { return this.call(route, 1, 2, \"record is not available over an NVR portal call\"); } }",
    "return new P().nvr();",
  ].join("\n");
  const { src, changed } = patchSdk(`${BETA}\n${nvr}`);
  assert.equal(changed, true);
  const body = src.slice(src.indexOf("class P"));
  const run = () => new Function(body)();
  const prev = process.env.NVR_WARM_TIMEOUT_MS;
  try {
    delete process.env.NVR_WARM_TIMEOUT_MS;
    assert.equal(run(), 45000);
    process.env.NVR_WARM_TIMEOUT_MS = "60000";
    assert.equal(run(), 60000);
    process.env.NVR_WARM_TIMEOUT_MS = "";
    assert.equal(run(), undefined); // the SDK's own 20 s
  } finally {
    if (prev === undefined) delete process.env.NVR_WARM_TIMEOUT_MS;
    else process.env.NVR_WARM_TIMEOUT_MS = prev;
  }
  assert.equal(patchSdk(src).changed, false); // idempotent
});

const ALARM = [
  "var isStation9000 = (ctx) => ctx.deviceType === 27;",
  "function setPayload(cmd, payload) { return { kind: \"set-payload\", cmd, payload }; }",
  "function cameraAlarm(seconds, ctx) {",
  "  if (isStation9000({ deviceType: ctx.stationDeviceType })) {",
  "    return setPayload(1202, { time_out: seconds, type: 10, channel: ctx.channel, username: ctx.accountName });",
  "  }",
  "  return { kind: \"p2p-int-string\", cmd: 1202, value: seconds };",
  "}",
].join("\n");

function loadAlarm(src) {
  return new Function(`${src.replace("export { isNvrMediaCamera };", "")}\nreturn cameraAlarm;`)();
}

test("[fork] a camera siren behind an NVR S4 uses the portal set-payload form; NVR_SIREN_PORTAL=0 restores P2P", () => {
  const { src } = patchSdk(`${BETA}\n${ALARM}`);
  assert.match(src, /__FORK_NVR_SIREN_PORTAL/);
  assert.equal(patchSdk(src).changed, false);
  const alarm = loadAlarm(src);
  const ctx = { stationDeviceType: 300, channel: 3, accountName: "x" };
  const prev = process.env.NVR_SIREN_PORTAL;
  try {
    delete process.env.NVR_SIREN_PORTAL;
    assert.deepEqual(alarm(30, ctx), { kind: "set-payload", cmd: 1202, payload: { time_out: 30, type: 10, channel: 3, username: "x" } });
    assert.equal(alarm(0, ctx).kind, "set-payload");
    assert.equal(alarm(30, { stationDeviceType: 1 }).kind, "p2p-int-string");
    assert.equal(alarm(30, { stationDeviceType: 27, channel: 0 }).kind, "set-payload");
    process.env.NVR_SIREN_PORTAL = "0";
    assert.equal(alarm(30, ctx).kind, "p2p-int-string");
  } finally {
    if (prev === undefined) delete process.env.NVR_SIREN_PORTAL;
    else process.env.NVR_SIREN_PORTAL = prev;
  }
});

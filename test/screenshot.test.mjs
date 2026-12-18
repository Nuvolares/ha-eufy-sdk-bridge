// "Take screenshot" stores a fresh still as the camera's last screen and announces it - only when asked.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

import { takeScreenshot } from "../src/screenshot.mjs";

function ctxWith(cam) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shot-"));
  const sent = [];
  return {
    dir,
    sent,
    ctx: {
      eventImageDir: dir,
      eventLog: () => {},
      broadcast: (m) => sent.push(m),
      eufy: { getDevice: async () => ({ camera: () => cam }) },
    },
  };
}

test("a screenshot is kept as last-live-<sn>.jpg and broadcast as lastScreenUpdated", async () => {
  const { ctx, dir, sent } = ctxWith({ snapshotLive: async () => ({ jpeg: Buffer.from("FRESH") }) });
  assert.deepEqual(await takeScreenshot(ctx, "CAM1"), { bytes: 5 });
  assert.equal(fs.readFileSync(path.join(dir, "last-live-CAM1.jpg"), "utf8"), "FRESH");
  assert.deepEqual(sent, [{ event: "lastScreenUpdated", deviceSn: "CAM1" }]);
});

test("no picture from the camera keeps the old last screen and announces nothing", async () => {
  let calls = 0;
  const { ctx, dir, sent } = ctxWith({
    snapshotLive: async () => {
      calls++;
      return { jpeg: undefined };
    },
  });
  fs.writeFileSync(path.join(dir, "last-live-CAM1.jpg"), "OLD");
  await assert.rejects(takeScreenshot(ctx, "CAM1"), /no picture/);
  assert.equal(fs.readFileSync(path.join(dir, "last-live-CAM1.jpg"), "utf8"), "OLD");
  assert.deepEqual(sent, []);
  assert.equal(calls, 2);
});

test("a camera too slow for the first try gets a second, longer one", async () => {
  const opts = [];
  const { ctx, dir, sent } = ctxWith({
    snapshotLive: async (o) => {
      opts.push(o);
      if (opts.length === 1) throw new Error("live stream failed to start (warm-timeout)");
      return { jpeg: Buffer.from("AWAKE") };
    },
  });
  assert.deepEqual(await takeScreenshot(ctx, "CAM1"), { bytes: 5 });
  assert.deepEqual(opts, [undefined, { timeoutMs: 40000 }]);
  assert.equal(fs.readFileSync(path.join(dir, "last-live-CAM1.jpg"), "utf8"), "AWAKE");
  assert.deepEqual(sent, [{ event: "lastScreenUpdated", deviceSn: "CAM1" }]);
});

test("two failed tries report the camera's own error", async () => {
  const { ctx } = ctxWith({
    snapshotLive: async () => {
      throw new Error("warm-timeout");
    },
  });
  await assert.rejects(takeScreenshot(ctx, "CAM1"), /warm-timeout/);
});

test("a device without a camera is refused", async () => {
  const { ctx } = ctxWith(undefined);
  await assert.rejects(takeScreenshot(ctx, "HUB1"), /no camera/);
});

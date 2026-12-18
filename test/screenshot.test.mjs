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

test("the first try waits out the NVR warm-up; a quick failure gets a second try in the time left", async () => {
  const opts = [];
  let clock = 0;
  const { ctx, dir, sent } = ctxWith({
    snapshotLive: async (o) => {
      opts.push(o);
      if (opts.length === 1) {
        clock += 5000; // the call dropped after 5 s
        throw new Error("live stream failed to start (source-error)");
      }
      return { jpeg: Buffer.from("AWAKE") };
    },
  });
  ctx.now = () => clock;
  assert.deepEqual(await takeScreenshot(ctx, "CAM1"), { bytes: 5 });
  assert.deepEqual(opts, [{ timeoutMs: 55000 }, { timeoutMs: 55000 }]);
  assert.equal(fs.readFileSync(path.join(dir, "last-live-CAM1.jpg"), "utf8"), "AWAKE");
  assert.deepEqual(sent, [{ event: "lastScreenUpdated", deviceSn: "CAM1" }]);
});

test("no second try when the first used up the time Home Assistant waits", async () => {
  let calls = 0;
  let clock = 0;
  const { ctx } = ctxWith({
    snapshotLive: async (o) => {
      calls++;
      clock += o.timeoutMs + 1000; // gave up after its whole wait
      throw new Error("no clean keyframe");
    },
  });
  ctx.now = () => clock;
  await assert.rejects(takeScreenshot(ctx, "CAM1"), /no clean keyframe/);
  assert.equal(calls, 1);
});

test("the second try only gets what is left of the budget", async () => {
  const opts = [];
  let clock = 0;
  const { ctx } = ctxWith({
    snapshotLive: async (o) => {
      opts.push(o);
      clock += opts.length === 1 ? 40000 : 0;
      if (opts.length === 1) throw new Error("source-error");
      return { jpeg: Buffer.from("X") };
    },
  });
  ctx.now = () => clock;
  await takeScreenshot(ctx, "CAM1");
  assert.deepEqual(opts, [{ timeoutMs: 55000 }, { timeoutMs: 30000 }]);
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

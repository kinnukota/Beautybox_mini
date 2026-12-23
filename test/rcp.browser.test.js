"use strict";

const assert = require("assert");
const rcp = require("../public/js/rcp");

function run() {
  const frame = rcp.startAutoInventoryFrame();
  assert.strictEqual(frame[0], 0x7c);
  assert.strictEqual(frame[3], 0x20);
  assert.strictEqual(frame[4], 0x01);
  assert.strictEqual(rcp.checksum(frame.subarray(0, frame.length - 1)), frame[frame.length - 1]);

  const stop = rcp.stopAutoInventoryFrame();
  assert.strictEqual(stop[3], 0x21);
  assert.strictEqual(stop[4], 0x01);
  const identify = rcp.identifyMultipleFrame();
  assert.strictEqual(identify[3], 0x11);
  assert.strictEqual(identify[4], 0x32);

  const parser = rcp.createParser();
  const info = Uint8Array.from([
    0x00, 0x30, 0x00,
    0xe2, 0x80, 0x69, 0x15, 0x00, 0x00, 0x50, 0x1d, 0xa9, 0x12, 0x11, 0xea,
    0xbc,
  ]);
  const body = Uint8Array.from([0xcc, 0xff, 0xff, 0x20, 0x05, info.length, ...info]);
  const reply = Uint8Array.from([...body, rcp.checksum(body)]);
  const events = parser.push(reply);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, "tag");
  assert.strictEqual(events[0].epc, "E28069150000501DA91211EA");

  console.log("browser rcp tests passed");
}

run();

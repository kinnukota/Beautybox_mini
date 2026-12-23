const assert = require("assert");
const { classifyRead, emptyModel, stepPresence, markMissing } = require("../src/engine");

const known = new Set(["AAAAAAAAAAAAAAAAAAAAAAAA", "BBBBBBBBBBBBBBBBBBBBBBBB"]);
const opts = {
  timeoutMs: 5000,
  cooldownMs: 1000,
  isKnown: (epc) => known.has(epc),
};

function run() {
  const noisy = classifyRead("noise-zz", 24);
  assert.strictEqual(noisy.ok, false);

  const prefixed = classifyRead("EPC:AAAAAAAAAAAAAAAAAAAAAAAA\r", 24);
  assert.deepStrictEqual(prefixed, { ok: true, epc: "AAAAAAAAAAAAAAAAAAAAAAAA" });

  let model = emptyModel();
  let step = stepPresence(model, "AAAAAAAAAAAAAAAAAAAAAAAA", 1000, opts);
  assert.deepStrictEqual(step.events.map((e) => e.type), ["added"]);
  model = step.model;

  step = stepPresence(model, "AAAAAAAAAAAAAAAAAAAAAAAA", 1500, opts);
  assert.deepStrictEqual(step.events, []);
  model = step.model;

  step = stepPresence(model, "CCCCCCCCCCCCCCCCCCCCCCCC", 1600, opts);
  assert.strictEqual(step.events[0].type, "unknown");
  assert.strictEqual(step.model.inBox.length, 1);
  model = step.model;

  step = stepPresence(model, null, 1500 + 5000, opts);
  assert.deepStrictEqual(step.events.map((e) => e.type), ["removed"]);
  model = step.model;
  assert.ok(model.cooldown.AAAAAAAAAAAAAAAAAAAAAAAA > 6500);

  step = stepPresence(model, "AAAAAAAAAAAAAAAAAAAAAAAA", 7000, opts);
  assert.deepStrictEqual(step.events, []);

  step = stepPresence(model, "AAAAAAAAAAAAAAAAAAAAAAAA", 7600, opts);
  assert.deepStrictEqual(step.events.map((e) => e.type), ["added"]);

  const missing = markMissing({
    inBox: ["BBBBBBBBBBBBBBBBBBBBBBBB"],
    lastSeen: { BBBBBBBBBBBBBBBBBBBBBBBB: 1 },
    cooldown: {},
  });
  assert.strictEqual(missing.events[0].type, "missing");
  assert.deepStrictEqual(missing.model.inBox, []);

  console.log("engine tests passed");
}

run();

"use strict";

const assert = require("assert");
const crypto = require("crypto");
const { verifySignature } = require("../src/razorpayWebhook");

const body = Buffer.from('{"event":"payment_link.paid"}');
const secret = "test-webhook-signing-secret";
const signature = crypto.createHmac("sha256", secret).update(body).digest("hex");

assert.strictEqual(verifySignature(body, signature, secret), true);
assert.strictEqual(verifySignature(Buffer.from(`${body.toString()} `), signature, secret), false);
assert.strictEqual(verifySignature(body, "invalid", secret), false);
assert.strictEqual(verifySignature(body, signature, ""), false);

console.log("Razorpay webhook tests passed");

"use strict";

const assert = require("assert");
const { createCounter } = require("../src/counter");

const EPC = "AAAAAAAAAAAAAAAAAAAAAAAA";

async function run() {
  let stock = 1;
  let paymentRequests = 0;
  const recordedSale = [];
  const counter = createCounter({
    productFor: () => ({ epc: EPC, name: "Test product", stock }),
    priceOf: () => 100,
    recordSale: (...details) => {
      stock -= 1;
      recordedSale.push(details);
    },
    createPayment: async () => {
      paymentRequests += 1;
      return {
        image: "qr",
        provider: "razorpay",
        linkId: "plink_test",
        poll: false,
        canConfirm: false,
        expiresAt: "2030-01-01T00:05:00.000Z",
      };
    },
  });

  const payment = await counter.take(EPC);
  assert.strictEqual(payment.screen, "pay");
  assert.strictEqual(payment.product.canConfirm, false);
  assert.strictEqual(payment.product.expiresAt, "2030-01-01T00:05:00.000Z");
  assert.strictEqual(payment.product.linkId, "plink_test");
  assert.strictEqual(payment.product.poll, false);
  assert.strictEqual(paymentRequests, 1);
  assert.strictEqual(counter.confirmPayment("plink_test"), true);
  assert.strictEqual(counter.snapshot().screen, "thanks");
  assert.strictEqual(stock, 0);
  assert.strictEqual(recordedSale[0][0], EPC);
  assert.strictEqual(recordedSale[0][1], "plink_test");
  assert.strictEqual(recordedSale[0][2], "razorpay");
  assert.strictEqual(counter.confirmPayment("plink_test"), false);
  assert.strictEqual(stock, 0);
  counter.stop();

  const unavailableCounter = createCounter({
    productFor: () => ({ epc: EPC, name: "Sold out product", stock: 0 }),
    priceOf: () => 100,
    recordSale: () => assert.fail("out-of-stock product must not be recorded as sold"),
    createPayment: async () => assert.fail("payment must not be started for an out-of-stock product"),
  });
  const unavailable = await unavailableCounter.take(EPC);
  assert.strictEqual(unavailable.screen, "out-of-stock");
  assert.match(unavailable.message, /out of stock/i);
  unavailableCounter.stop();

  console.log("counter tests passed");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

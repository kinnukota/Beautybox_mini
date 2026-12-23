"use strict";

const rcp = require("./rcp");
const hidReader = require("./hidReader");

const MISSING_MS = 5000;
const LEARN_MS = 2000;
const RETURN_MS = 1500;
const THANKS_MS = 5500;
const QR_VALID_MS = 120000;

function createCounter(deps) {
  const tags = new Map();
  const baseline = new Set();
  const handled = new Set();
  const returnedSince = new Map();
  let phase = "idle";
  let port = null;
  let parser = rcp.createParser();
  let inbox = [];
  let pollTimer = null;
  let idleTimer = null;
  let burstStopTimer = null;
  let scanPeriod = 0;
  let missingTimer = null;
  let stallTimer = null;
  let readerParams = null;
  let inventoryLock = Promise.resolve();
  let learnTimer = null;
  let thanksTimer = null;
  let saleTimer = null;
  let payTimer = null;
  let retryTimer = null;
  let starting = false;
  let reader = { connected: false, label: "", error: "", inventory: "off" };
  let sale = null;
  let allGoneSince = 0;
  let lastTag = "";
  let lastRaw = "";
  let lastRawAt = 0;

  function presentCount() {
    const now = Date.now();
    let count = 0;
    for (const epc of baseline) {
      if (now - (tags.get(epc) || 0) <= MISSING_MS) count += 1;
    }
    return count;
  }

  function snapshot() {
    const paying = sale && (sale.screen === "pay" || sale.screen === "thanks");
    return {
      screen: sale && sale.screen === "out-of-stock" ? sale.screen : paying ? sale.screen : "home",
      unknownEpc: sale && sale.screen === "unknown" ? sale.epc : "",
      message: sale && sale.screen === "out-of-stock" ? sale.message : "",
      reader: {
        connected: reader.connected,
        label: reader.label,
        error: reader.error,
        inventory: reader.inventory,
        phase,
        inBox: presentCount(),
        lastTag,
        lastRaw,
        lastRawAt,
      },
      product: paying
        ? {
            epc: sale.epc,
            name: sale.name,
            category: sale.category,
            photo: sale.photo,
            amount: sale.amount,
            image: sale.image,
            provider: sale.provider,
            linkId: sale.linkId || "",
            expiresAt: sale.expiresAt || "",
            poll: Boolean(sale.poll),
            message: sale.message,
            canConfirm: sale.screen === "pay" && sale.canConfirm,
          }
        : null,
    };
  }

  function onTag(epc) {
    const id = String(epc || "").toUpperCase();
    if (!/^[0-9A-F]{8,64}$/.test(id)) return;
    tags.set(id, Date.now());
    if (phase === "learning") baseline.add(id);
    if (phase !== "watching") return;

    if (!baseline.has(id) && !handled.has(id)) baseline.add(id);
    syncInventory();

    if (sale && sale.screen === "pay" && sale.epc === id) {
      cancelSale();
      return;
    }

    if (handled.has(id)) {
      const since = returnedSince.get(id) || Date.now();
      if (!returnedSince.has(id)) returnedSince.set(id, since);
      else if (Date.now() - since >= RETURN_MS) {
        handled.delete(id);
        returnedSince.delete(id);
      }
    }
  }

  function missingMs() {
    const base = typeof deps.missingMs === "function" ? deps.missingMs() : MISSING_MS;
    const extra = Math.max(0, presentCount() - 1) * 400;
    return Math.min(12000, Math.max(1000, base) + extra);
  }

  function checkMissing() {
    if (phase !== "watching") return;
    const now = Date.now();
    const limit = missingMs();
    const missing = [];
    let present = 0;
    for (const epc of baseline) {
      if (now - (tags.get(epc) || 0) <= limit) {
        present += 1;
        continue;
      }
      returnedSince.delete(epc);
      if (!handled.has(epc)) missing.push(epc);
    }
    if (sale && (sale.screen === "pay" || sale.screen === "thanks")) {
      syncInventory();
      return;
    }
    if (missing.length > 1 && present === 0 && baseline.size > 1) {
      if (!allGoneSince) allGoneSince = now;
      if (now - allGoneSince < limit) {
        syncInventory();
        return;
      }
    } else {
      allGoneSince = 0;
    }
    if (missing.length) {
      handled.add(missing[0]);
      beginSale(missing[0]);
    }
    syncInventory();
  }

  async function beginSale(epc) {
    const id = String(epc || "").toUpperCase();
    if (sale && (sale.screen === "pay" || sale.screen === "thanks")) {
      if (sale.epc === id) return snapshot();
      cancelSale();
    }
    const product = deps.productFor(id);
    if (!product) {
      sale = { screen: "unknown", epc: id, at: Date.now() };
      clearTimeout(saleTimer);
      saleTimer = setTimeout(() => {
        if (sale && sale.screen === "unknown" && sale.epc === id) {
          sale = null;
          syncInventory();
        }
      }, 8000);
      syncInventory();
      return snapshot();
    }
    if (Number(product.stock) <= 0) {
      sale = { screen: "out-of-stock", epc: id, message: `${product.name} is out of stock.` };
      clearTimeout(saleTimer);
      saleTimer = setTimeout(() => {
        if (sale && sale.screen === "out-of-stock" && sale.epc === id) {
          sale = null;
          syncInventory();
        }
      }, 8000);
      return snapshot();
    }
    syncInventory();
    clearTimeout(saleTimer);
    clearInterval(payTimer);
    clearTimeout(thanksTimer);
    sale = {
      screen: "pay",
      epc: id,
      name: product.name,
      category: product.category || "",
      photo: product.photo || "",
      amount: deps.priceOf(product),
      image: "",
      provider: "",
      linkId: "",
      expiresAt: "",
      poll: false,
      canConfirm: false,
      message: "Preparing the QR…",
    };
    try {
      const qr = await deps.createPayment(product, sale.amount);
      if (!sale || sale.epc !== id || sale.screen !== "pay") return snapshot();
      sale.image = qr.image || "";
      sale.provider = qr.provider || "";
      sale.linkId = qr.linkId || "";
      sale.expiresAt = qr.expiresAt || new Date(Date.now() + QR_VALID_MS).toISOString();
      sale.poll = Boolean(qr.poll);
      sale.canConfirm = Boolean(qr.canConfirm);
      sale.message = qr.message || "Scan to pay";
      clearTimeout(saleTimer);
      const expiresIn = Date.parse(sale.expiresAt) - Date.now();
      saleTimer = setTimeout(() => {
        if (sale && sale.epc === id && sale.screen === "pay") cancelSale();
      }, Number.isFinite(expiresIn) ? Math.min(QR_VALID_MS, Math.max(0, expiresIn)) : QR_VALID_MS);
      if (sale.linkId && deps.paymentSettled && deps.paymentSettled(sale.linkId)) markPaid();
      else if (sale.poll && sale.linkId) watchPayment(sale.linkId, id);
    } catch (err) {
      if (sale && sale.epc === id && sale.screen === "pay") sale.message = err.message;
    }
    return snapshot();
  }

  function watchPayment(linkId, epc) {
    clearInterval(payTimer);
    payTimer = setInterval(async () => {
      if (!sale || sale.linkId !== linkId || sale.screen !== "pay") {
        clearInterval(payTimer);
        return;
      }
      try {
        const status = await deps.paymentStatus(linkId);
        if (status === "paid" && sale && sale.epc === epc) markPaid();
      } catch (err) {
        if (sale && sale.linkId === linkId) sale.message = err.message;
      }
    }, 2500);
  }

  function markPaid() {
    if (!sale || sale.screen !== "pay") return snapshot();
    deps.recordSale(sale.epc, sale.linkId, sale.provider);
    sale.screen = "thanks";
    sale.message = "";
    clearInterval(payTimer);
    clearTimeout(saleTimer);
    clearTimeout(thanksTimer);
    thanksTimer = setTimeout(() => {
      sale = null;
      syncInventory();
    }, THANKS_MS);
    return snapshot();
  }

  function cancelSale() {
    clearInterval(payTimer);
    clearTimeout(saleTimer);
    clearTimeout(thanksTimer);
    if (sale && sale.epc) handled.delete(sale.epc);
    sale = null;
    syncInventory();
    return snapshot();
  }

  function confirmPayment(linkId) {
    if (!sale || sale.screen !== "pay" || sale.linkId !== linkId) return false;
    markPaid();
    return true;
  }

  function onFrame(event) {
    if (event.type === "tag") {
      lastTag = event.epc;
      lastRawAt = Date.now();
      onTag(event.epc);
    }
    else {
      inbox.push(event);
      if (inbox.length > 40) inbox.shift();
    }
  }

  function onBytes(chunk) {
    lastRaw = Buffer.from(chunk).toString("hex").toUpperCase();
    lastRawAt = Date.now();
    parser.push(chunk).forEach(onFrame);
  }

  function writeFrame(frame) {
    return new Promise((resolve, reject) => {
      if (!port || !port.isOpen) {
        reject(new Error("Reader is not connected."));
        return;
      }
      port.write(frame, (error) => (error ? reject(error) : resolve()));
    });
  }

  function waitFrame(predicate, timeoutMs) {
    const start = Date.now();
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        const index = inbox.findIndex(predicate);
        if (index >= 0) {
          clearInterval(timer);
          resolve(inbox.splice(index, 1)[0]);
          return;
        }
        if (Date.now() - start >= timeoutMs) {
          clearInterval(timer);
          resolve(null);
        }
      }, 40);
    });
  }

  function housekeeping() {
    if (!missingTimer) missingTimer = setInterval(checkMissing, 400);
    if (!stallTimer) {
      stallTimer = setInterval(() => {
        if (parser.buffered() > 0) parser.stall().forEach(onFrame);
      }, 400);
    }
  }

  function withInventoryLock(task) {
    inventoryLock = inventoryLock.then(task, task);
    return inventoryLock;
  }

  function tunedParams(params, workMode) {
    const next = Buffer.from(params);
    next[9] = workMode;
    next[18] = 0x20;
    next[19] = 0x00;
    if (next[10] < 20) next[10] = 50;
    return next;
  }

  async function loadParams() {
    inbox = [];
    await writeFrame(rcp.getParamsFrame());
    const frame = await waitFrame((item) => item.type === "params", 900);
    if (frame && frame.info && frame.info.length === 28) {
      readerParams = Buffer.from(frame.info);
      return readerParams;
    }
    return readerParams;
  }

  async function applyWorkMode(workMode) {
    const params = readerParams || await loadParams();
    if (!params || params.length !== 28) return false;
    const next = tunedParams(params, workMode);
    inbox = [];
    await writeFrame(rcp.setParamsFrame(next));
    await waitFrame((item) => item.type === "ack" && item.cid1 === 0x81, 800);
    const confirmed = await loadParams();
    if (confirmed && confirmed[9] === workMode) {
      readerParams = confirmed;
      return true;
    }
    readerParams = next;
    return Boolean(confirmed);
  }

  function stopIdleScan() {
    clearInterval(idleTimer);
    idleTimer = null;
  }

  function stopBurst() {
    clearTimeout(burstStopTimer);
    burstStopTimer = null;
    if (!port || !port.isOpen) return;
    port.write(rcp.stopAutoInventoryFrame(), () => {});
  }

  function runBurst() {
    if (!port || !port.isOpen) return;
    clearTimeout(burstStopTimer);
    port.write(rcp.stopAutoInventoryFrame(), () => {});
    port.write(rcp.identifyMultipleFrame(), () => {});
    port.write(rcp.startAutoInventoryFrame(), () => {});
    burstStopTimer = setTimeout(stopBurst, reader.inventory === "idle" ? 280 : 420);
  }

  async function holdCommandMode() {
    try {
      await writeFrame(rcp.stopAutoInventoryFrame());
    } catch (err) {
      reader.error = err.message;
    }
    try {
      await applyWorkMode(0x01);
    } catch (err) {
      reader.error = err.message;
    }
  }

  function setScanLoop(period, mode) {
    if (reader.inventory === mode && scanPeriod === period && pollTimer) return;
    stopIdleScan();
    clearInterval(pollTimer);
    scanPeriod = period;
    reader.inventory = mode;
    runBurst();
    pollTimer = setInterval(runBurst, period);
  }

  function needsActiveScan() {
    if (phase === "learning") return true;
    if (sale && (sale.screen === "pay" || sale.screen === "thanks" || sale.screen === "unknown")) return true;
    return presentCount() > 0;
  }

  async function startInventory() {
    if (!port || !port.isOpen) return;
    if (reader.inventory === "watch" && pollTimer) return;
    reader.inventory = "starting";
    await holdCommandMode();
    setScanLoop(800, "watch");
    reader.error = "";
  }

  async function pauseInventory() {
    if (!port || !port.isOpen) return;
    if (reader.inventory === "idle" && pollTimer) return;
    await holdCommandMode();
    setScanLoop(1600, "idle");
  }

  function syncInventory() {
    if (!port || !port.isOpen || phase === "idle") return;
    if (needsActiveScan()) withInventoryLock(startInventory);
    else if (phase === "watching") withInventoryLock(pauseInventory);
  }

  function arm() {
    phase = "learning";
    baseline.clear();
    handled.clear();
    returnedSince.clear();
    clearTimeout(learnTimer);
    learnTimer = setTimeout(() => {
      if (phase !== "learning") return;
      phase = "watching";
      syncInventory();
    }, LEARN_MS);
  }

  async function connectFirst() {
    if (starting || (port && port.isOpen)) return;
    const devices = hidReader.listHidPorts();
    if (!devices.length) {
      reader.connected = false;
      reader.label = "";
      reader.inventory = "off";
      reader.error = "Plug in the USB reader. Close RFID Reader Demo so it releases the device.";
      return;
    }
    starting = true;
    try {
      parser = rcp.createParser();
      inbox = [];
      port = hidReader.openHid(devices[0].path);
      port.on("data", onBytes);
      port.on("error", (error) => {
        reader.error = error.message;
      });
      port.on("close", () => {
        stopBurst();
        reader.connected = false;
        reader.inventory = "off";
        phase = "idle";
        port = null;
      });
      reader.connected = true;
      reader.label = devices[0].friendlyName || "RFID Reader USB";
      reader.error = "";
      housekeeping();
      try {
        await writeFrame(rcp.getInfoFrame());
        const info = await waitFrame((frame) => frame.type === "info", 800);
        if (info && info.text) reader.label = info.text;
      } catch (err) {
        reader.error = err.message;
      }
      readerParams = null;
      reader.inventory = "off";
      scanPeriod = 0;
      await holdCommandMode();
      await startInventory();
      arm();
    } catch (err) {
      reader.connected = false;
      reader.error = err.message;
      port = null;
    } finally {
      starting = false;
    }
  }

  function start() {
    housekeeping();
    connectFirst();
    clearInterval(retryTimer);
    retryTimer = setInterval(() => {
      if (!port || !port.isOpen) connectFirst();
    }, 8000);
  }

  function stop() {
    stopBurst();
    stopIdleScan();
    clearInterval(pollTimer);
    clearInterval(missingTimer);
    clearInterval(stallTimer);
    clearInterval(payTimer);
    clearInterval(retryTimer);
    clearTimeout(learnTimer);
    clearTimeout(saleTimer);
    clearTimeout(thanksTimer);
    if (port && port.isOpen) {
      try { port.close(() => {}); } catch (err) { /* already closed */ }
    }
    port = null;
  }

  return { snapshot, take: beginSale, markPaid, confirmPayment, cancelSale, start, stop };
}

module.exports = { createCounter };

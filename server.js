"use strict";

const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const QRCode = require("qrcode");
const { createCounter } = require("./src/counter");
const { verifySignature } = require("./src/razorpayWebhook");

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const ON_VERCEL = Boolean(process.env.VERCEL);

function canWriteDir(dir) {
  try {
    fs.mkdirSync(path.join(dir, "photos"), { recursive: true });
    const probe = path.join(dir, ".write-test");
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveDataDir() {
  const local = path.join(ROOT, "data");
  if (!ON_VERCEL && canWriteDir(local)) return local;
  const tmp = path.join(os.tmpdir(), "beautybox-smartbox");
  fs.mkdirSync(path.join(tmp, "photos"), { recursive: true });
  return tmp;
}

const DATA = resolveDataDir();
const STORE = path.join(DATA, "store.json");
const PHOTOS = path.join(DATA, "photos");
const PORT_FILE = path.join(DATA, "port.txt");

function ensureDataDirs() {
  fs.mkdirSync(PHOTOS, { recursive: true });
}

ensureDataDirs();

let resolveReady;
const appReady = new Promise((resolve) => {
  resolveReady = resolve;
});

const secrets = { keySecret: "", webhookSecret: "", razorpayWebhookSecret: "" };

function defaultStore() {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync("smartbox", salt, 32).toString("hex");
  return {
    settings: {
      staff: { username: "staff", passwordHash: `${salt}:${hash}` },
      payments: {
        razorpayEnabled: false,
        keyId: "",
        keySecret: "",
        razorpayWebhookSecret: "",
        nameOnQr: "BeautyPOD",
        qrValidMin: 2,
        upiId: "",
      },
      reader: {
        mode: "auto",
        baud: 9600,
        epcLength: 24,
        rfPowerDbm: 26,
        buzzerMuted: false,
      },
      presence: { absentTimeoutSec: 5, cooldownSec: 1 },
      webhook: { url: "", secret: "", imageMode: "none" },
      location: {
        locationId: "LOC-001",
        locationName: "My Store",
        boxId: "BOX-01",
        deviceId: "smartbox-pc-01",
        includeGps: false,
        perLocationPrices: false,
      },
      display: { keepScreenOn: true },
    },
    products: [],
    events: [],
    paymentLinks: [],
  };
}

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(STORE, "utf8"));
    const base = defaultStore();
    parsed.settings = Object.assign(base.settings, parsed.settings || {});
    parsed.settings.payments = Object.assign(base.settings.payments, parsed.settings.payments || {});
    parsed.settings.reader = Object.assign(base.settings.reader, parsed.settings.reader || {});
    parsed.settings.presence = Object.assign(base.settings.presence, parsed.settings.presence || {});
    parsed.settings.webhook = Object.assign(base.settings.webhook, parsed.settings.webhook || {});
    parsed.settings.location = Object.assign(base.settings.location, parsed.settings.location || {});
    parsed.settings.display = Object.assign(base.settings.display, parsed.settings.display || {});
    parsed.settings.staff = Object.assign(base.settings.staff, parsed.settings.staff || {});
    parsed.products = Array.isArray(parsed.products) ? parsed.products : [];
    parsed.products.forEach((product) => {
      if (!Number.isInteger(product.stock) || product.stock < 0) product.stock = 1;
    });
    parsed.events = Array.isArray(parsed.events) ? parsed.events : [];
    parsed.paymentLinks = Array.isArray(parsed.paymentLinks) ? parsed.paymentLinks : [];
    return parsed;
  } catch (err) {
    if (err.code !== "ENOENT") console.error("Store reset:", err.message);
    const fresh = defaultStore();
    writeStore(fresh);
    return fresh;
  }
}

let store;
store = readStore();

function loadEnvFile(filename) {
  const envPath = path.isAbsolute(filename) ? filename : path.join(ROOT, filename);
  try {
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!match || process.env[match[1]] != null) continue;
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch (err) {
    if (err.code !== "ENOENT") console.error(`Could not load ${filename}:`, err.message);
  }
}

function envRazorpay() {
  return {
    keyId: cleanText(process.env.RAZORPAY_LIVE_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID, 80),
    keySecret: String(process.env.RAZORPAY_LIVE_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET || "").trim(),
  };
}

function razorpayAuth() {
  const env = envRazorpay();
  return {
    keyId: store.settings.payments.keyId || env.keyId,
    keySecret: secrets.keySecret || env.keySecret,
  };
}

function razorpayReady() {
  const auth = razorpayAuth();
  return Boolean(auth.keyId && auth.keySecret && (store.settings.payments.razorpayEnabled || envRazorpay().keyId));
}

loadEnvFile(".env.local");
loadEnvFile(path.join(ROOT, "..", ".env.local"));

function writeStore(next) {
  store = next;
  try {
    ensureDataDirs();
    const tmp = STORE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2));
    fs.renameSync(tmp, STORE);
  } catch (err) {
    console.error("Could not persist store:", err.message);
  }
}

function ps(script, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 20000, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message || "").trim()));
        else resolve(String(stdout || "").trim());
      }
    );
    child.stdin.write(input == null ? "" : String(input));
    child.stdin.end();
  });
}

function encodePlainSecret(plain) {
  return `plain:${Buffer.from(String(plain), "utf8").toString("base64")}`;
}

async function protectSecret(plain) {
  if (!plain) return "";
  if (process.platform !== "win32") return encodePlainSecret(plain);
  const script = [
    "$b64 = [Console]::In.ReadToEnd().Trim()",
    "$plain = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b64))",
    "$sec = ConvertTo-SecureString -String $plain -AsPlainText -Force",
    "ConvertFrom-SecureString -SecureString $sec",
  ].join("; ");
  try {
    const enc = await ps(script, Buffer.from(plain, "utf8").toString("base64"));
    return `dpapi:${enc}`;
  } catch (err) {
    console.error("Could not encrypt secret with Windows DPAPI:", err.message);
    return encodePlainSecret(plain);
  }
}

async function revealSecret(stored) {
  if (!stored) return "";
  if (stored.startsWith("plain:")) return Buffer.from(stored.slice(6), "base64").toString("utf8");
  if (!stored.startsWith("dpapi:")) return "";
  const script = [
    "$enc = [Console]::In.ReadToEnd()",
    "$sec = ConvertTo-SecureString -String $enc",
    "$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)",
    "try { $text = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }",
    "[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text))",
  ].join("; ");
  const b64 = await ps(script, stored.slice(6));
  return Buffer.from(b64, "base64").toString("utf8");
}

async function unlockSecrets() {
  try {
    secrets.keySecret = await revealSecret(store.settings.payments.keySecret);
    secrets.webhookSecret = await revealSecret(store.settings.webhook.secret);
    secrets.razorpayWebhookSecret = await revealSecret(store.settings.payments.razorpayWebhookSecret);
  } catch (err) {
    console.error("Could not unlock saved secrets:", err.message);
  }

  const env = envRazorpay();
  if (env.keyId && env.keySecret && (!store.settings.payments.keyId || !secrets.keySecret)) {
    const next = JSON.parse(JSON.stringify(store));
    next.settings.payments.keyId = env.keyId;
    next.settings.payments.razorpayEnabled = true;
    next.settings.payments.keySecret = await protectSecret(env.keySecret);
    writeStore(next);
    secrets.keySecret = env.keySecret;
  } else if (env.keyId && env.keySecret) {
    secrets.keySecret = secrets.keySecret || env.keySecret;
    if (!store.settings.payments.razorpayEnabled) {
      const next = JSON.parse(JSON.stringify(store));
      next.settings.payments.razorpayEnabled = true;
      if (!next.settings.payments.keyId) next.settings.payments.keyId = env.keyId;
      writeStore(next);
    }
  }
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(String(password), salt, 32);
  const left = Buffer.from(hash, "hex");
  if (left.length !== check.length) return false;
  return crypto.timingSafeEqual(left, check);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 32).toString("hex");
  return `${salt}:${hash}`;
}

function publicState() {
  const payments = Object.assign({}, store.settings.payments);
  const webhook = Object.assign({}, store.settings.webhook);
  delete payments.keySecret;
  delete payments.razorpayWebhookSecret;
  delete webhook.secret;
  payments.keySecretSet = Boolean(secrets.keySecret || envRazorpay().keySecret);
  payments.razorpayEnabled = Boolean(payments.razorpayEnabled || razorpayReady());
  payments.razorpayWebhookSecretSet = Boolean(secrets.razorpayWebhookSecret);
  webhook.secretSet = Boolean(secrets.webhookSecret);
  return {
    settings: Object.assign({}, store.settings, {
      payments,
      webhook,
      staff: { username: store.settings.staff.username },
    }),
    products: store.products,
    events: store.events.slice(0, 500),
  };
}

function priceFor(product) {
  const loc = store.settings.location;
  if (loc.perLocationPrices && product.locationPrices && product.locationPrices[loc.locationId] != null) {
    return Number(product.locationPrices[loc.locationId]);
  }
  return Number(product.price) || 0;
}

function productByEpc(epc) {
  return store.products.find((item) => item.epc === epc) || null;
}

function recordPaidSale(epc, paymentLinkId, provider) {
  const next = JSON.parse(JSON.stringify(store));
  const paymentLink = paymentLinkId
    ? next.paymentLinks.find((item) => item.id === paymentLinkId)
    : null;
  if (paymentLinkId && !paymentLink) {
    throw Object.assign(new Error("Payment link is not registered with SmartBox"), { status: 404 });
  }
  if (paymentLink && paymentLink.epc !== epc) {
    throw Object.assign(new Error("Payment link does not match this product"), { status: 400 });
  }
  if (paymentLink && paymentLink.status === "paid") return;
  const product = next.products.find((item) => item.epc === epc);
  if (!product) throw Object.assign(new Error("Product is no longer in the catalogue"), { status: 404 });
  if (!Number.isInteger(product.stock) || product.stock <= 0) {
    throw Object.assign(new Error(`${product.name} is out of stock`), { status: 409 });
  }
  product.stock -= 1;
  const paidAt = new Date().toISOString();
  product.updatedAt = paidAt;
  if (paymentLink) {
    paymentLink.status = "paid";
    paymentLink.paidAt = paidAt;
  }
  const amount = paymentLink ? paymentLink.amount : priceFor(product);
  const payload = buildPayload("payment", product, {
    at: paidAt,
    epc,
    payment: {
      provider: provider || (paymentLink ? "razorpay" : "upi"),
      status: "paid",
      amount,
      paymentLinkId: paymentLinkId || null,
      stockRemaining: product.stock,
    },
  });
  const event = {
    id: crypto.randomUUID(),
    type: "payment",
    epc,
    productName: product.name,
    category: product.category,
    price: amount,
    status: store.settings.webhook.url ? "pending" : "skipped",
    error: "",
    at: paidAt,
    payload,
  };
  next.events.unshift(event);
  next.events = next.events.slice(0, 1000);
  writeStore(next);
  if (store.settings.webhook.url) dispatchPaymentEvent(event.id, payload);
}

function send(res, status, body, headers) {
  const payload = Buffer.from(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  const base = Object.assign(
    {
      "Content-Length": payload.length,
      "Cache-Control": "no-store",
    },
    headers || {}
  );
  if (!base["Content-Type"]) {
    base["Content-Type"] = typeof body === "string" || Buffer.isBuffer(body) ? "text/plain; charset=utf-8" : "application/json; charset=utf-8";
  }
  res.writeHead(status, base);
  res.end(payload);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Request is too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req, 8 * 1024 * 1024);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function cleanText(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

async function applySettings(patch) {
  const next = JSON.parse(JSON.stringify(store));
  const src = patch || {};
  if (src.payments) {
    const p = src.payments;
    if (typeof p.razorpayEnabled === "boolean") next.settings.payments.razorpayEnabled = p.razorpayEnabled;
    if (p.keyId != null) next.settings.payments.keyId = cleanText(p.keyId, 80);
    if (p.nameOnQr != null) next.settings.payments.nameOnQr = cleanText(p.nameOnQr, 40) || "BeautyPOD";
    if (p.qrValidMin != null) next.settings.payments.qrValidMin = Math.min(120, Math.max(1, Math.round(num(p.qrValidMin, 5))));
    if (p.upiId != null) next.settings.payments.upiId = cleanText(p.upiId, 80);
    if (p.keySecret) {
      const protectedSecret = await protectSecret(String(p.keySecret));
      secrets.keySecret = String(p.keySecret);
      next.settings.payments.keySecret = protectedSecret;
    }
    if (p.razorpayWebhookSecret) {
      const protectedSecret = await protectSecret(String(p.razorpayWebhookSecret));
      secrets.razorpayWebhookSecret = String(p.razorpayWebhookSecret);
      next.settings.payments.razorpayWebhookSecret = protectedSecret;
    }
    if (p.clearKeySecret) {
      secrets.keySecret = "";
      next.settings.payments.keySecret = "";
    }
    if (p.clearRazorpayWebhookSecret) {
      secrets.razorpayWebhookSecret = "";
      next.settings.payments.razorpayWebhookSecret = "";
    }
  }
  if (src.reader) {
    const mode = src.reader.mode;
    if (["auto", "raw-hid", "hid-keyboard"].includes(mode)) next.settings.reader.mode = mode;
    const baud = Number(src.reader.baud);
    if ([9600, 19200, 38400, 57600, 115200].includes(baud)) next.settings.reader.baud = baud;
    if (src.reader.epcLength != null) {
      const len = Math.round(num(src.reader.epcLength, 24));
      next.settings.reader.epcLength = Math.min(64, Math.max(8, len));
    }
    if (src.reader.rfPowerDbm != null) {
      next.settings.reader.rfPowerDbm = Math.min(30, Math.max(5, Math.round(num(src.reader.rfPowerDbm, 26))));
    }
    if (typeof src.reader.buzzerMuted === "boolean") next.settings.reader.buzzerMuted = src.reader.buzzerMuted;
  }
  if (src.presence) {
    if (src.presence.absentTimeoutSec != null) {
      next.settings.presence.absentTimeoutSec = Math.min(30, Math.max(1, num(src.presence.absentTimeoutSec, 5)));
    }
    if (src.presence.cooldownSec != null) {
      next.settings.presence.cooldownSec = Math.min(15, Math.max(0.2, num(src.presence.cooldownSec, 1)));
    }
  }
  if (src.webhook) {
    if (src.webhook.url != null) next.settings.webhook.url = cleanText(src.webhook.url, 500);
    if (["none", "thumbnail", "url"].includes(src.webhook.imageMode)) next.settings.webhook.imageMode = src.webhook.imageMode;
    if (src.webhook.secret) {
      const protectedSecret = await protectSecret(String(src.webhook.secret));
      secrets.webhookSecret = String(src.webhook.secret);
      next.settings.webhook.secret = protectedSecret;
    }
    if (src.webhook.clearSecret) {
      secrets.webhookSecret = "";
      next.settings.webhook.secret = "";
    }
  }
  if (src.location) {
    const loc = src.location;
    if (loc.locationId != null) next.settings.location.locationId = cleanText(loc.locationId, 40) || "LOC-001";
    if (loc.locationName != null) next.settings.location.locationName = cleanText(loc.locationName, 60) || "My Store";
    if (loc.boxId != null) next.settings.location.boxId = cleanText(loc.boxId, 40) || "BOX-01";
    if (loc.deviceId != null) next.settings.location.deviceId = cleanText(loc.deviceId, 60) || "smartbox-pc-01";
    if (typeof loc.includeGps === "boolean") next.settings.location.includeGps = loc.includeGps;
    if (typeof loc.perLocationPrices === "boolean") next.settings.location.perLocationPrices = loc.perLocationPrices;
  }
  if (src.display && typeof src.display.keepScreenOn === "boolean") {
    next.settings.display.keepScreenOn = src.display.keepScreenOn;
  }
  if (src.staff) {
    if (src.staff.username) next.settings.staff.username = cleanText(src.staff.username, 40);
    if (src.staff.password) next.settings.staff.passwordHash = hashPassword(src.staff.password);
  }
  writeStore(next);
}

function snapshotProduct(product) {
  if (!product) return null;
  return {
    name: product.name,
    category: product.category,
    price: priceFor(product),
    epc: product.epc,
    stock: Number.isInteger(product.stock) ? product.stock : 0,
  };
}

function photoFile(product) {
  if (!product || !product.photo) return null;
  const name = path.basename(product.photo);
  const full = path.join(PHOTOS, name);
  return fs.existsSync(full) ? full : null;
}

function buildPayload(type, product, extra) {
  const loc = store.settings.location;
  const payload = {
    event: type,
    at: extra.at,
    epc: extra.epc || null,
    locationId: loc.locationId,
    locationName: loc.locationName,
    boxId: loc.boxId,
    deviceId: loc.deviceId,
    product: snapshotProduct(product),
  };
  if (loc.includeGps && extra.gps && Number.isFinite(extra.gps.lat) && Number.isFinite(extra.gps.lng)) {
    payload.gps = { lat: extra.gps.lat, lng: extra.gps.lng };
  }
  if (extra.payment) payload.payment = extra.payment;
  const mode = store.settings.webhook.imageMode;
  const file = photoFile(product);
  if (product && mode === "url" && file) {
    payload.product.imageUrl = `http://127.0.0.1:${currentPort}/photos/${path.basename(file)}`;
  }
  if (product && mode === "thumbnail" && file) {
    const buf = fs.readFileSync(file);
    if (buf.length <= 120000) {
      const ext = path.extname(file).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
      payload.product.imageBase64 = `data:${mime};base64,${buf.toString("base64")}`;
    } else {
      payload.product.imageOmitted = "Photo is larger than 120 KB";
    }
  }
  return payload;
}

async function postWebhook(payload) {
  const url = store.settings.webhook.url;
  if (!url) return { status: "skipped", error: "" };
  try {
    const headers = { "Content-Type": "application/json" };
    if (secrets.webhookSecret) headers["X-Webhook-Secret"] = secrets.webhookSecret;
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const text = await response.text();
      return { status: "failed", error: `HTTP ${response.status} ${text.slice(0, 180)}` };
    }
    return { status: "sent", error: "" };
  } catch (err) {
    return { status: "failed", error: err.message || "Webhook failed" };
  }
}

function dispatchPaymentEvent(eventId, payload) {
  postWebhook(payload).then((delivery) => {
    const next = JSON.parse(JSON.stringify(store));
    const event = next.events.find((item) => item.id === eventId);
    if (!event) return;
    event.status = delivery.status;
    event.error = delivery.error;
    writeStore(next);
  }).catch((err) => {
    console.error("Could not save payment webhook status:", err.message);
  });
}

async function addEvent(input) {
  const type = input.type;
  if (!["added", "removed", "unknown", "missing", "payment"].includes(type)) {
    throw Object.assign(new Error("Unknown event type"), { status: 400 });
  }
  const epc = cleanText(input.epc, 64).toUpperCase();
  const product = productByEpc(epc);
  const at = new Date().toISOString();
  const payload = await buildPayload(type, product, {
    at,
    epc,
    gps: input.gps,
    payment: input.payment || null,
  });
  const delivery = await postWebhook(payload);
  const event = {
    id: crypto.randomUUID(),
    type,
    epc,
    productName: product ? product.name : "",
    category: product ? product.category : "",
    price: product ? priceFor(product) : 0,
    status: delivery.status,
    error: delivery.error,
    at,
    payload,
  };
  const next = JSON.parse(JSON.stringify(store));
  next.events.unshift(event);
  next.events = next.events.slice(0, 1000);
  writeStore(next);
  return event;
}

function upiUrl(vpa, name, amount, note) {
  const params = new URLSearchParams({
    pa: vpa,
    pn: name || "BeautyPOD",
    am: amount.toFixed(2),
    cu: "INR",
    tn: note.slice(0, 50),
  });
  return `upi://pay?${params.toString()}`;
}

async function razorpayRequest(pathname, method, body) {
  const { keyId, keySecret } = razorpayAuth();
  if (!keyId || !keySecret) {
    throw Object.assign(new Error("Add the Razorpay key id and key secret first"), { status: 400 });
  }
  const auth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
  const response = await fetch(`https://api.razorpay.com${pathname}`, {
    method,
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: { description: text.slice(0, 180) } };
  }
  if (!response.ok) {
    const description = data.error && (data.error.description || data.error.reason);
    throw Object.assign(new Error(description || `Razorpay HTTP ${response.status}`), { status: 502 });
  }
  return data;
}

async function makePaymentQr(epc) {
  const product = productByEpc(epc);
  if (!product) throw Object.assign(new Error("That tag is not in the catalogue"), { status: 404 });
  const amount = priceFor(product);
  const payments = store.settings.payments;
  const minutes = 2;
  const razorpayCloseBy = Math.floor(Date.now() / 1000) + Math.max(120, minutes * 60);
  const expiresAt = new Date(Date.now() + minutes * 60000).toISOString();
  let provider = "upi";
  let image = "";
  let link = "";

  if (razorpayReady()) {
    const created = await razorpayRequest("/v1/payments/qr_codes", "POST", {
      type: "upi_qr",
      name: payments.nameOnQr || "BeautyPOD",
      usage: "single_use",
      fixed_amount: true,
      payment_amount: Math.round(amount * 100),
      description: product.name,
      close_by: razorpayCloseBy,
    });
    provider = "razorpay";
    image = created.image_url || "";
    link = created.id || "";
  } else if (payments.upiId) {
    link = upiUrl(payments.upiId, payments.nameOnQr, amount, product.name);
    const png = await QRCode.toBuffer(link, { width: 360, margin: 1 });
    image = `data:image/png;base64,${png.toString("base64")}`;
  } else {
    throw Object.assign(new Error("Turn on Razorpay or enter a UPI id"), { status: 400 });
  }

  return {
    provider,
    amount,
    productName: product.name,
    category: product.category,
    epc: product.epc,
    expiresAt,
    image,
    link,
    nameOnQr: payments.nameOnQr || "BeautyPOD",
  };
}

function backupObject() {
  const settings = JSON.parse(JSON.stringify(store.settings));
  settings.payments.keySecret = "";
  settings.payments.razorpayWebhookSecret = "";
  settings.webhook.secret = "";
  delete settings.staff.passwordHash;
  return {
    exportedAt: new Date().toISOString(),
    app: "BeautyPOD SmartBox for Windows",
    settings,
    products: store.products.map((product) => ({
      epc: product.epc,
      name: product.name,
      category: product.category,
      price: product.price,
      stock: product.stock,
      locationPrices: product.locationPrices || {},
      createdAt: product.createdAt,
    })),
  };
}

function restoreObject(data) {
  if (!data || !Array.isArray(data.products) || !data.settings) {
    throw Object.assign(new Error("That file is not a SmartBox backup"), { status: 400 });
  }
  const next = JSON.parse(JSON.stringify(store));
  const incoming = data.settings;
  const keepSecret = next.settings.payments.keySecret;
  const keepRazorpayWebhookSecret = next.settings.payments.razorpayWebhookSecret;
  const keepWebhook = next.settings.webhook.secret;
  const keepStaff = next.settings.staff;
  next.settings = Object.assign(next.settings, incoming);
  next.settings.payments = Object.assign(next.settings.payments, incoming.payments || {});
  next.settings.reader = Object.assign(next.settings.reader, incoming.reader || {});
  next.settings.presence = Object.assign(next.settings.presence, incoming.presence || {});
  next.settings.webhook = Object.assign(next.settings.webhook, incoming.webhook || {});
  next.settings.location = Object.assign(next.settings.location, incoming.location || {});
  next.settings.display = Object.assign(next.settings.display, incoming.display || {});
  next.settings.payments.keySecret = keepSecret;
  next.settings.payments.razorpayWebhookSecret = keepRazorpayWebhookSecret;
  next.settings.webhook.secret = keepWebhook;
  next.settings.staff = keepStaff;
  next.products = data.products.map((product) => {
    const epc = cleanText(product.epc, 64).toUpperCase();
    const existing = next.products.find((item) => item.epc === epc);
    return {
      epc,
      name: cleanText(product.name, 80),
      category: cleanText(product.category, 40),
      price: Math.max(0, num(product.price, 0)),
      stock: Number.isInteger(product.stock) && product.stock >= 0 ? product.stock : 1,
      locationPrices: product.locationPrices || {},
      photo: product.photo || (existing && existing.photo) || null,
      createdAt: product.createdAt || (existing && existing.createdAt) || new Date().toISOString(),
      updatedAt: product.updatedAt || new Date().toISOString(),
    };
  }).filter((product) => /^[0-9A-F]+$/.test(product.epc) && product.name);
  writeStore(next);
}

function saveProduct(input) {
  const epc = cleanText(input.epc, 64).toUpperCase();
  const expected = store.settings.reader.epcLength;
  if (!/^[0-9A-F]+$/.test(epc) || epc.length !== expected) {
    throw Object.assign(new Error(`EPC must be ${expected} hex characters`), { status: 400 });
  }
  const name = cleanText(input.name, 80);
  if (!name) throw Object.assign(new Error("Enter a product name"), { status: 400 });
  const category = cleanText(input.category, 40);
  if (!category) throw Object.assign(new Error("Choose a category"), { status: 400 });
  const price = num(input.price, NaN);
  if (!Number.isFinite(price) || price < 0) throw Object.assign(new Error("Enter a price in INR"), { status: 400 });
  const next = JSON.parse(JSON.stringify(store));
  const existing = next.products.find((item) => item.epc === epc);
  const stock = input.stock == null && existing ? existing.stock : num(input.stock, 1);
  if (!Number.isInteger(stock) || stock < 0) {
    throw Object.assign(new Error("Stock must be a whole number greater than or equal to zero"), { status: 400 });
  }
  const locationPrices = Object.assign({}, existing ? existing.locationPrices : {}, input.locationPrices || {});
  const record = {
    epc,
    name,
    category,
    price: Math.round(price * 100) / 100,
    stock,
    locationPrices,
    photo: existing ? existing.photo : null,
    createdAt: existing ? existing.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (existing) Object.assign(existing, record);
  else next.products.unshift(record);
  writeStore(next);
  return record;
}

function savePhoto(epc, dataUrl) {
  const product = productByEpc(epc);
  if (!product) throw Object.assign(new Error("Save the product before the photo"), { status: 404 });
  const match = String(dataUrl || "").match(/^data:(image\/(png|jpeg|webp));base64,([a-z0-9+/=\s]+)$/i);
  if (!match) throw Object.assign(new Error("Use a PNG, JPEG, or WebP photo"), { status: 400 });
  const ext = match[2].toLowerCase() === "jpeg" ? "jpg" : match[2].toLowerCase();
  const buf = Buffer.from(match[3].replace(/\s/g, ""), "base64");
  if (!buf.length || buf.length > 6 * 1024 * 1024) {
    throw Object.assign(new Error("Photo must be under 6 MB"), { status: 400 });
  }
  const filename = `${epc}.${ext}`;
  for (const old of fs.readdirSync(PHOTOS)) {
    if (old.startsWith(`${epc}.`)) fs.unlinkSync(path.join(PHOTOS, old));
  }
  fs.writeFileSync(path.join(PHOTOS, filename), buf);
  const next = JSON.parse(JSON.stringify(store));
  const item = next.products.find((row) => row.epc === epc);
  item.photo = filename;
  item.updatedAt = new Date().toISOString();
  writeStore(next);
  return item;
}

function csvEscape(value) {
  const text = value == null ? "" : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function eventsCsv() {
  const header = ["at", "type", "status", "epc", "productName", "category", "price", "error"];
  const lines = [header.join(",")];
  for (const event of store.events) {
    lines.push(header.map((key) => csvEscape(event[key])).join(","));
  }
  return lines.join("\r\n");
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function serveStatic(res, filePath) {
  fs.readFile(filePath, (err, buf) => {
    if (err) return send(res, 404, { error: "Not found" });
    send(res, 200, buf, { "Content-Type": TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream" });
  });
}

async function handle(req, res) {
  const url = new URL(req.url, "http://127.0.0.1");
  const route = `${req.method} ${url.pathname}`;
  try {
    await appReady;
    if (route === "GET /api/health") return send(res, 200, { ok: true, hosted: ON_VERCEL });
    if (route === "GET /api/counter") return send(res, 200, counter.snapshot());
    if (route === "POST /api/payments/razorpay/webhook") {
      if (!secrets.razorpayWebhookSecret) {
        return send(res, 503, { error: "Razorpay webhook signing secret is not configured" });
      }
      const rawBody = await readBody(req, 1024 * 1024);
      if (!verifySignature(rawBody, req.headers["x-razorpay-signature"], secrets.razorpayWebhookSecret)) {
        return send(res, 401, { error: "Invalid Razorpay webhook signature" });
      }
      let payload;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        return send(res, 400, { error: "Invalid webhook JSON" });
      }
      return send(res, 200, confirmRazorpayWebhook(payload));
    }
    if (route === "POST /api/counter/take") {
      const body = await readJson(req);
      return send(res, 200, await counter.take(cleanText(body.epc, 64)));
    }
    if (route === "POST /api/counter/paid") {
      const body = await readJson(req);
      const current = counter.snapshot();
      if (current.screen === "pay") return send(res, 200, counter.markPaid());
      const epc = cleanText(body.epc, 64).toUpperCase();
      const product = epc ? productByEpc(epc) : null;
      if (product) {
        recordPaidSale(epc, cleanText(body.linkId, 80), cleanText(body.provider, 20) || "upi");
        return send(res, 200, {
          screen: "thanks",
          unknownEpc: "",
          message: "",
          reader: current.reader,
          product: {
            epc,
            name: product.name,
            category: product.category || "",
            photo: product.photo || "",
            amount: priceFor(product),
            image: "",
            provider: cleanText(body.provider, 20),
            expiresAt: "",
            linkId: cleanText(body.linkId, 80),
            message: "",
            canConfirm: false,
          },
        });
      }
      return send(res, 200, current);
    }
    if (route === "POST /api/counter/dismiss") {
      const current = counter.snapshot();
      if (current.product && current.product.linkId) cancelPaymentLink(current.product.linkId);
      return send(res, 200, counter.cancelSale());
    }
    if (route === "POST /api/payments/cancel") {
      const body = await readJson(req);
      await cancelPaymentLink(cleanText(body.linkId, 80));
      return send(res, 200, { ok: true });
    }
    if (route === "GET /api/state") return send(res, 200, publicState());
    if (route === "POST /api/login") {
      const body = await readJson(req);
      const username = cleanText(body.username, 40);
      const ok = username === store.settings.staff.username && verifyPassword(body.password || "", store.settings.staff.passwordHash);
      if (!ok) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return send(res, 401, { error: "User name or password is wrong" });
      }
      return send(res, 200, { ok: true, username });
    }
    if (route === "PUT /api/settings") {
      await applySettings(await readJson(req));
      return send(res, 200, publicState());
    }
    if (route === "POST /api/products") {
      const saved = saveProduct(await readJson(req));
      return send(res, 200, { product: saved, state: publicState() });
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/api/products/")) {
      const epc = decodeURIComponent(url.pathname.slice("/api/products/".length)).toUpperCase();
      const next = JSON.parse(JSON.stringify(store));
      const before = next.products.length;
      next.products = next.products.filter((item) => item.epc !== epc);
      if (next.products.length === before) return send(res, 404, { error: "Product not found" });
      for (const old of fs.readdirSync(PHOTOS)) {
        if (old.startsWith(`${epc}.`)) fs.unlinkSync(path.join(PHOTOS, old));
      }
      writeStore(next);
      return send(res, 200, publicState());
    }
    if (req.method === "POST" && /^\/api\/products\/[0-9A-F]+\/photo$/i.test(url.pathname)) {
      const epc = url.pathname.split("/")[3].toUpperCase();
      const body = await readJson(req);
      savePhoto(epc, body.dataUrl);
      return send(res, 200, publicState());
    }
    if (route === "POST /api/events") return send(res, 200, { event: await addEvent(await readJson(req)) });
    if (route === "POST /api/events/retry") {
      const failed = store.events.filter((event) => event.status === "failed");
      const results = [];
      for (const event of failed) {
        const delivery = await postWebhook(event.payload);
        event.status = delivery.status === "skipped" ? "failed" : delivery.status;
        event.error = delivery.status === "skipped" ? "Webhook URL is empty" : delivery.error;
        results.push({ id: event.id, status: event.status });
      }
      writeStore(store);
      return send(res, 200, { results, state: publicState() });
    }
    if (route === "GET /api/export.csv") {
      return send(res, 200, eventsCsv(), {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": "attachment; filename=smartbox-events.csv",
      });
    }
    if (route === "GET /api/export.json") {
      return send(res, 200, JSON.stringify(store.events, null, 2), {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": "attachment; filename=smartbox-events.json",
      });
    }
    if (route === "GET /api/backup") return send(res, 200, backupObject());
    if (route === "POST /api/restore") {
      restoreObject(await readJson(req));
      return send(res, 200, publicState());
    }
    if (route === "POST /api/webhook/test") {
      const payload = await buildPayload("test", null, { at: new Date().toISOString(), epc: null, gps: null });
      payload.note = "Test event from BeautyPOD SmartBox on Windows";
      const delivery = await postWebhook(payload);
      return send(res, 200, delivery);
    }
    if (route === "POST /api/payments/check") {
      await razorpayRequest("/v1/payments/qr_codes?count=1", "GET");
      return send(res, 200, { ok: true });
    }
    if (route === "POST /api/payments/qr") {
      const body = await readJson(req);
      return send(res, 200, await makePaymentQr(cleanText(body.epc, 64).toUpperCase()));
    }
    if (route === "GET /api/payments/status") {
      const linkId = cleanText(url.searchParams.get("id"), 80);
      const epc = cleanText(url.searchParams.get("epc"), 64).toUpperCase();
      if (!linkId) return send(res, 400, { error: "Payment link id is required" });
      const status = await paymentLinkStatus(linkId);
      if (status === "paid" && epc) {
        const known = store.paymentLinks.find((item) => item.id === linkId);
        if (!known) {
          const next = JSON.parse(JSON.stringify(store));
          next.paymentLinks.unshift({
            id: linkId,
            epc,
            amount: priceFor(productByEpc(epc) || { price: 0 }),
            status: "created",
            createdAt: new Date().toISOString(),
          });
          writeStore(next);
        }
        try {
          if (!counter.confirmPayment(linkId)) recordPaidSale(epc, linkId, "razorpay");
        } catch (err) {
          if (err.status !== 409 && err.status !== 404) throw err;
        }
      }
      return send(res, 200, { status, paid: status === "paid" });
    }
    if (req.method === "GET" && url.pathname.startsWith("/photos/")) {
      const name = path.basename(url.pathname);
      if (!/^[0-9A-F]+\.(jpg|png|webp)$/i.test(name)) return send(res, 404, { error: "Not found" });
      return serveStatic(res, path.join(PHOTOS, name));
    }
    if (req.method === "GET" && url.pathname === "/js/engine.js") {
      return serveStatic(res, path.join(ROOT, "src", "engine.js"));
    }
    if (req.method === "GET") {
      const rel = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\/+/, "");
      const filePath = path.normalize(path.join(PUBLIC, rel));
      if (!filePath.startsWith(PUBLIC)) return send(res, 403, { error: "Forbidden" });
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return send(res, 404, { error: "Not found" });
      return serveStatic(res, filePath);
    }
    send(res, 404, { error: "Not found" });
  } catch (err) {
    send(res, err.status || 500, { error: err.message || "Something went wrong" });
  }
}

const KNOWN_TAGS = [
  ["E28069150000401DA91231EA", "Velvet Matte Lipstick", "Makeup", 899],
  ["E28069150000501DA91211EA", "Rose Glow Serum", "Skincare", 1499],
  ["E28069150000501DA91239EA", "Silk Foundation", "Makeup", 1299],
  ["E28069150000401DA91215EA", "Honey Blush", "Makeup", 799],
  ["E28069150000501DA9121DEA", "Night Repair Cream", "Skincare", 1899],
  ["E28069150000401DA91225EA", "Lash Define Mascara", "Makeup", 699],
  ["E28069150000501DA91235EA", "Soft Brow Pencil", "Makeup", 549],
  ["E28069150000401DA91229EA", "Dew Mist Toner", "Skincare", 999],
  ["E28069150000501DA9122DEA", "Gold Eye Cream", "Skincare", 1699],
  ["E200001C761102310600DEB7", "Mini Perfume", "Fragrance", 2199],
  ["E200001C761102150600DE97", "Cetaphil Gentle Skin Cleanser", "Skincare", 300],
  ["E200001C761101970600DE76", "Foxtale Facewash", "Skincare", 150],
];

function mergeKnownTags() {
  if (store.settings.importedRfid) return;
  const next = JSON.parse(JSON.stringify(store));
  const have = new Set(next.products.map((item) => item.epc));
  for (const [epc, name, category, price] of KNOWN_TAGS) {
    if (have.has(epc)) continue;
    next.products.push({
      epc,
      name,
      category,
      price,
      stock: 1,
      locationPrices: {},
      photo: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  next.settings.importedRfid = true;
  writeStore(next);
}

async function createCheckoutQr(product, amount) {
  const payments = store.settings.payments;
  if (razorpayReady()) {
    const link = await razorpayRequest("/v1/payment_links", "POST", {
      amount: Math.round(amount * 100),
      currency: "INR",
      accept_partial: false,
      description: `Beauty Box: ${product.name}`.slice(0, 255),
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(Date.now() / 1000) + 16 * 60,
      notes: { epc: product.epc, product: product.name },
    });
    if (!link.id) throw Object.assign(new Error("Razorpay did not return a payment link id"), { status: 502 });
    const next = JSON.parse(JSON.stringify(store));
    next.paymentLinks.unshift({
      id: link.id,
      epc: product.epc,
      amount,
      status: "created",
      createdAt: new Date().toISOString(),
    });
    next.paymentLinks = next.paymentLinks.slice(0, 1000);
    writeStore(next);
    const png = await QRCode.toBuffer(link.short_url, { width: 420, margin: 1 });
    const webhookConfirmation = Boolean(secrets.razorpayWebhookSecret);
    return {
      image: `data:image/png;base64,${png.toString("base64")}`,
      provider: "razorpay",
      linkId: link.id,
      poll: !webhookConfirmation,
      canConfirm: false,
      expiresAt: new Date(Date.now() + 2 * 60000).toISOString(),
      message: webhookConfirmation
        ? "Scan to pay. Waiting for Razorpay to confirm your payment."
        : "Scan to pay. The screen continues when Razorpay confirms it.",
    };
  }
  if (payments.upiId) {
    const qr = await makePaymentQr(product.epc);
    return {
      image: qr.image,
      provider: "upi",
      linkId: "",
      poll: false,
      canConfirm: true,
      expiresAt: qr.expiresAt,
      message: `Pay ${payments.nameOnQr || "BeautyPOD"} with any UPI app, then tap Payment received.`,
    };
  }
  return {
    image: "",
    provider: "",
    linkId: "",
    poll: false,
    message: "Add a UPI id or turn on Razorpay in Smart Hub settings.",
  };
}

async function paymentLinkStatus(linkId) {
  if (String(linkId || "").startsWith("qr_")) {
    const data = await razorpayRequest(`/v1/payments/qr_codes/${encodeURIComponent(linkId)}`, "GET");
    if (data.status === "closed" && data.close_reason === "paid") return "paid";
    if (Number(data.payments_amount_received) > 0 || Number(data.payments_count_received) > 0) return "paid";
    return data.status || "";
  }
  const data = await razorpayRequest(`/v1/payment_links/${encodeURIComponent(linkId)}`, "GET");
  return data.status;
}

async function cancelPaymentLink(linkId) {
  if (!linkId || !razorpayReady()) return;
  try {
    await razorpayRequest(`/v1/payment_links/${encodeURIComponent(linkId)}/cancel`, "POST");
  } catch (err) {
    console.error("Could not cancel payment link:", err.message);
  }
}

const counter = createCounter({
  productFor: productByEpc,
  priceOf: priceFor,
  recordSale: recordPaidSale,
  createPayment: createCheckoutQr,
  paymentStatus: paymentLinkStatus,
  paymentSettled: (linkId) => store.paymentLinks.some((item) => item.id === linkId && item.status === "paid"),
  missingMs: () => Number(store.settings.presence.absentTimeoutSec) * 1000,
});

function confirmRazorpayWebhook(payload) {
  if (!payload || payload.event !== "payment_link.paid") return { ok: true, ignored: true };
  const entity = payload.payload && payload.payload.payment_link && payload.payload.payment_link.entity;
  if (!entity || !entity.id || entity.status !== "paid") return { ok: true, ignored: true };
  const paymentLink = store.paymentLinks.find((item) => item.id === entity.id);
  if (!paymentLink) return { ok: true, ignored: true };

  const expectedAmount = Math.round(paymentLink.amount * 100);
  if (
    entity.currency !== "INR"
    || Number(entity.amount) !== expectedAmount
    || !Number.isFinite(Number(entity.amount_paid))
    || Number(entity.amount_paid) < expectedAmount
    || (entity.notes && entity.notes.epc && String(entity.notes.epc).toUpperCase() !== paymentLink.epc)
  ) {
    throw Object.assign(new Error("Razorpay payment details do not match this checkout"), { status: 400 });
  }

  if (!counter.confirmPayment(entity.id)) {
    recordPaidSale(paymentLink.epc, entity.id, "razorpay");
  }
  return { ok: true, processed: true };
}

let currentPort = Number(process.env.PORT) || 8787;

function requestHandler(req, res) {
  Promise.resolve(handle(req, res)).catch((err) => {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: err.message || "Something went wrong" });
  });
}

const server = http.createServer(requestHandler);

function openBrowser(port) {
  const url = `http://127.0.0.1:${port}`;
  execFile("cmd.exe", ["/c", "start", "", "msedge", `--app=${url}`], { windowsHide: true }, (err) => {
    if (err) execFile("cmd.exe", ["/c", "start", "", url], { windowsHide: true });
  });
}

function listen(port) {
  currentPort = port;
  const host = ON_VERCEL || process.env.PORT ? "0.0.0.0" : "127.0.0.1";
  server.listen(port, host, () => {
    currentPort = server.address().port;
    try {
      fs.writeFileSync(PORT_FILE, String(currentPort));
    } catch (err) {
      console.error("Could not write port file:", err.message);
    }
    console.log(`BeautyPOD SmartBox  http://127.0.0.1:${currentPort}`);
    if (!ON_VERCEL && process.argv.includes("--open")) openBrowser(currentPort);
  });
}

server.on("error", (err) => {
  if (!ON_VERCEL && !process.env.PORT && err.code === "EADDRINUSE") {
    listen(currentPort + 1);
    return;
  }
  throw err;
});

unlockSecrets()
  .catch((err) => console.error(err.message))
  .finally(() => {
    try {
      mergeKnownTags();
    } catch (err) {
      console.error("Could not import catalogue tags:", err.message);
    }
    if (require.main === module) counter.start();
    resolveReady();
  });

if (require.main === module || ON_VERCEL) {
  listen(Number(process.env.PORT) || currentPort);
}

module.exports = requestHandler;

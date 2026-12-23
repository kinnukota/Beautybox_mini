(() => {
  const engine = window.SmartEngine;
  let state = null;
  let model = engine.emptyModel();
  let view = "kiosk";
  let backView = "catalogue";
  let editing = false;
  let pendingPhoto = null;
  let cameraStream = null;
  let gps = null;
  let geoWatch = 0;
  let wakeLock = null;
  let lastPayment = null;
  let pendingUnknown = "";
  let rawLog = [];
  let readTimes = [];
  let lastEpc = "none";
  let counterUnknownEpc = "";
  let hidDevice = null;
  let serialPort = null;
  let serialAbort = false;
  let readerInfo = { device: "none", vid: "n/a", pid: "n/a" };
  let settingsPainted = false;
  const unknownAt = new Map();
  const manualHeld = new Set();

  const $ = (id) => document.getElementById(id);

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[ch]));
  }

  function money(value) {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(value) || 0);
  }

  function toast(message) {
    const el = $("toast");
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
  }

  async function api(url, options) {
    const response = await fetch(url, Object.assign({
      headers: { "Content-Type": "application/json" },
    }, options || {}));
    const text = await response.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text }; }
    if (!response.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function asState(data) {
    if (data && data.settings && data.products) return data;
    if (data && data.state) return data.state;
    return state;
  }

  function priceOf(product) {
    if (!product) return 0;
    const loc = state.settings.location;
    if (loc.perLocationPrices && product.locationPrices && product.locationPrices[loc.locationId] != null) {
      return Number(product.locationPrices[loc.locationId]);
    }
    return Number(product.price) || 0;
  }

  function productOf(epc) {
    return state.products.find((item) => item.epc === epc) || null;
  }

  function presenceOpts() {
    return {
      timeoutMs: Number(state.settings.presence.absentTimeoutSec) * 1000,
      cooldownMs: Number(state.settings.presence.cooldownSec) * 1000,
      isKnown: (epc) => state.products.some((item) => item.epc === epc),
    };
  }

  function clockText() {
    const date = new Date();
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${days[date.getDay()]} ${String(date.getDate()).padStart(2, "0")} ${months[date.getMonth()]} ${hh}:${mm}`;
  }

  function stamp(iso) {
    if (!iso) return "";
    const date = new Date(iso);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${String(date.getDate()).padStart(2, "0")} ${months[date.getMonth()]} ${hh}:${mm}`;
  }

  function statusLabel(status) {
    if (status === "sent") return "Sent";
    if (status === "failed") return "Failed";
    if (status === "pending") return "Pending";
    return "No webhook";
  }

  function beep(freq, dur) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = beep.ctx || (beep.ctx = new Ctx());
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.05;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  }

  function lionSvg() {
    return "";
  }

  function wedgeArmed() {
    const mode = state && state.settings.reader.mode;
    return mode === "auto" || mode === "hid-keyboard";
  }

  function readerLive() {
    return Boolean(hidDevice || serialPort);
  }

  function setReaderPill() {
    const pill = $("reader-pill");
    const badge = $("reader-badge");
    let text = "Reader disconnected";
    let kind = "";
    if (readerLive()) {
      text = "Reader connected";
      kind = "ok";
    } else if (wedgeArmed()) {
      text = "Keyboard wedge";
      kind = "listen";
    }
    if (pill) {
      pill.textContent = text;
      pill.className = `pill ${kind}`.trim();
      pill.setAttribute("aria-label", readerLive() ? "Disconnect reader" : "Connect reader");
      pill.title = wedgeArmed() && state.settings.reader.mode === "hid-keyboard"
        ? "Keyboard wedge listens automatically; no connection step is needed."
        : readerLive() ? "Disconnect the RFID reader." : "Connect the RFID reader.";
    }
    if (badge && view === "reader") {
      badge.textContent = readerLive() ? "Connected" : wedgeArmed() ? "Listening" : "Disconnected";
      badge.className = `pill ${kind}`.trim();
      $("rd-device").textContent = readerInfo.device;
      $("rd-vid").textContent = readerInfo.vid === "n/a" ? "n/a" : `${readerInfo.vid} / ${readerInfo.pid}`;
      const mode = state.settings.reader.mode;
      $("rd-mode").textContent = mode === "raw-hid" ? "Raw HID" : mode === "hid-keyboard" ? "HID keyboard" : "Auto-detect";
      $("rd-rps").textContent = String(readTimes.length);
      $("rd-epc").textContent = lastEpc || "none";
      const lastProduct = lastEpc ? productOf(lastEpc) : null;
      $("rd-product").textContent = lastProduct ? lastProduct.name : lastEpc ? "Unregistered" : "none";
    }
  }

  function setWebhookPill() {
    const pill = $("webhook-pill");
    if (!pill || !state) return;
    const ready = Boolean(state.settings.webhook.url);
    pill.textContent = ready ? "Webhook ready" : "Webhook not set";
    pill.className = ready ? "pill ok" : "pill warn";
  }

  function latest(type) {
    return state.events.find((event) => event.type === type) || null;
  }

  function paintDashboard() {
    const box = model.inBox.map(productOf).filter(Boolean);
    const value = box.reduce((sum, product) => sum + priceOf(product), 0);
    $("stat-count").textContent = String(box.length);
    $("stat-value").textContent = money(value);
    $("box-count").textContent = String(box.length);
    $("loc-label").textContent = state.settings.location.locationName;
    $("box-label").textContent = `Box ${state.settings.location.boxId}`;
    const added = latest("added");
    const removed = latest("removed");
    $("stat-added").textContent = added ? added.productName || added.epc : "Nothing yet";
    $("stat-added-meta").textContent = added ? `${added.epc || ""} · ${stamp(added.at)}` : "";
    $("stat-removed").textContent = removed ? removed.productName || removed.epc : "Nothing yet";
    $("stat-removed-meta").textContent = removed ? `${removed.epc || ""} · ${stamp(removed.at)}` : "";
    $("box-list").innerHTML = box.length ? `<div class="row-list">${box.map((product) => `
      <article><div><strong>${esc(product.name)}</strong><p>${esc(product.category)} · ${esc(product.epc)}</p></div><div>${esc(money(priceOf(product)))}</div></article>
    `).join("")}</div>` : `<div class="quiet"><h4>The box is empty</h4><p>Put a registered product on the reader. New tags show a banner so you can register them.</p></div>`;
    $("last-removal").innerHTML = removed ? `
      <div class="row-list"><article><div><strong>${esc(removed.productName || "Untagged")}</strong><p>${esc(removed.epc || "")} · ${esc(stamp(removed.at))} · ${esc(money(removed.price))}</p></div></article></div>
      ${lastPayment && lastPayment.epc === removed.epc && lastPayment.image ? `<img class="mini-qr" alt="Payment QR" src="${esc(lastPayment.image)}">` : ""}
      <pre class="payload">${esc(JSON.stringify(removed.payload, null, 2))}</pre>` : `<div class="quiet"><h4>No removals yet</h4><p>When a product is taken out, its QR code and the exact JSON sent appear here.</p></div>`;
    const recent = state.events.slice(0, 8);
    $("activity").innerHTML = recent.length ? `<div class="row-list">${recent.map((event) => `
      <article><div><strong>${esc(event.productName || event.epc || event.type)}</strong><p>${esc(event.type)} · ${esc(stamp(event.at))}</p></div><span class="status ${esc(event.status)}">${esc(statusLabel(event.status))}</span></article>
    `).join("")}</div>` : `<div class="quiet"><h4>No activity yet</h4><p>Inserts, removals, unknown tags and sync results appear here.</p></div>`;
    const banner = $("unknown-banner");
    if (pendingUnknown) {
      banner.hidden = false;
      $("unknown-epc").textContent = pendingUnknown;
    } else banner.hidden = true;
    setReaderPill();
    setWebhookPill();
  }

  function paintCatalogue() {
    const q = $("search").value.trim().toLowerCase();
    const items = state.products.filter((product) => {
      const blob = `${product.name} ${product.category} ${product.epc}`.toLowerCase();
      return !q || blob.includes(q);
    });
    $("catalogue-list").innerHTML = items.length ? `<div class="product-grid">${items.map((product) => `
      <button type="button" class="product-card" data-action="edit-product" data-epc="${esc(product.epc)}">
        ${product.photo ? `<img src="/photos/${esc(product.photo)}" alt="">` : `<span class="ph">Box</span>`}
        <span><h3>${esc(product.name)}</h3><p>${esc(product.category)} · ${esc(money(priceOf(product)))}</p><p>${esc(product.epc)}</p><p>Stock: ${esc(product.stock)}</p>${model.inBox.includes(product.epc) ? `<span class="badge">In box</span>` : ""}</span>
      </button>`).join("")}</div>` : `<div class="quiet"><h4>${state.products.length ? "No matches" : "No products yet"}</h4><p>${state.products.length ? "Try another name, category, or EPC." : "Put a tagged product on the reader and tap Register on the dashboard banner, or use Add product."}</p></div>`;
  }

  function paintEvents() {
    const type = document.querySelector("#type-filters .active")?.dataset.type || "all";
    const status = document.querySelector("#status-filters .active")?.dataset.status || "any";
    const rows = state.events.filter((event) => (type === "all" || event.type === type) && (status === "any" || event.status === status));
    $("event-list").innerHTML = rows.length ? rows.map((event) => `
      <article class="event-row">
        <div><strong>${esc(event.productName || event.epc || "Test")}</strong><p>${esc(event.type)} · ${esc(event.epc)} · ${esc(stamp(event.at))}${event.error ? ` · ${esc(event.error)}` : ""}</p></div>
        <span class="status ${esc(event.status)}">${esc(statusLabel(event.status))}</span>
      </article>`).join("") : `<div class="quiet"><h4>No events</h4><p>Events appear here as products go in and out of the box.</p></div>`;
  }

  function markSeg(container, attr, value) {
    if (!container) return;
    container.querySelectorAll("button").forEach((button) => {
      button.classList.toggle("active", button.dataset[attr] === String(value));
    });
  }

  function syncControls() {
    const s = state.settings;
    markSeg($("image-seg"), "image", s.webhook.imageMode || "none");
    markSeg($("set-mode-seg"), "mode", s.reader.mode);
    markSeg($("mode-seg"), "mode", s.reader.mode);
    markSeg($("baud-seg"), "baud", s.reader.baud);
    markSeg($("mute-seg"), "mute", s.reader.buzzerMuted ? "true" : "false");
    $("rzp-enabled").checked = Boolean(s.payments.razorpayEnabled);
    $("gps-enabled").checked = Boolean(s.location.includeGps);
    $("per-loc").checked = Boolean(s.location.perLocationPrices);
    $("keep-awake").checked = Boolean(s.display.keepScreenOn);
    $("rf-label").textContent = String(s.reader.rfPowerDbm);
    $("timeout-label").textContent = Number(s.presence.absentTimeoutSec).toFixed(1).replace(".0", "");
    $("cool-label").textContent = Number(s.presence.cooldownSec).toFixed(1);
    if (s.payments.keySecretSet) $("rzp-secret").placeholder = "Saved on this PC";
    $("rzp-webhook-secret").value = "";
    $("rzp-webhook-secret").placeholder = s.payments.razorpayWebhookSecretSet
      ? "Saved on this PC"
      : "Razorpay webhook signing secret";
    if (s.webhook.secretSet) $("wh-secret").placeholder = "Saved on this PC";
    $("upi-name-label").textContent = s.payments.nameOnQr || "BeautyPOD";
  }

  function paintSettings() {
    const s = state.settings;
    $("upi-id").value = s.payments.upiId || "";
    $("rzp-enabled").checked = Boolean(s.payments.razorpayEnabled);
    $("rzp-key").value = s.payments.keyId || "";
    $("rzp-secret").value = "";
    $("rzp-secret").placeholder = s.payments.keySecretSet ? "Saved on this PC" : "Key secret";
    $("rzp-webhook-secret").value = "";
    $("rzp-webhook-secret").placeholder = s.payments.razorpayWebhookSecretSet
      ? "Saved on this PC"
      : "Razorpay webhook signing secret";
    $("rzp-name").value = s.payments.nameOnQr || "BeautyPOD";
    $("rzp-mins").value = s.payments.qrValidMin || 5;
    $("upi-name-label").textContent = s.payments.nameOnQr || "BeautyPOD";
    $("wh-url").value = s.webhook.url || "";
    $("wh-secret").value = "";
    $("wh-secret").placeholder = s.webhook.secretSet ? "Saved on this PC" : "Webhook secret";
    $("loc-id").value = s.location.locationId;
    $("loc-name").value = s.location.locationName;
    $("box-id").value = s.location.boxId;
    $("device-id").value = s.location.deviceId;
    $("gps-enabled").checked = Boolean(s.location.includeGps);
    $("per-loc").checked = Boolean(s.location.perLocationPrices);
    $("staff-user").value = s.staff.username;
    $("staff-pass").value = "";
    $("epc-len").value = s.reader.epcLength;
    $("rf-power").value = s.reader.rfPowerDbm;
    $("rf-label").textContent = String(s.reader.rfPowerDbm);
    $("absent-timeout").value = s.presence.absentTimeoutSec;
    $("timeout-label").textContent = Number(s.presence.absentTimeoutSec).toFixed(1).replace(".0", "");
    $("cooldown").value = s.presence.cooldownSec;
    $("cool-label").textContent = Number(s.presence.cooldownSec).toFixed(1);
    $("keep-awake").checked = Boolean(s.display.keepScreenOn);
    $("epc-note").textContent = `${s.reader.epcLength} for a 96-bit EPC when the length is 24. Reads of any other length are dropped as noise.`;
    markSeg($("image-seg"), "image", s.webhook.imageMode || "none");
    markSeg($("set-mode-seg"), "mode", s.reader.mode);
    markSeg($("mode-seg"), "mode", s.reader.mode);
    markSeg($("baud-seg"), "baud", s.reader.baud);
    markSeg($("mute-seg"), "mute", s.reader.buzzerMuted ? "true" : "false");
    settingsPainted = true;
  }

  function paintReader() {
    setReaderPill();
    markSeg($("mode-seg"), "mode", state.settings.reader.mode);
    $("connect-reader").textContent = readerLive() ? "Disconnect" : "Connect reader";
    $("raw-count").textContent = String(rawLog.length);
    $("raw-log").textContent = rawLog.length ? rawLog.map((line) => line).join("\n") : "Nothing received yet. Connect the reader and present a tag.";
  }

  function showView(next) {
    view = next;
    const staff = next !== "kiosk";
    $("kiosk").hidden = staff;
    $("staff").hidden = !staff;
    $("login").hidden = true;
    if (!staff) {
      sessionStorage.removeItem("smartbox-staff");
      return;
    }
    ["dashboard", "catalogue", "register", "events", "reader", "settings"].forEach((name) => {
      $(`view-${name}`).hidden = name !== next;
    });
    document.querySelectorAll(".sidebar button").forEach((button) => {
      button.classList.toggle("active", button.dataset.nav === next);
    });
    if (next === "dashboard") paintDashboard();
    if (next === "catalogue") paintCatalogue();
    if (next === "events") paintEvents();
    if (next === "reader") paintReader();
    if (next === "settings") paintSettings();
  }

  function openRegister(epc) {
    backView = view === "register" ? backView : view === "kiosk" ? "dashboard" : view;
    editing = Boolean(epc && productOf(epc));
    pendingPhoto = null;
    stopCamera();
    const product = editing ? productOf(epc) : null;
    $("register-title").textContent = editing ? "Edit product" : "Register product";
    $("f-epc").value = product ? product.epc : epc || "";
    $("f-epc").disabled = editing;
    $("f-name").value = product ? product.name : "";
    $("f-category").value = product ? product.category : "";
    $("f-price").value = product ? product.price : "";
    $("f-stock").value = product ? product.stock : 1;
    const locId = state.settings.location.locationId;
    const locPrice = product && product.locationPrices ? product.locationPrices[locId] : "";
    $("f-loc-price").value = locPrice == null ? "" : locPrice;
    $("loc-price-wrap").hidden = !state.settings.location.perLocationPrices;
    $("epc-help").textContent = `Scan a tag on the reader. Expected length: ${state.settings.reader.epcLength} hex characters.`;
    $("product-error").textContent = "";
    $("delete-product").hidden = !editing;
    markSeg($("category-chips"), "cat", product ? product.category : "");
    const preview = $("photo-preview");
    preview.innerHTML = product && product.photo ? `<img alt="" src="/photos/${esc(product.photo)}">` : `<svg viewBox="0 0 64 64"><rect x="14" y="18" width="36" height="30" rx="4"/><path d="M22 18v-4h20v4"/></svg>`;
    $("take-photo").textContent = "Take photo";
    showView("register");
    if (!product) $("f-epc").focus();
  }

  async function saveSettings(patch, message) {
    try {
      state = asState(await api("/api/settings", { method: "PUT", body: JSON.stringify(patch) }));
      syncControls();
      applySideEffects();
      if (message) toast(message);
    } catch (err) {
      toast(err.message);
    }
  }

  function collect(kind) {
    if (kind === "upi") return { payments: { upiId: $("upi-id").value } };
    if (kind === "razorpay") return {
      payments: {
        razorpayEnabled: $("rzp-enabled").checked,
        keyId: $("rzp-key").value,
        keySecret: $("rzp-secret").value,
        razorpayWebhookSecret: $("rzp-webhook-secret").value,
        nameOnQr: $("rzp-name").value,
        qrValidMin: Number($("rzp-mins").value),
      },
    };
    if (kind === "webhook") return {
      webhook: {
        url: $("wh-url").value,
        secret: $("wh-secret").value,
        imageMode: document.querySelector("#image-seg .active")?.dataset.image || "none",
      },
    };
    if (kind === "location") return {
      location: {
        locationId: $("loc-id").value,
        locationName: $("loc-name").value,
        boxId: $("box-id").value,
        deviceId: $("device-id").value,
      },
    };
    if (kind === "staff") return { staff: { username: $("staff-user").value, password: $("staff-pass").value } };
    return {};
  }

  async function commitEvent(event) {
    try {
      const body = { type: event.type, epc: event.epc };
      if (state.settings.location.includeGps && gps) body.gps = gps;
      const saved = await api("/api/events", { method: "POST", body: JSON.stringify(body) });
      state.events.unshift(saved.event);
      if (event.type === "added" || event.type === "removed") {
        if (state.settings.reader.buzzerMuted) beep(event.type === "added" ? 988 : 440, 0.12);
      }
      if (event.type === "unknown") pendingUnknown = event.epc;
      if (event.type === "removed") {
        api("/api/counter/take", { method: "POST", body: JSON.stringify({ epc: event.epc }) }).catch((err) => toast(err.message));
      }
      refresh();
    } catch (err) {
      toast(err.message);
    }
  }

  async function showPayment(event) {
    const payments = state.settings.payments;
    const wantsPay = payments.razorpayEnabled || payments.upiId;
    if (!wantsPay) return;
    try {
      const qr = await api("/api/payments/qr", { method: "POST", body: JSON.stringify({ epc: event.epc }) });
      lastPayment = qr;
      $("pay-name").textContent = qr.productName;
      $("pay-epc").textContent = qr.epc ? `EPC ${qr.epc}` : "";
      $("pay-amount").textContent = money(qr.amount);
      $("pay-qr").src = qr.image || "";
      $("pay-provider").textContent = qr.provider === "razorpay" ? "Razorpay UPI QR" : `UPI · ${payments.upiId}`;
      $("pay").hidden = false;
      await api("/api/events", {
        method: "POST",
        body: JSON.stringify({
          type: "payment",
          epc: event.epc,
          payment: { provider: qr.provider, amount: qr.amount, expiresAt: qr.expiresAt },
        }),
      }).then((saved) => state.events.unshift(saved.event));
    } catch (err) {
      toast(err.message);
    }
  }

  function noteRead(now) {
    readTimes.push(now);
    readTimes = readTimes.filter((time) => now - time < 1000);
  }

  function logRaw(line) {
    const text = String(line || "").replace(/\s+/g, " ").trim();
    if (!text) return;
    rawLog.unshift(`${new Date().toLocaleTimeString()}  ${text}`.slice(0, 400));
    rawLog = rawLog.slice(0, 200);
    if (view === "reader") paintReader();
  }

  async function ingest(raw, source) {
    if (!state) return;
    const now = Date.now();
    noteRead(now);
    const classified = engine.classifyRead(raw, state.settings.reader.epcLength);
    lastEpc = classified.epc || String(raw);
    if (!classified.ok) {
      logRaw(`dropped ${raw}`);
      setReaderPill();
      return;
    }
    logRaw(classified.epc);
    const step = engine.stepPresence(model, classified.epc, now, presenceOpts());
    model = step.model;
    const form = $("view-register");
    if (form && !form.hidden && !editing) $("f-epc").value = classified.epc;
    for (const event of step.events) {
      if (event.type === "unknown") {
        pendingUnknown = event.epc;
        $("kiosk-note").hidden = false;
        $("kiosk-note").textContent = `Unregistered tag ${event.epc}`;
        const prev = unknownAt.get(event.epc) || 0;
        if (now - prev < 30000) continue;
        unknownAt.set(event.epc, now);
      } else if (event.type === "added" || event.type === "removed") {
        const product = productOf(event.epc);
        if (product) {
          $("kiosk-note").hidden = false;
          $("kiosk-note").textContent = `${product.name} · EPC ${event.epc}`;
        }
      }
      await commitEvent(event);
    }
    refresh();
  }

  function sweep() {
    if (!state) return;
    const now = Date.now();
    manualHeld.forEach((epc) => {
      if (!productOf(epc)) return;
      if (model.inBox.includes(epc)) {
        model.lastSeen[epc] = now;
        return;
      }
      if ((model.cooldown[epc] || 0) <= now) {
        const held = engine.stepPresence(model, epc, now, presenceOpts());
        model = held.model;
        held.events.forEach((event) => commitEvent(event));
      }
    });
    const step = engine.stepPresence(model, null, now, presenceOpts());
    const changed = step.events.length > 0;
    model = step.model;
    step.events.forEach((event) => commitEvent(event));
    if ($("clock")) $("clock").textContent = clockText();
    readTimes = readTimes.filter((time) => now - time < 1000);
    if (changed || view === "dashboard" || view === "reader") refresh();
    updatePayTimer();
  }

  function updatePayTimer() {
    if ($("pay").hidden || !lastPayment) return;
    const left = new Date(lastPayment.expiresAt).getTime() - Date.now();
    $("pay-timer").textContent = left > 0 ? `QR valid for ${Math.ceil(left / 60000)} min` : "QR expired";
  }

  function refresh() {
    if (view === "dashboard") paintDashboard();
    else if (view === "catalogue") paintCatalogue();
    else if (view === "events") paintEvents();
    else if (view === "reader") paintReader();
    else setReaderPill();
  }

  function hexId(value) {
    if (value == null || value === "") return "n/a";
    return `0x${Number(value).toString(16).padStart(4, "0")}`;
  }

  function isSupportedHidReader(device) {
    return device.vendorId === 0x04d8 && [0x003f, 0x033f].includes(device.productId);
  }

  async function connectReader() {
    if (readerLive()) {
      await disconnectReader(true);
      return;
    }
    const mode = state.settings.reader.mode;
    if (mode === "hid-keyboard") {
      toast("Keyboard wedge is listening automatically. Scan a tag to test the reader.");
      return;
    }
    try {
      if (mode === "raw-hid" || (mode === "auto" && window.navigator.hid)) {
        if (!navigator.hid) throw new Error("This browser has no raw HID. Use Edge or Chrome, or choose HID keyboard.");
        const devices = mode === "auto" ? (await navigator.hid.getDevices()).filter(isSupportedHidReader) : [];
        hidDevice = devices[0] || await navigator.hid.requestDevice({
          filters: [
            { vendorId: 0x04d8, productId: 0x003f },
            { vendorId: 0x04d8, productId: 0x033f },
          ],
        });
        if (!hidDevice) return;
        if (!hidDevice.opened) await hidDevice.open();
        readerInfo = {
          device: hidDevice.productName || "HID reader",
          vid: hexId(hidDevice.vendorId),
          pid: hexId(hidDevice.productId),
        };
        hidDevice.addEventListener("inputreport", onHidReport);
        toast("Reader connected");
      } else {
        if (!navigator.serial) throw new Error("This browser has no serial port. Use Edge or Chrome, or choose HID keyboard.");
        serialPort = await navigator.serial.requestPort();
        await serialPort.open({ baudRate: Number(state.settings.reader.baud) || 9600 });
        const info = serialPort.getInfo ? serialPort.getInfo() : {};
        readerInfo = { device: "Serial reader", vid: hexId(info.usbVendorId), pid: hexId(info.usbProductId) };
        serialAbort = false;
        readSerial();
        toast("Serial reader connected");
      }
    } catch (err) {
      if (err.name !== "NotFoundError") toast(err.message);
    }
    refresh();
  }

  function onHidReport(event) {
    const bytes = new Uint8Array(event.data.buffer);
    const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
    const ascii = Array.from(bytes).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : " ")).join("");
    logRaw(`HID ${hex}`);
    ingest(ascii.trim() ? ascii : hex);
  }

  async function readSerial() {
    const decoder = new TextDecoder();
    let carry = "";
    while (serialPort && serialPort.readable && !serialAbort) {
      const reader = serialPort.readable.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done || serialAbort) break;
          carry += decoder.decode(value, { stream: true });
          const parts = carry.split(/\r?\n/);
          carry = parts.pop();
          parts.forEach((line) => ingest(line));
          if (carry.length > 240) {
            ingest(carry);
            carry = "";
          }
        }
      } catch (err) {
        logRaw(err.message);
        break;
      } finally {
        reader.releaseLock();
      }
    }
  }

  async function disconnectReader(announce) {
    serialAbort = true;
    if (hidDevice) {
      hidDevice.removeEventListener("inputreport", onHidReport);
      try { await hidDevice.close(); } catch (err) { /* already closed */ }
      hidDevice = null;
    }
    if (serialPort) {
      try { await serialPort.close(); } catch (err) { /* already closed */ }
      serialPort = null;
    }
    readerInfo = { device: "none", vid: "n/a", pid: "n/a" };
    if (model.inBox.length) {
      const missing = engine.markMissing(model);
      model = missing.model;
      for (const event of missing.events) await commitEvent(event);
    }
    if (announce) toast("Reader disconnected");
    refresh();
  }

  function stopCamera() {
    if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }

  function showPhoto(dataUrl) {
    pendingPhoto = dataUrl;
    $("photo-preview").innerHTML = `<img alt="Product photo" src="${dataUrl}">`;
  }

  async function applyWake() {
    if (!state || !state.settings.display.keepScreenOn) {
      if (wakeLock) {
        try { await wakeLock.release(); } catch (err) { /* released */ }
        wakeLock = null;
      }
      return;
    }
    try {
      if (navigator.wakeLock) wakeLock = await navigator.wakeLock.request("screen");
    } catch (err) { /* stand-by policy can deny this */ }
  }

  function applyGps() {
    if (geoWatch && navigator.geolocation) navigator.geolocation.clearWatch(geoWatch);
    geoWatch = 0;
    if (!state.settings.location.includeGps || !navigator.geolocation) return;
    geoWatch = navigator.geolocation.watchPosition(
      (pos) => { gps = { lat: pos.coords.latitude, lng: pos.coords.longitude }; },
      (err) => toast(err.message),
      { enableHighAccuracy: false, maximumAge: 15000 }
    );
  }

  function applySideEffects() {
    applyWake();
    applyGps();
    setWebhookPill();
  }

  async function download(url, filename) {
    const response = await fetch(url);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Download failed");
    }
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  function demoEpc() {
    const length = Number(state.settings.reader.epcLength) || 24;
    const seed = "E28011700000000000000001";
    return seed.padEnd(length, "0").slice(0, length);
  }

  function bind() {
    $("open-login").onclick = () => {
      $("login").hidden = false;
      $("login-error").textContent = "";
      $("login-user").focus();
    };
    $("register-home-unknown").onclick = () => {
      pendingUnknown = counterUnknownEpc;
      $("login").hidden = false;
      $("login-error").textContent = "";
      $("login-user").focus();
    };
    $("login-cancel").onclick = () => { $("login").hidden = true; };
    $("toggle-pass").onclick = () => {
      const input = $("login-pass");
      input.type = input.type === "password" ? "text" : "password";
    };
    $("login-form").onsubmit = async (event) => {
      event.preventDefault();
      try {
        await api("/api/login", {
          method: "POST",
          body: JSON.stringify({ username: $("login-user").value, password: $("login-pass").value }),
        });
        sessionStorage.setItem("smartbox-staff", "1");
        $("login-pass").value = "";
        showView("dashboard");
      } catch (err) {
        $("login-error").textContent = err.message;
      }
    };
    document.body.addEventListener("click", async (event) => {
      const nav = event.target.closest("[data-nav]");
      if (nav) {
        if (nav.dataset.nav === "kiosk") showView("kiosk");
        else showView(nav.dataset.nav);
        return;
      }
      const action = event.target.closest("[data-action]");
      if (!action) return;
      const name = action.dataset.action;
      if (name === "add-product") openRegister("");
      if (name === "close-register") showView(backView || "catalogue");
      if (name === "edit-product") openRegister(action.dataset.epc);
      if (name === "clear-key") saveSettings({ payments: { clearKeySecret: true } }, "Razorpay secret cleared");
      if (name === "clear-rzp-webhook") saveSettings({ payments: { clearRazorpayWebhookSecret: true } }, "Razorpay webhook secret cleared");
      if (name === "clear-webhook") saveSettings({ webhook: { clearSecret: true } }, "Webhook secret cleared");
      if (name === "retry") {
        try {
          const data = await api("/api/events/retry", { method: "POST", body: "{}" });
          state = asState(data);
          paintEvents();
          toast(data.results.length ? "Retried failed events" : "No failed events");
        } catch (err) { toast(err.message); }
      }
      if (name === "csv") download("/api/export.csv", "smartbox-events.csv").catch((err) => toast(err.message));
      if (name === "json") download("/api/export.json", "smartbox-events.json").catch((err) => toast(err.message));
    });
    document.body.addEventListener("click", (event) => {
      const quantityStep = event.target.closest("[data-quantity-step]");
      if (quantityStep) {
        const quantity = $("f-stock");
        const current = Number(quantity.value);
        const step = Number(quantityStep.dataset.quantityStep);
        quantity.value = String(Math.max(0, (Number.isFinite(current) ? current : 0) + step));
        return;
      }
      const save = event.target.closest("[data-save]");
      if (save) saveSettings(collect(save.dataset.save), "Saved");
      const cat = event.target.closest("[data-cat]");
      if (cat) {
        $("f-category").value = cat.dataset.cat;
        markSeg($("category-chips"), "cat", cat.dataset.cat);
      }
      const mode = event.target.closest("[data-mode]");
      if (mode && event.target.closest(".seg")) {
        saveSettings({ reader: { mode: mode.dataset.mode } }, "Reader mode saved");
      }
      const baud = event.target.closest("[data-baud]");
      if (baud) saveSettings({ reader: { baud: Number(baud.dataset.baud) } }, "Baud rate saved");
      const image = event.target.closest("[data-image]");
      if (image) saveSettings({ webhook: { imageMode: image.dataset.image, url: $("wh-url").value, secret: $("wh-secret").value } }, "Image setting saved");
      const mute = event.target.closest("[data-mute]");
      if (mute) saveSettings({ reader: { buzzerMuted: mute.dataset.mute === "true" } }, mute.dataset.mute === "true" ? "App will beep on insert and removal" : "Reader buzzer left to the device");
    });
    $("search").oninput = () => paintCatalogue();
    $("type-filters").onclick = (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      markSeg($("type-filters"), "type", button.dataset.type);
      paintEvents();
    };
    $("status-filters").onclick = (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      markSeg($("status-filters"), "status", button.dataset.status);
      paintEvents();
    };
    $("product-form").onsubmit = async (event) => {
      event.preventDefault();
      $("product-error").textContent = "";
      const locationPrices = {};
      if (state.settings.location.perLocationPrices && $("f-loc-price").value !== "") {
        locationPrices[state.settings.location.locationId] = Number($("f-loc-price").value);
      }
      try {
        const saved = await api("/api/products", {
          method: "POST",
          body: JSON.stringify({
            epc: $("f-epc").value,
            name: $("f-name").value,
            category: $("f-category").value,
            price: Number($("f-price").value),
            stock: Number($("f-stock").value),
            locationPrices,
          }),
        });
        state = asState(saved);
        const epc = saved.product.epc;
        if (pendingPhoto) state = asState(await api(`/api/products/${epc}/photo`, { method: "POST", body: JSON.stringify({ dataUrl: pendingPhoto }) }));
      if (pendingUnknown === epc) pendingUnknown = "";
      $("kiosk-note").hidden = true;
      toast("Product saved");
        showView("catalogue");
      } catch (err) {
        $("product-error").textContent = err.message;
      }
    };
    $("delete-product").onclick = async () => {
      const epc = $("f-epc").value.trim().toUpperCase();
      state = asState(await api(`/api/products/${epc}`, { method: "DELETE" }));
      model.inBox = model.inBox.filter((id) => id !== epc);
      delete model.lastSeen[epc];
      toast("Product deleted");
      showView("catalogue");
    };
    $("register-unknown").onclick = () => openRegister(pendingUnknown);
    $("dismiss-unknown").onclick = () => {
      pendingUnknown = "";
      $("kiosk-note").hidden = true;
      paintDashboard();
    };
    $("take-photo").onclick = async () => {
      try {
        if (cameraStream) {
          const video = $("photo-preview").querySelector("video");
          const canvas = document.createElement("canvas");
          canvas.width = video.videoWidth || 640;
          canvas.height = video.videoHeight || 480;
          canvas.getContext("2d").drawImage(video, 0, 0);
          stopCamera();
          showPhoto(canvas.toDataURL("image/jpeg", 0.86));
          $("take-photo").textContent = "Take photo";
          return;
        }
        cameraStream = await navigator.mediaDevices.getUserMedia({ video: true });
        $("photo-preview").innerHTML = `<video autoplay playsinline></video>`;
        $("photo-preview").querySelector("video").srcObject = cameraStream;
        $("take-photo").textContent = "Capture";
      } catch (err) {
        toast(err.message);
      }
    };
    $("choose-photo").onclick = () => $("photo-file").click();
    $("photo-file").onchange = () => {
      const file = $("photo-file").files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => showPhoto(reader.result);
      reader.readAsDataURL(file);
    };
    $("connect-reader").onclick = connectReader;
    $("reader-pill").onclick = connectReader;
    $("beep-test").onclick = () => beep(880, 0.12);
    $("settings-beep").onclick = () => beep(880, 0.12);
    $("clear-raw").onclick = () => { rawLog = []; paintReader(); };
    $("manual-fill").onclick = () => { $("manual-epc").value = demoEpc(); };
    $("manual-present").onclick = () => {
      const epc = $("manual-epc").value || demoEpc();
      $("manual-epc").value = epc;
      const classified = engine.classifyRead(epc, state.settings.reader.epcLength);
      if (classified.ok) manualHeld.add(classified.epc);
      ingest(epc);
    };
    $("manual-remove").onclick = () => {
      const classified = engine.classifyRead($("manual-epc").value, state.settings.reader.epcLength);
      if (!classified.ok) return toast("Enter an EPC of the configured length");
      manualHeld.delete(classified.epc);
      model.lastSeen[classified.epc] = Date.now() - presenceOpts().timeoutMs - 5;
      sweep();
    };
    $("rzp-enabled").onchange = () => saveSettings({ payments: { razorpayEnabled: $("rzp-enabled").checked } });
    $("gps-enabled").onchange = () => saveSettings({ location: { includeGps: $("gps-enabled").checked } });
    $("per-loc").onchange = () => saveSettings({ location: { perLocationPrices: $("per-loc").checked } });
    $("keep-awake").onchange = () => saveSettings({ display: { keepScreenOn: $("keep-awake").checked } });
    $("rf-power").oninput = () => { $("rf-label").textContent = $("rf-power").value; };
    $("rf-power").onchange = () => saveSettings({ reader: { rfPowerDbm: Number($("rf-power").value) } });
    $("absent-timeout").oninput = () => { $("timeout-label").textContent = Number($("absent-timeout").value).toFixed(1).replace(".0", ""); };
    $("absent-timeout").onchange = () => saveSettings({ presence: { absentTimeoutSec: Number($("absent-timeout").value) } });
    $("cooldown").oninput = () => { $("cool-label").textContent = Number($("cooldown").value).toFixed(1); };
    $("cooldown").onchange = () => saveSettings({ presence: { cooldownSec: Number($("cooldown").value) } });
    $("epc-len").onchange = () => saveSettings({ reader: { epcLength: Number($("epc-len").value) } });
    $("check-keys").onclick = async () => {
      try {
        if ($("rzp-secret").value || $("rzp-key").value) await saveSettings(collect("razorpay"));
        await api("/api/payments/check", { method: "POST", body: "{}" });
        $("key-result").textContent = "Razorpay accepted these keys.";
      } catch (err) {
        $("key-result").textContent = err.message;
      }
    };
    $("test-webhook").onclick = async () => {
      try {
        await saveSettings(collect("webhook"));
        const result = await api("/api/webhook/test", { method: "POST", body: "{}" });
        $("webhook-result").textContent = result.status === "sent" ? "Test webhook was accepted." : result.error || "Webhook is not set.";
      } catch (err) {
        $("webhook-result").textContent = err.message;
      }
    };
    $("backup").onclick = async () => {
      const data = await api("/api/backup");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "smartbox-backup.json";
      link.click();
    };
    $("restore").onclick = () => $("restore-file").click();
    $("restore-file").onchange = async () => {
      const file = $("restore-file").files[0];
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        state = asState(await api("/api/restore", { method: "POST", body: JSON.stringify(data) }));
        model = engine.emptyModel();
        toast("Backup restored");
        showView("catalogue");
      } catch (err) {
        toast(err.message);
      }
    };
    $("pay-close").onclick = () => { $("pay").hidden = true; };
    $("sale-paid").onclick = async () => {
      try { await api("/api/counter/paid", { method: "POST", body: "{}" }); }
      catch (err) { toast(err.message); }
    };
    $("sale-dismiss").onclick = async () => {
      try { await api("/api/counter/dismiss", { method: "POST", body: "{}" }); }
      catch (err) { toast(err.message); }
    };
    let wedge = "";
    let wedgeStart = 0;
    let wedgeLast = 0;
    window.addEventListener("keydown", (event) => {
      if (!wedgeArmed()) return;
      if (event.key === "Enter") {
        const fast = wedge.length >= 8 && (Date.now() - wedgeStart) / wedge.length < 50;
        if (fast) {
          event.preventDefault();
          const active = document.activeElement;
          if (active && "value" in active) active.value = String(active.value).slice(0, Math.max(0, active.value.length - wedge.length));
          const code = wedge;
          wedge = "";
          ingest(code);
        } else wedge = "";
        return;
      }
      if (event.key.length !== 1 || event.ctrlKey || event.altKey || event.metaKey) return;
      const now = Date.now();
      if (now - wedgeLast > 80) {
        wedge = "";
        wedgeStart = now;
      }
      wedge += event.key;
      wedgeLast = now;
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") applyWake();
    });
    setInterval(sweep, 300);
  }

  let counterScreen = "home";

  function renderCounter(data) {
    const banner = $("box-banner");
    const bannerMessage = $("box-banner-message");
    const registerUnknown = $("register-home-unknown");
    const reader = data.reader || {};
    if (banner && bannerMessage) {
      counterUnknownEpc = data.unknownEpc || "";
      registerUnknown.hidden = !counterUnknownEpc;
      if (counterUnknownEpc) bannerMessage.textContent = `Unregistered tag ${counterUnknownEpc}.`;
      else if (!reader.connected) bannerMessage.textContent = reader.error || "Plug in the USB reader.";
      else if (reader.phase === "learning") bannerMessage.textContent = "Reading the products in the box…";
      else if (reader.phase === "watching") bannerMessage.textContent = `${reader.inBox} in the box. Take one out to pay.`;
      else bannerMessage.textContent = "Take a product from the box. Its name, price, and payment QR appear here.";
    }
    const next = data.screen || "home";
    const sale = $("sale");
    if (next === "out-of-stock") {
      sale.hidden = true;
      if (bannerMessage) bannerMessage.textContent = data.message || "This product is out of stock.";
      counterScreen = "home";
      return;
    }
    if (next === "home") {
      sale.hidden = true;
      if (counterScreen === "thanks") showView("kiosk");
      counterScreen = "home";
      return;
    }
    if (next === "thanks" && counterScreen !== "thanks") {
      showView("kiosk");
      api("/api/state")
        .then((updated) => {
          state = asState(updated);
          if (view !== "kiosk") refresh();
        })
        .catch((err) => toast(err.message));
    }
    counterScreen = next;
    sale.hidden = false;
    const paying = next === "pay";
    $("sale-pay").hidden = !paying;
    $("sale-thanks").hidden = paying;
    const product = data.product || {};
    if (paying) {
      $("sale-name").textContent = product.name || "Product";
      $("sale-cat").textContent = product.category || "";
      $("sale-epc").textContent = product.epc ? `EPC ${product.epc}` : "";
      $("sale-amount").textContent = money(product.amount);
      const photo = $("sale-photo");
      const placeholder = $("sale-photo-placeholder");
      if (product.photo) {
        photo.hidden = false;
        placeholder.hidden = true;
        photo.src = `/photos/${product.photo}`;
        photo.alt = product.name || "Product image";
      } else {
        photo.hidden = true;
        placeholder.hidden = false;
      }
      const qr = $("sale-qr");
      if (product.image) {
        qr.hidden = false;
        qr.src = product.image;
      } else qr.hidden = true;
      const expiresAt = Date.parse(product.expiresAt || "");
      const remaining = expiresAt - Date.now();
      const timerText = Number.isFinite(expiresAt)
        ? remaining > 0
          ? `Payment timer ${String(Math.floor(remaining / 60000)).padStart(2, "0")}:${String(Math.floor((remaining % 60000) / 1000)).padStart(2, "0")}`
          : "Payment timer ended"
        : "";
      $("sale-msg").textContent = [product.message, timerText].filter(Boolean).join(" · ");
      $("sale-paid").hidden = !product.canConfirm;
    } else {
      $("thanks-detail").textContent = product.name ? `${product.name} · ${money(product.amount)}` : "Payment received";
    }
  }

  async function pollCounter() {
    try {
      const response = await fetch("/api/counter", { cache: "no-store" });
      if (!response.ok) return;
      renderCounter(await response.json());
    } catch (err) {
      /* The page stays on the banner until the local server answers. */
    }
  }

  async function boot() {
    bind();
    pollCounter();
    setInterval(pollCounter, 400);
    try {
      state = asState(await api("/api/state"));
    } catch (err) {
      $("kiosk-note").hidden = false;
      $("kiosk-note").textContent = "SmartBox could not reach its local server.";
      return;
    }
    applySideEffects();
    if (sessionStorage.getItem("smartbox-staff") === "1") showView("dashboard");
    if (state.settings.reader.mode === "auto") {
      try {
        if (navigator.hid && navigator.hid.getDevices) {
          const devices = (await navigator.hid.getDevices()).filter(isSupportedHidReader);
          if (devices.length) {
            hidDevice = devices[0];
            if (!hidDevice.opened) await hidDevice.open();
            readerInfo = { device: hidDevice.productName || "HID reader", vid: hexId(hidDevice.vendorId), pid: hexId(hidDevice.productId) };
            hidDevice.addEventListener("inputreport", onHidReport);
          }
        }
      } catch (err) { /* permission is remembered only after a user gesture */ }
    }
  }

  boot();
})();

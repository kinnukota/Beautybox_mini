(function (SB) {
  const app = {
    engine: window.SmartEngine,
    tabletMode: !["localhost", "127.0.0.1"].includes(location.hostname)
      || new URLSearchParams(location.search).get("tablet") === "1",
    usbReader: window.SmartUsbReader ? window.SmartUsbReader.createUsbReader() : null,
    state: null,
    model: window.SmartEngine.emptyModel(),
    view: "kiosk",
    backView: "catalogue",
    editing: false,
    pendingPhoto: null,
    cameraStream: null,
    gps: null,
    geoWatch: 0,
    wakeLock: null,
    lastPayment: null,
    pendingUnknown: "",
    rawLog: [],
    readTimes: [],
    lastEpc: "none",
    counterUnknownEpc: "",
    hidDevice: null,
    serialPort: null,
    serialAbort: false,
    readerInfo: { device: "none", vid: "n/a", pid: "n/a" },
    settingsPainted: false,
    usbPhase: "idle",
    persistTimer: 0,
    localSale: null,
    pendingRemovals: [],
    allGoneSince: 0,
    settledSaleEpc: "",
    saleStartedAt: 0,
    saleReturnedAt: 0,
    payWatchTimer: 0,
    thanksTimer: 0,
    counterScreen: "home",
    lastPaymentEpc: "",
    unknownAt: new Map(),
    manualHeld: new Set(),

    priceOf(product) {
      if (!product) return 0;
      const loc = app.state.settings.location;
      if (loc.perLocationPrices && product.locationPrices && product.locationPrices[loc.locationId] != null) {
        return Number(product.locationPrices[loc.locationId]);
      }
      return Number(product.price) || 0;
    },

    productOf(epc) {
      return app.state.products.find((item) => item.epc === epc) || null;
    },

    presenceOpts() {
      const base = Number(app.state.settings.presence.absentTimeoutSec) * 1000;
      const extra = Math.max(0, app.model.inBox.length - 1) * 400;
      return {
        timeoutMs: Math.min(12000, base + extra),
        cooldownMs: Number(app.state.settings.presence.cooldownSec) * 1000,
        isKnown: (epc) => app.state.products.some((item) => item.epc === epc),
      };
    },

    saleOpen() {
      return Boolean(app.localSale && (app.localSale.screen === "pay" || app.localSale.screen === "thanks"));
    },

    queueRemoval(epc) {
      if (!epc || app.pendingRemovals.includes(epc)) return;
      if (app.localSale && app.localSale.product && app.localSale.product.epc === epc) return;
      app.pendingRemovals.push(epc);
    },

    startNextRemoval() {
      if (!app.tabletMode || app.saleOpen()) return;
      while (app.pendingRemovals.length) {
        const epc = app.pendingRemovals.shift();
        if (app.model.inBox.includes(epc)) continue;
        SB.sale.startCheckout(app, epc);
        return;
      }
    },

    latest(type) {
      return app.state.events.find((event) => event.type === type) || null;
    },

    wedgeArmed() {
      if (app.usbReader && app.usbReader.isConnected()) return false;
      const mode = app.state && app.state.settings.reader.mode;
      return mode === "auto" || mode === "hid-keyboard";
    },

    readerLive() {
      return Boolean(app.hidDevice || app.serialPort || (app.usbReader && app.usbReader.isConnected()));
    },

    setReaderPill() {
      SB.reader.setPill(app);
    },

    setWebhookPill() {
      const pill = SB.$("webhook-pill");
      if (!pill || !app.state) return;
      const ready = Boolean(app.state.settings.webhook.url);
      pill.textContent = ready ? "Webhook ready" : "Webhook not set";
      pill.className = ready ? "pill ok" : "pill warn";
    },

    showView(next) {
      app.view = next;
      const staff = next !== "kiosk";
      SB.$("kiosk").hidden = staff;
      SB.$("staff").hidden = !staff;
      SB.$("login").hidden = true;
      if (!staff) {
        sessionStorage.removeItem("smartbox-staff");
        app.syncReaderScan();
        return;
      }
      ["dashboard", "catalogue", "register", "events", "reader", "settings"].forEach((name) => {
        SB.$(`view-${name}`).hidden = name !== next;
      });
      document.querySelectorAll(".sidebar button").forEach((button) => {
        button.classList.toggle("active", button.dataset.nav === next);
      });
      if (next === "dashboard") SB.dashboard.paint(app);
      if (next === "catalogue") SB.catalogue.paint(app);
      if (next === "events") SB.events.paint(app);
      if (next === "reader") SB.reader.paint(app);
      if (next === "settings") SB.settings.paint(app);
      app.syncReaderScan();
    },

    refresh() {
      if (app.view === "dashboard") SB.dashboard.paint(app);
      else if (app.view === "catalogue") SB.catalogue.paint(app);
      else if (app.view === "events") SB.events.paint(app);
      else if (app.view === "reader") SB.reader.paint(app);
      else app.setReaderPill();
    },

    stopCamera() {
      if (app.cameraStream) app.cameraStream.getTracks().forEach((track) => track.stop());
      app.cameraStream = null;
    },

    async applyWake() {
      if (!app.state || !app.state.settings.display.keepScreenOn) {
        if (app.wakeLock) {
          try { await app.wakeLock.release(); } catch { /* released */ }
          app.wakeLock = null;
        }
        return;
      }
      try {
        if (navigator.wakeLock) app.wakeLock = await navigator.wakeLock.request("screen");
      } catch {
        /* Stand-by policy can deny this. */
      }
    },

    applyGps() {
      if (app.geoWatch && navigator.geolocation) navigator.geolocation.clearWatch(app.geoWatch);
      app.geoWatch = 0;
      if (!app.state.settings.location.includeGps || !navigator.geolocation) return;
      app.geoWatch = navigator.geolocation.watchPosition(
        (pos) => { app.gps = { lat: pos.coords.latitude, lng: pos.coords.longitude }; },
        (err) => SB.toast(err.message),
        { enableHighAccuracy: false, maximumAge: 15000 }
      );
    },

    applySideEffects() {
      app.applyWake();
      app.applyGps();
      app.setWebhookPill();
    },

    noteRead(now) {
      app.readTimes.push(now);
      app.readTimes = app.readTimes.filter((time) => now - time < 1000);
    },

    logRaw(line) {
      const text = String(line || "").replace(/\s+/g, " ").trim();
      if (!text) return;
      app.rawLog.unshift(`${new Date().toLocaleTimeString()}  ${text}`.slice(0, 400));
      app.rawLog = app.rawLog.slice(0, 200);
      if (app.view === "reader") SB.reader.paint(app);
    },

    async commitEvent(event) {
      if (event.type === "removed" && app.tabletMode) {
        if (app.saleOpen()) app.queueRemoval(event.epc);
        else SB.sale.startCheckout(app, event.epc);
      }
      try {
        const body = { type: event.type, epc: event.epc };
        if (app.state.settings.location.includeGps && app.gps) body.gps = app.gps;
        const saved = await SB.api("/api/events", { method: "POST", body: JSON.stringify(body) });
        app.state.events.unshift(saved.event);
        if ((event.type === "added" || event.type === "removed") && app.state.settings.reader.buzzerMuted) {
          SB.beep(event.type === "added" ? 988 : 440, 0.12);
        }
        if (event.type === "unknown") app.pendingUnknown = event.epc;
        if (event.type === "removed" && !app.tabletMode) {
          SB.api("/api/counter/take", {
            method: "POST",
            body: JSON.stringify({ epc: event.epc }),
          }).catch((err) => SB.toast(err.message));
        }
        app.refresh();
      } catch (err) {
        SB.toast(err.message);
      }
    },

    async ingest(raw) {
      if (!app.state) return;
      const now = Date.now();
      app.noteRead(now);
      const classified = app.engine.classifyRead(raw, app.state.settings.reader.epcLength);
      app.lastEpc = classified.epc || String(raw);
      if (!classified.ok) {
        app.logRaw(`dropped ${raw}`);
        app.setReaderPill();
        return;
      }
      app.logRaw(classified.epc);
      const step = app.engine.stepPresence(app.model, classified.epc, now, app.presenceOpts());
      app.model = step.model;
      app.allGoneSince = 0;
      const form = SB.$("view-register");
      if (form && !form.hidden && !app.editing) SB.$("f-epc").value = classified.epc;
      for (const event of step.events) {
        if (event.type === "unknown") {
          app.pendingUnknown = event.epc;
          SB.$("kiosk-note").hidden = false;
          SB.$("kiosk-note").textContent = `Unregistered tag ${event.epc}`;
          const prev = app.unknownAt.get(event.epc) || 0;
          if (now - prev < 30000) continue;
          app.unknownAt.set(event.epc, now);
        } else if (event.type === "added" || event.type === "removed") {
          const product = app.productOf(event.epc);
          if (product) {
            SB.$("kiosk-note").hidden = false;
            SB.$("kiosk-note").textContent = `${product.name} · EPC ${event.epc}`;
          }
        }
        await app.commitEvent(event);
      }
      if (app.tabletMode && classified.ok) SB.sale.noteReturn(app, classified.epc);
      app.refresh();
      if (app.tabletMode) SB.kiosk.paintBanner(app);
      app.syncReaderScan();
    },

    sweep() {
      if (!app.state) return;
      const now = Date.now();
      app.manualHeld.forEach((epc) => {
        if (!app.productOf(epc)) return;
        if (app.model.inBox.includes(epc)) {
          app.model.lastSeen[epc] = now;
          return;
        }
        if ((app.model.cooldown[epc] || 0) <= now) {
          const held = app.engine.stepPresence(app.model, epc, now, app.presenceOpts());
          app.model = held.model;
          held.events.forEach((event) => app.commitEvent(event));
        }
      });
      const before = app.model.inBox.slice();
      const step = app.engine.stepPresence(app.model, null, now, app.presenceOpts());
      const removed = step.events.filter((event) => event.type === "removed");
      if (removed.length > 1 && step.model.inBox.length === 0 && before.length > 1) {
        if (!app.allGoneSince) app.allGoneSince = now;
        if (now - app.allGoneSince < app.presenceOpts().timeoutMs) {
          SB.sale.updatePayTimer(app);
          app.syncReaderScan();
          return;
        }
      } else {
        app.allGoneSince = 0;
      }
      const changed = step.events.length > 0;
      app.model = step.model;
      step.events.forEach((event) => app.commitEvent(event));
      if (SB.$("clock")) SB.$("clock").textContent = SB.clockText();
      app.readTimes = app.readTimes.filter((time) => now - time < 1000);
      if (changed || app.view === "dashboard" || app.view === "reader") app.refresh();
      SB.sale.updatePayTimer(app);
      app.syncReaderScan();
    },

    needsActiveScan() {
      if (app.usbPhase === "learning") return true;
      if (app.view !== "kiosk") return true;
      if (app.pendingUnknown || app.counterUnknownEpc) return true;
      if (app.localSale && (app.localSale.screen === "pay" || app.localSale.screen === "thanks")) return true;
      return app.model.inBox.length > 0;
    },

    syncReaderScan() {
      if (!app.usbReader || !app.usbReader.isConnected()) return;
      if (app.needsActiveScan()) app.usbReader.startInventory();
      else if (app.usbPhase === "watching") app.usbReader.pauseInventory();
    },

    isSupportedHidReader(device) {
      return device.vendorId === 0x04d8 && [0x003f, 0x033f].includes(device.productId);
    },

    async connectUsbReader(request) {
      if (!app.usbReader) throw new Error("USB reader support did not load.");
      app.usbReader.on("tag", (epc) => app.ingest(epc));
      app.usbReader.on("raw", (line) => app.logRaw(`USB ${line}`));
      app.usbReader.on("status", (status) => {
        if (status && status.label) app.readerInfo.device = status.label;
        if (status && status.connected && app.usbPhase === "idle") app.usbPhase = "learning";
        app.refresh();
        SB.kiosk.paintBanner(app);
      });
      app.usbPhase = "learning";
      const opened = await app.usbReader.connect({ request: Boolean(request) });
      if (!opened) {
        app.usbPhase = "idle";
        return false;
      }
      const info = app.usbReader.info();
      app.readerInfo = {
        device: info.device || "USB reader",
        vid: SB.hexId(info.vid),
        pid: SB.hexId(info.pid),
      };
      app.usbPhase = "learning";
      setTimeout(() => {
        if (app.usbReader.isConnected()) app.usbPhase = "watching";
        SB.kiosk.paintBanner(app);
        app.refresh();
        app.syncReaderScan();
      }, 3000);
      SB.toast("USB reader connected");
      app.refresh();
      SB.kiosk.paintBanner(app);
      return true;
    },

    onHidReport(event) {
      const bytes = new Uint8Array(event.data.buffer);
      const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
      const ascii = Array.from(bytes).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : " ")).join("");
      app.logRaw(`HID ${hex}`);
      app.ingest(ascii.trim() ? ascii : hex);
    },

    async readSerial() {
      const decoder = new TextDecoder();
      let carry = "";
      while (app.serialPort && app.serialPort.readable && !app.serialAbort) {
        const reader = app.serialPort.readable.getReader();
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done || app.serialAbort) break;
            carry += decoder.decode(value, { stream: true });
            const parts = carry.split(/\r?\n/);
            carry = parts.pop();
            parts.forEach((line) => app.ingest(line));
            if (carry.length > 240) {
              app.ingest(carry);
              carry = "";
            }
          }
        } catch (err) {
          app.logRaw(err.message);
          break;
        } finally {
          reader.releaseLock();
        }
      }
    },

    async disconnectReader(announce) {
      app.serialAbort = true;
      if (app.hidDevice) {
        app.hidDevice.removeEventListener("inputreport", app.onHidReport);
        try { await app.hidDevice.close(); } catch { /* already closed */ }
        app.hidDevice = null;
      }
      if (app.serialPort) {
        try { await app.serialPort.close(); } catch { /* already closed */ }
        app.serialPort = null;
      }
      if (app.usbReader && app.usbReader.isConnected()) await app.usbReader.disconnect(false);
      app.usbPhase = "idle";
      app.readerInfo = { device: "none", vid: "n/a", pid: "n/a" };
      if (app.model.inBox.length) {
        const missing = app.engine.markMissing(app.model);
        app.model = missing.model;
        for (const event of missing.events) await app.commitEvent(event);
      }
      if (announce) SB.toast("Reader disconnected");
      app.refresh();
    },

    async connectReader() {
      if (app.readerLive()) {
        await app.disconnectReader(true);
        return;
      }
      const mode = app.state.settings.reader.mode;
      if (mode === "hid-keyboard" && !app.tabletMode) {
        SB.toast("Keyboard wedge is listening automatically. Scan a tag to test the reader.");
        return;
      }
      try {
        if (app.tabletMode || mode === "raw-hid" || (mode === "auto" && (window.navigator.hid || window.navigator.usb))) {
          if (app.usbReader && app.usbReader.canUseUsb()) {
            await app.connectUsbReader(true);
            return;
          }
          if (app.tabletMode) throw new Error("Open this page in Chrome on the tablet, then tap Connect reader.");
        }
        if (mode === "raw-hid" || (mode === "auto" && window.navigator.hid)) {
          if (!navigator.hid) throw new Error("This browser has no raw HID. Use Edge or Chrome, or choose HID keyboard.");
          const devices = mode === "auto" ? (await navigator.hid.getDevices()).filter(app.isSupportedHidReader) : [];
          app.hidDevice = devices[0] || await navigator.hid.requestDevice({
            filters: [
              { vendorId: 0x04d8, productId: 0x003f },
              { vendorId: 0x04d8, productId: 0x033f },
            ],
          });
          if (!app.hidDevice) return;
          if (!app.hidDevice.opened) await app.hidDevice.open();
          app.readerInfo = {
            device: app.hidDevice.productName || "HID reader",
            vid: SB.hexId(app.hidDevice.vendorId),
            pid: SB.hexId(app.hidDevice.productId),
          };
          app.hidDevice.addEventListener("inputreport", app.onHidReport);
          SB.toast("Reader connected");
        } else {
          if (!navigator.serial) throw new Error("This browser has no serial port. Use Edge or Chrome, or choose HID keyboard.");
          app.serialPort = await navigator.serial.requestPort();
          await app.serialPort.open({ baudRate: Number(app.state.settings.reader.baud) || 9600 });
          const info = app.serialPort.getInfo ? app.serialPort.getInfo() : {};
          app.readerInfo = { device: "Serial reader", vid: SB.hexId(info.usbVendorId), pid: SB.hexId(info.usbProductId) };
          app.serialAbort = false;
          app.readSerial();
          SB.toast("Serial reader connected");
        }
      } catch (err) {
        if (err.name !== "NotFoundError") SB.toast(err.message);
      }
      app.refresh();
    },

    bind() {
      SB.login.bind(app);
      SB.register.bind(app);

      document.body.addEventListener("click", async (event) => {
        const nav = event.target.closest("[data-nav]");
        if (nav) {
          app.showView(nav.dataset.nav === "kiosk" ? "kiosk" : nav.dataset.nav);
          return;
        }
        const action = event.target.closest("[data-action]");
        if (!action) return;
        const name = action.dataset.action;
        if (name === "add-product") SB.register.open(app, "");
        if (name === "close-register") app.showView(app.backView || "catalogue");
        if (name === "edit-product") SB.register.open(app, action.dataset.epc);
        if (name === "clear-key") SB.settings.save(app, { payments: { clearKeySecret: true } }, "Razorpay secret cleared");
        if (name === "clear-rzp-webhook") SB.settings.save(app, { payments: { clearRazorpayWebhookSecret: true } }, "Razorpay webhook secret cleared");
        if (name === "clear-webhook") SB.settings.save(app, { webhook: { clearSecret: true } }, "Webhook secret cleared");
        if (name === "retry") {
          try {
            const data = await SB.api("/api/events/retry", { method: "POST", body: "{}" });
            app.state = SB.asState(data, app.state);
            SB.events.paint(app);
            SB.toast(data.results.length ? "Retried failed events" : "No failed events");
          } catch (err) {
            SB.toast(err.message);
          }
        }
        if (name === "csv") SB.download("/api/export.csv", "smartbox-events.csv").catch((err) => SB.toast(err.message));
        if (name === "json") SB.download("/api/export.json", "smartbox-events.json").catch((err) => SB.toast(err.message));
      });

      document.body.addEventListener("click", (event) => {
        const quantityStep = event.target.closest("[data-quantity-step]");
        if (quantityStep) {
          const quantity = SB.$("f-stock");
          const current = Number(quantity.value);
          const step = Number(quantityStep.dataset.quantityStep);
          quantity.value = String(Math.max(0, (Number.isFinite(current) ? current : 0) + step));
          return;
        }
        const save = event.target.closest("[data-save]");
        if (save) SB.settings.save(app, SB.settings.collect(save.dataset.save), "Saved");
        const cat = event.target.closest("[data-cat]");
        if (cat) {
          SB.$("f-category").value = cat.dataset.cat;
          SB.markSeg(SB.$("category-chips"), "cat", cat.dataset.cat);
        }
        const mode = event.target.closest("[data-mode]");
        if (mode && event.target.closest(".seg")) {
          SB.settings.save(app, { reader: { mode: mode.dataset.mode } }, "Reader mode saved");
        }
        const baud = event.target.closest("[data-baud]");
        if (baud) SB.settings.save(app, { reader: { baud: Number(baud.dataset.baud) } }, "Baud rate saved");
        const image = event.target.closest("[data-image]");
        if (image) {
          SB.settings.save(app, {
            webhook: { imageMode: image.dataset.image, url: SB.$("wh-url").value, secret: SB.$("wh-secret").value },
          }, "Image setting saved");
        }
        const mute = event.target.closest("[data-mute]");
        if (mute) {
          SB.settings.save(
            app,
            { reader: { buzzerMuted: mute.dataset.mute === "true" } },
            mute.dataset.mute === "true" ? "App will beep on insert and removal" : "Reader buzzer left to the device"
          );
        }
      });

      SB.$("search").oninput = () => SB.catalogue.paint(app);
      SB.$("type-filters").onclick = (event) => {
        const button = event.target.closest("button");
        if (!button) return;
        SB.markSeg(SB.$("type-filters"), "type", button.dataset.type);
        SB.events.paint(app);
      };
      SB.$("status-filters").onclick = (event) => {
        const button = event.target.closest("button");
        if (!button) return;
        SB.markSeg(SB.$("status-filters"), "status", button.dataset.status);
        SB.events.paint(app);
      };

      SB.$("connect-reader").onclick = () => app.connectReader();
      SB.$("reader-pill").onclick = () => app.connectReader();
      if (SB.$("connect-home")) SB.$("connect-home").onclick = () => app.connectReader();
      SB.$("beep-test").onclick = () => SB.beep(880, 0.12);
      SB.$("settings-beep").onclick = () => SB.beep(880, 0.12);
      SB.$("clear-raw").onclick = () => {
        app.rawLog = [];
        SB.reader.paint(app);
      };
      SB.$("manual-fill").onclick = () => {
        SB.$("manual-epc").value = SB.reader.demoEpc(app);
      };
      SB.$("manual-present").onclick = () => {
        const epc = SB.$("manual-epc").value || SB.reader.demoEpc(app);
        SB.$("manual-epc").value = epc;
        const classified = app.engine.classifyRead(epc, app.state.settings.reader.epcLength);
        if (classified.ok) app.manualHeld.add(classified.epc);
        app.ingest(epc);
      };
      SB.$("manual-remove").onclick = () => {
        const classified = app.engine.classifyRead(SB.$("manual-epc").value, app.state.settings.reader.epcLength);
        if (!classified.ok) return SB.toast("Enter an EPC of the configured length");
        app.manualHeld.delete(classified.epc);
        app.model.lastSeen[classified.epc] = Date.now() - app.presenceOpts().timeoutMs - 5;
        app.sweep();
      };

      SB.$("rzp-enabled").onchange = () => SB.settings.save(app, { payments: { razorpayEnabled: SB.$("rzp-enabled").checked } });
      SB.$("gps-enabled").onchange = () => SB.settings.save(app, { location: { includeGps: SB.$("gps-enabled").checked } });
      SB.$("per-loc").onchange = () => SB.settings.save(app, { location: { perLocationPrices: SB.$("per-loc").checked } });
      SB.$("keep-awake").onchange = () => SB.settings.save(app, { display: { keepScreenOn: SB.$("keep-awake").checked } });
      SB.$("rf-power").oninput = () => { SB.$("rf-label").textContent = SB.$("rf-power").value; };
      SB.$("rf-power").onchange = () => SB.settings.save(app, { reader: { rfPowerDbm: Number(SB.$("rf-power").value) } });
      SB.$("absent-timeout").oninput = () => {
        SB.$("timeout-label").textContent = Number(SB.$("absent-timeout").value).toFixed(1).replace(".0", "");
      };
      SB.$("absent-timeout").onchange = () => SB.settings.save(app, { presence: { absentTimeoutSec: Number(SB.$("absent-timeout").value) } });
      SB.$("cooldown").oninput = () => { SB.$("cool-label").textContent = Number(SB.$("cooldown").value).toFixed(1); };
      SB.$("cooldown").onchange = () => SB.settings.save(app, { presence: { cooldownSec: Number(SB.$("cooldown").value) } });
      SB.$("epc-len").onchange = () => SB.settings.save(app, { reader: { epcLength: Number(SB.$("epc-len").value) } });

      SB.$("check-keys").onclick = async () => {
        try {
          if (SB.$("rzp-secret").value || SB.$("rzp-key").value) await SB.settings.save(app, SB.settings.collect("razorpay"));
          await SB.api("/api/payments/check", { method: "POST", body: "{}" });
          SB.$("key-result").textContent = "Razorpay accepted these keys.";
        } catch (err) {
          SB.$("key-result").textContent = err.message;
        }
      };
      SB.$("test-webhook").onclick = async () => {
        try {
          await SB.settings.save(app, SB.settings.collect("webhook"));
          const result = await SB.api("/api/webhook/test", { method: "POST", body: "{}" });
          SB.$("webhook-result").textContent = result.status === "sent" ? "Test webhook was accepted." : result.error || "Webhook is not set.";
        } catch (err) {
          SB.$("webhook-result").textContent = err.message;
        }
      };
      SB.$("backup").onclick = async () => {
        const data = await SB.api("/api/backup");
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "smartbox-backup.json";
        link.click();
      };
      SB.$("restore").onclick = () => SB.$("restore-file").click();
      SB.$("restore-file").onchange = async () => {
        const file = SB.$("restore-file").files[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          app.state = SB.asState(await SB.api("/api/restore", { method: "POST", body: JSON.stringify(data) }), app.state);
          app.model = app.engine.emptyModel();
          SB.storage.schedule(app);
          SB.toast("Backup restored");
          app.showView("catalogue");
        } catch (err) {
          SB.toast(err.message);
        }
      };

      SB.$("pay-close").onclick = () => { SB.$("pay").hidden = true; };
      SB.$("sale-paid").onclick = async () => {
        if (app.tabletMode) return SB.sale.confirmPaid(app);
        try { await SB.api("/api/counter/paid", { method: "POST", body: "{}" }); }
        catch (err) { SB.toast(err.message); }
      };
      SB.$("sale-dismiss").onclick = async () => {
        if (app.tabletMode) return SB.sale.dismiss(app);
        try { await SB.api("/api/counter/dismiss", { method: "POST", body: "{}" }); }
        catch (err) { SB.toast(err.message); }
      };

      let wedge = "";
      let wedgeStart = 0;
      let wedgeLast = 0;
      window.addEventListener("keydown", (event) => {
        if (!app.wedgeArmed()) return;
        if (event.key === "Enter") {
          const fast = wedge.length >= 8 && (Date.now() - wedgeStart) / wedge.length < 50;
          if (fast) {
            event.preventDefault();
            const active = document.activeElement;
            if (active && "value" in active) {
              active.value = String(active.value).slice(0, Math.max(0, active.value.length - wedge.length));
            }
            const code = wedge;
            wedge = "";
            app.ingest(code);
          } else {
            wedge = "";
          }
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
        if (document.visibilityState === "visible") app.applyWake();
      });
      setInterval(() => app.sweep(), 300);
    },

    async pollCounter() {
      try {
        const response = await fetch("/api/counter", { cache: "no-store" });
        if (!response.ok) return;
        const data = await response.json();
        SB.sale.render(app, SB.sale.holdLocal(app, data));
      } catch {
        /* The page stays on the banner until the local server answers. */
      }
    },

    async boot() {
      app.bind();
      app.pollCounter();
      setInterval(() => app.pollCounter(), 400);
      try {
        app.state = SB.asState(await SB.api("/api/state"), app.state);
        await SB.storage.restore(app);
        await SB.storage.restorePayments(app);
      } catch {
        SB.$("kiosk-note").hidden = false;
        SB.$("kiosk-note").textContent = "SmartBox could not reach its local server.";
        return;
      }
      app.applySideEffects();
      if (sessionStorage.getItem("smartbox-staff") === "1") app.showView("dashboard");
      if (app.tabletMode) {
        document.body.classList.add("tablet-kiosk");
        SB.kiosk.paintBanner(app);
        try { await app.connectUsbReader(false); } catch { /* First connect needs a tap. */ }
        return;
      }
      if (app.state.settings.reader.mode === "auto") {
        try {
          if (navigator.hid && navigator.hid.getDevices) {
            const devices = (await navigator.hid.getDevices()).filter(app.isSupportedHidReader);
            if (devices.length) {
              app.hidDevice = devices[0];
              if (!app.hidDevice.opened) await app.hidDevice.open();
              app.readerInfo = {
                device: app.hidDevice.productName || "HID reader",
                vid: SB.hexId(app.hidDevice.vendorId),
                pid: SB.hexId(app.hidDevice.productId),
              };
              app.hidDevice.addEventListener("inputreport", app.onHidReport);
            }
          }
        } catch {
          /* Permission is remembered only after a user gesture. */
        }
      }
    },
  };

  SB.app = app;
  app.boot();
})(window.SmartBox = window.SmartBox || {});

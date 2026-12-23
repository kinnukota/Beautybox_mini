(function (root) {
  const READERS = [
    { vendorId: 0x04d8, productId: 0x003f, protocol: "ad", label: "RFID Reader USB AD" },
    { vendorId: 0x04d8, productId: 0x033f, protocol: "md", label: "RFID Reader USB" },
  ];

  function specFor(vendorId, productId) {
    return READERS.find((item) => item.vendorId === vendorId && item.productId === productId) || null;
  }

  function isSupported(device) {
    return Boolean(device && specFor(device.vendorId, device.productId));
  }

  function asBytes(value) {
    if (!value) return new Uint8Array(0);
    if (value instanceof Uint8Array) return value;
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return Uint8Array.from(value);
  }

  function unwrapReport(data, protocol) {
    const buf = asBytes(data);
    if (protocol === "ad") {
      if (buf.length >= 4 && buf[1] === 0x82) return buf.subarray(3, 3 + buf[2]);
      if (buf.length >= 3 && buf[0] === 0x82) return buf.subarray(2, 2 + buf[1]);
      return buf;
    }
    if (buf.length >= 3 && buf[1] > 0 && 2 + buf[1] <= buf.length) return buf.subarray(2, 2 + buf[1]);
    if (buf.length >= 2 && buf[0] > 0 && 1 + buf[0] <= buf.length) return buf.subarray(1, 1 + buf[0]);
    return buf;
  }

  function buildReport(frame, protocol, reportLength) {
    const data = asBytes(frame);
    const prefix = protocol === "ad" ? Uint8Array.of(0x81, data.length & 0xff) : Uint8Array.of(data.length & 0xff);
    const report = new Uint8Array(reportLength);
    report.set(prefix, 1);
    report.set(data, 1 + prefix.length);
    return report;
  }

  function withReportId(reportId, data) {
    const bytes = asBytes(data);
    if (!reportId) return bytes;
    const out = new Uint8Array(bytes.length + 1);
    out[0] = reportId;
    out.set(bytes, 1);
    return out;
  }

  function createUsbReader() {
    const rcp = root.SmartRcp;
    let hidDevice = null;
    let usbDevice = null;
    let usbInterface = 0;
    let usbIn = 0;
    let usbOut = 0;
    let usbPacket = 64;
    let protocol = "md";
    let reportLength = 65;
    let parser = rcp.createParser();
    let inbox = [];
    let pollTimer = 0;
    let idleTimer = 0;
    let burstStopTimer = 0;
    let scanPeriod = 0;
    let stallTimer = 0;
    let reading = false;
    let connected = false;
    let label = "";
    let readerParams = null;
    let inventoryMode = "off";
    let inventoryLock = Promise.resolve();
    const handlers = { tag: null, status: null, raw: null };

    function emit(name, value) {
      if (typeof handlers[name] === "function") handlers[name](value);
    }

    function setStatus(next) {
      emit("status", Object.assign({
        connected,
        label,
        error: "",
        inventory: connected ? "active" : "off",
      }, next || {}));
    }

    function onFrame(event) {
      if (event.type === "tag" && event.epc) emit("tag", event.epc);
      else inbox.push(event);
      if (inbox.length > 40) inbox.shift();
    }

    function onBytes(chunk) {
      const bytes = asBytes(chunk);
      if (!bytes.length) return;
      emit("raw", Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join(""));
      const payload = unwrapReport(bytes, protocol);
      parser.push(payload && payload.length ? payload : bytes).forEach(onFrame);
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

    async function writeFrame(frame) {
      const lengths = reportLength === 65 ? [65, 64] : [reportLength, 65, 64];
      let lastError = null;
      for (const length of lengths) {
        const report = buildReport(frame, protocol, length);
        try {
          if (hidDevice) {
            await hidDevice.sendReport(report[0], report.subarray(1));
          } else if (usbDevice) {
            if (usbOut) await usbDevice.transferOut(usbOut, report);
            else {
              await usbDevice.controlTransferOut({
                requestType: "class",
                recipient: "interface",
                request: 0x09,
                value: 0x0200,
                index: usbInterface,
              }, report);
            }
          } else {
            throw new Error("Reader is not connected.");
          }
          reportLength = length;
          return;
        } catch (err) {
          lastError = err;
        }
      }
      throw lastError || new Error("USB write failed.");
    }

    function withInventoryLock(task) {
      inventoryLock = inventoryLock.then(task, task);
      return inventoryLock;
    }

    function tunedParams(params, workMode) {
      const next = new Uint8Array(params);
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
        readerParams = new Uint8Array(frame.info);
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
      idleTimer = 0;
    }

    function stopBurst() {
      clearTimeout(burstStopTimer);
      burstStopTimer = 0;
      if (!connected) return;
      writeFrame(rcp.stopAutoInventoryFrame()).catch(() => {});
    }

    function runBurst() {
      if (!connected) return;
      clearTimeout(burstStopTimer);
      writeFrame(rcp.stopAutoInventoryFrame()).catch(() => {});
      writeFrame(rcp.identifyMultipleFrame()).catch(() => {});
      writeFrame(rcp.startAutoInventoryFrame()).catch(() => {});
      burstStopTimer = setTimeout(stopBurst, inventoryMode === "idle" ? 280 : 420);
    }

    async function holdCommandMode() {
      try {
        await writeFrame(rcp.stopAutoInventoryFrame());
      } catch {
        /* The next burst still ends with a stop command. */
      }
      try {
        await applyWorkMode(0x01);
      } catch (err) {
        setStatus({ error: err.message });
      }
    }

    function setScanLoop(period, mode) {
      if (inventoryMode === mode && scanPeriod === period && pollTimer) return;
      stopIdleScan();
      clearInterval(pollTimer);
      scanPeriod = period;
      inventoryMode = mode;
      runBurst();
      pollTimer = setInterval(runBurst, period);
      setStatus({ inventory: mode, error: "" });
    }

    async function startInventory() {
      if (!connected) return;
      if (inventoryMode === "watch" && pollTimer) return;
      setStatus({ inventory: "starting" });
      await holdCommandMode();
      setScanLoop(800, "watch");
    }

    async function pauseInventory() {
      if (!connected) return;
      if (inventoryMode === "idle" && pollTimer) return;
      await holdCommandMode();
      setScanLoop(1600, "idle");
    }

    async function openHid(device) {
      hidDevice = device;
      const spec = specFor(device.vendorId, device.productId);
      protocol = spec ? spec.protocol : "md";
      label = (spec && spec.label) || device.productName || "HID reader";
      if (!device.opened) await device.open();
      device.addEventListener("inputreport", (event) => {
        onBytes(withReportId(event.reportId, event.data));
      });
    }

    function pickUsbInterface(device) {
      const configs = device.configurations || [];
      for (const config of configs) {
        for (const iface of config.interfaces || []) {
          for (const alt of iface.alternates || []) {
            const endpoints = alt.endpoints || [];
            const inn = endpoints.find((ep) => ep.direction === "in");
            if (!inn) continue;
            const out = endpoints.find((ep) => ep.direction === "out");
            return {
              configurationValue: config.configurationValue,
              interfaceNumber: iface.interfaceNumber,
              alternateSetting: alt.alternateSetting,
              inEndpoint: inn.endpointNumber,
              outEndpoint: out ? out.endpointNumber : 0,
              packetSize: inn.packetSize || 64,
            };
          }
        }
      }
      return null;
    }

    async function readUsbLoop() {
      reading = true;
      while (reading && usbDevice && usbDevice.opened) {
        try {
          const result = await usbDevice.transferIn(usbIn, usbPacket);
          if (result && result.data) onBytes(result.data);
        } catch (err) {
          if (!reading) break;
          setStatus({ connected: false, error: err.message, inventory: "off" });
          break;
        }
      }
    }

    async function openUsb(device) {
      usbDevice = device;
      const spec = specFor(device.vendorId, device.productId);
      protocol = spec ? spec.protocol : "md";
      label = (spec && spec.label) || device.productName || "USB reader";
      if (!device.opened) await device.open();
      if (device.configuration == null) await device.selectConfiguration(1);
      const picked = pickUsbInterface(device);
      if (!picked) throw new Error("This USB reader has no data endpoint Chrome can open.");
      usbInterface = picked.interfaceNumber;
      usbIn = picked.inEndpoint;
      usbOut = picked.outEndpoint;
      usbPacket = Math.max(64, picked.packetSize || 64);
      if (device.configuration.configurationValue !== picked.configurationValue) {
        await device.selectConfiguration(picked.configurationValue);
      }
      await device.claimInterface(usbInterface);
      if (picked.alternateSetting) await device.selectAlternateInterface(usbInterface, picked.alternateSetting);
      readUsbLoop();
    }

    async function findGranted() {
      if (navigator.hid && navigator.hid.getDevices) {
        const devices = (await navigator.hid.getDevices()).filter(isSupported);
        if (devices[0]) return { kind: "hid", device: devices[0] };
      }
      if (navigator.usb && navigator.usb.getDevices) {
        const devices = (await navigator.usb.getDevices()).filter(isSupported);
        if (devices[0]) return { kind: "usb", device: devices[0] };
      }
      return null;
    }

    async function requestDevice() {
      const filters = READERS.map((item) => ({ vendorId: item.vendorId, productId: item.productId }));
      if (navigator.hid && navigator.hid.requestDevice) {
        try {
          const devices = await navigator.hid.requestDevice({ filters });
          if (devices && devices[0]) return { kind: "hid", device: devices[0] };
        } catch (err) {
          if (err && err.name === "NotFoundError") throw err;
        }
      }
      if (navigator.usb && navigator.usb.requestDevice) {
        const device = await navigator.usb.requestDevice({
          filters: [{ vendorId: 0x04d8 }],
        });
        if (!isSupported(device)) throw new Error("That USB device is not the RFID reader.");
        return { kind: "usb", device };
      }
      throw new Error("This browser cannot open USB devices. Use Chrome on the Android tablet.");
    }

    async function connect(options) {
      const wantRequest = Boolean(options && options.request);
      await disconnect(false);
      parser = rcp.createParser();
      inbox = [];
      const found = wantRequest ? await requestDevice() : await findGranted();
      if (!found) return false;
      if (found.kind === "hid") await openHid(found.device);
      else await openUsb(found.device);
      connected = true;
      stallTimer = setInterval(() => {
        if (parser.buffered() > 0) parser.stall().forEach(onFrame);
      }, 400);
      try {
        await writeFrame(rcp.getInfoFrame());
        const info = await waitFrame((frame) => frame.type === "info", 800);
        if (info && info.text) label = info.text;
      } catch (err) {
        setStatus({ error: err.message });
      }
      inventoryMode = "off";
      readerParams = null;
      scanPeriod = 0;
      await holdCommandMode();
      await startInventory();
      setStatus({ connected: true, label, inventory: inventoryMode === "idle" ? "idle" : "watch" });
      return true;
    }

    async function disconnect(announce) {
      reading = false;
      stopBurst();
      connected = false;
      inventoryMode = "off";
      readerParams = null;
      scanPeriod = 0;
      stopIdleScan();
      clearInterval(pollTimer);
      clearInterval(stallTimer);
      pollTimer = 0;
      stallTimer = 0;
      if (hidDevice) {
        try { await hidDevice.close(); } catch (err) { /* already closed */ }
        hidDevice = null;
      }
      if (usbDevice) {
        try { await usbDevice.releaseInterface(usbInterface); } catch (err) { /* ignore */ }
        try { await usbDevice.close(); } catch (err) { /* already closed */ }
        usbDevice = null;
      }
      label = "";
      if (announce) setStatus({ connected: false, inventory: "off" });
    }

    return {
      connect,
      disconnect,
      startInventory() { return withInventoryLock(startInventory); },
      pauseInventory() { return withInventoryLock(pauseInventory); },
      inventoryMode() { return inventoryMode; },
      isConnected() { return connected; },
      info() {
        const device = hidDevice || usbDevice;
        return {
          device: label || "none",
          vid: device ? device.vendorId : null,
          pid: device ? device.productId : null,
        };
      },
      on(name, handler) { handlers[name] = handler; },
      canUseUsb() {
        return Boolean((navigator.hid && navigator.hid.requestDevice) || (navigator.usb && navigator.usb.requestDevice));
      },
    };
  }

  root.SmartUsbReader = { createUsbReader, isSupported, READERS };
})(typeof window !== "undefined" ? window : globalThis);

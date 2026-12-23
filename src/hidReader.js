// The RFID Demo (V3.4.1.2) opens this reader as USB HID, not only as a COM port.
// ADSDK.Device.ADUsb uses Microchip IDs:
//   04D8:003F  older "AD" reports, marker 0x81 out / 0x82 in
//   04D8:033F  "MD" reports, a length byte then the RCP frame
// Windows HID writes are [reportId][payload...] padded to the output report length.

const READERS = [
  { vendorId: 0x04d8, productId: 0x003f, protocol: "ad", label: "RFID Reader USB AD" },
  { vendorId: 0x04d8, productId: 0x033f, protocol: "md", label: "RFID Reader USB" },
];

let HID = null;
let loadError = "";

try {
  HID = require("node-hid");
} catch (error) {
  loadError = error.message;
}

function specFor(vendorId, productId) {
  return READERS.find((item) => item.vendorId === vendorId && item.productId === productId) || null;
}

function isHidPath(path) {
  return /hid#|vid_04d8|\\\\\?\\hid/i.test(String(path || ""));
}

function listHidPorts() {
  if (!HID) return [];
  let devices = [];
  try {
    devices = HID.devices();
  } catch {
    return [];
  }
  const matched = devices.filter((device) => specFor(device.vendorId, device.productId));
  const usable = matched.filter((device) => !(device.usagePage === 1 && device.usage === 6));
  const vendor = usable.filter((device) => device.usagePage >= 0xff00);
  const pool = vendor.length ? vendor : usable;
  const seen = new Set();
  return (pool.length ? pool : matched)
    .filter((device) => {
      if (!device.path || seen.has(device.path)) return false;
      seen.add(device.path);
      return true;
    })
    .map((device) => {
      const spec = specFor(device.vendorId, device.productId);
      return {
        path: device.path,
        friendlyName: spec.label,
        manufacturer: device.manufacturer || device.product || "RFIDReader",
        vendorId: device.vendorId.toString(16).padStart(4, "0"),
        productId: device.productId.toString(16).padStart(4, "0"),
        kind: "hid",
        protocol: spec.protocol,
      };
    });
}

function unwrapReport(data, protocol) {
  const buf = Buffer.from(data);
  if (protocol === "ad") {
    if (buf.length >= 4 && buf[1] === 0x82) return buf.subarray(3, 3 + buf[2]);
    if (buf.length >= 3 && buf[0] === 0x82) return buf.subarray(2, 2 + buf[1]);
    return null;
  }
  if (buf.length >= 3 && buf[1] > 0 && 2 + buf[1] <= buf.length) return buf.subarray(2, 2 + buf[1]);
  if (buf.length >= 2 && buf[0] > 0 && 1 + buf[0] <= buf.length) return buf.subarray(1, 1 + buf[0]);
  return null;
}

function buildReport(frame, protocol, reportLength) {
  const data = Buffer.from(frame);
  const prefix = protocol === "ad" ? Buffer.from([0x81, data.length & 0xff]) : Buffer.from([data.length & 0xff]);
  const report = Buffer.alloc(reportLength);
  Buffer.concat([prefix, data]).copy(report, 1);
  return [...report];
}

function openHid(devicePath) {
  if (!HID) throw new Error(loadError || "USB HID support did not load. Run npm install in this folder.");
  const info = HID.devices().find((device) => device.path === devicePath);
  const spec = info ? specFor(info.vendorId, info.productId) : null;
  if (!spec) throw new Error("That USB device is not the RFID reader.");

  let device;
  try {
    const Device = HID.HID || HID;
    device = new Device(devicePath);
  } catch (error) {
    const busy = /cannot|access|denied|busy|permission/i.test(error.message);
    throw new Error(
      busy
        ? "Could not open the USB reader. Close RFID Reader Demo so it releases the device."
        : error.message
    );
  }

  const port = {
    isOpen: true,
    protocol: spec.protocol,
    reportLength: 65,
    on(event, handler) {
      this.handlers[event] = handler;
    },
    handlers: {},
    write(frame, callback) {
      const lengths = this.reportLength === 65 ? [65, 64] : [this.reportLength, 65, 64];
      let lastError = null;
      for (const length of lengths) {
        try {
          device.write(buildReport(frame, spec.protocol, length));
          this.reportLength = length;
          if (callback) callback(null);
          return;
        } catch (error) {
          lastError = error;
        }
      }
      if (callback) callback(lastError || new Error("USB write failed."));
    },
    close(callback) {
      this.isOpen = false;
      try {
        device.close();
      } catch {
        // Already closed.
      }
      if (this.handlers.close) this.handlers.close();
      if (callback) callback();
    },
  };

  device.on("data", (data) => {
    const payload = unwrapReport(data, spec.protocol);
    if (payload && payload.length && port.handlers.data) port.handlers.data(Buffer.from(payload));
  });
  device.on("error", (error) => {
    if (port.handlers.error) port.handlers.error(error);
  });

  return port;
}

module.exports = {
  READERS,
  isHidPath,
  listHidPorts,
  unwrapReport,
  buildReport,
  openHid,
};

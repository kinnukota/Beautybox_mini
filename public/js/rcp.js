(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SmartRcp = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const SOI_RESPONSE = 0xcc;
  const SOI_COMMAND = 0x7c;
  const MAX_INFO = 220;
  const RSSI_OFFSET = 239;

  function asBytes(value) {
    if (!value) return new Uint8Array(0);
    if (value instanceof Uint8Array) return value;
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return Uint8Array.from(value);
  }

  function concat(left, right) {
    const a = asBytes(left);
    const b = asBytes(right);
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  function checksum(bytes) {
    const data = asBytes(bytes);
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) sum = (sum + data[i]) & 0xff;
    return (~sum + 1) & 0xff;
  }

  function buildFrame(cid1, cid2, info) {
    const payload = asBytes(info);
    const body = new Uint8Array(6 + payload.length);
    body[0] = SOI_COMMAND;
    body[1] = 0xff;
    body[2] = 0xff;
    body[3] = cid1;
    body[4] = cid2;
    body[5] = payload.length;
    body.set(payload, 6);
    const frame = new Uint8Array(body.length + 1);
    frame.set(body, 0);
    frame[body.length] = checksum(body);
    return frame;
  }

  function getInfoFrame() {
    return buildFrame(0x82, 0x32);
  }

  function getParamsFrame() {
    return buildFrame(0x81, 0x32);
  }

  function setParamsFrame(info) {
    return buildFrame(0x81, 0x31, info);
  }

  function identifyMultipleFrame() {
    return buildFrame(0x11, 0x32);
  }

  function startAutoInventoryFrame() {
    return buildFrame(0x20, 0x01, Uint8Array.of(0x01));
  }

  function stopAutoInventoryFrame() {
    return buildFrame(0x21, 0x01);
  }

  function hex(bytes) {
    return Array.from(asBytes(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  }

  function rssiToDbm(raw) {
    if (raw == null || raw < 0) return null;
    const calibrated = raw - RSSI_OFFSET;
    if (calibrated <= -20 && calibrated >= -100) return calibrated;
    return raw > 127 ? raw - 256 : raw;
  }

  function parseAutoInfo(info) {
    const data = asBytes(info);
    if (data.length < 8) return null;
    const antenna = data[0];
    const pc = (data[1] << 8) | data[2];
    let epcLen = ((pc >>> 11) & 0x1f) * 2;
    if (epcLen < 4 || 3 + epcLen > data.length) epcLen = data.length - 4;
    if (epcLen < 4 || epcLen % 2 !== 0) return null;
    const epc = hex(data.subarray(3, 3 + epcLen));
    const rssiRaw = data.length > 3 + epcLen ? data[3 + epcLen] : null;
    return {
      type: "tag",
      epc,
      pc: pc.toString(16).toUpperCase().padStart(4, "0"),
      antenna,
      rssiRaw,
      rssi: rssiToDbm(rssiRaw),
    };
  }

  function parseClassicSingle(info) {
    const data = asBytes(info);
    if (data.length < 5) return null;
    const epc = hex(data.subarray(1));
    if (epc.length < 8 || epc.length % 2 !== 0) return null;
    return { type: "tag", epc, pc: null, antenna: data[0], rssiRaw: null, rssi: null };
  }

  function tryClassicMulti(buf) {
    if (buf.length < 7) return { status: "need-more" };
    const tagCount = buf[5];
    if (tagCount === 0) return { status: "ok", size: 6, events: [{ type: "empty" }] };
    if (tagCount > 40) return { status: "reject" };

    let offset = 6;
    const events = [];
    for (let i = 0; i < tagCount; i += 1) {
      if (offset >= buf.length) return { status: "need-more" };
      const dataLen = buf[offset];
      if (dataLen < 5 || dataLen > 80) return { status: "reject" };
      if (offset + 1 + dataLen > buf.length) return { status: "need-more" };
      const block = buf.subarray(offset + 1, offset + 1 + dataLen);
      const epc = hex(block.subarray(1, block.length - 1));
      if (epc.length >= 8 && epc.length % 2 === 0) {
        events.push({
          type: "tag",
          epc,
          pc: null,
          antenna: block[0],
          rssiRaw: null,
          rssi: null,
        });
      }
      offset += 1 + dataLen;
    }
    return { status: "ok", size: offset, events };
  }

  function decodeFrame(frame) {
    const cid1 = frame[3];
    const cid2 = frame[4];
    const info = frame.subarray(6, frame.length - 1);
    const events = [];

    if (cid1 === 0x20) {
      const tag = parseAutoInfo(info);
      if (tag) events.push(tag);
      else events.push({ type: "raw", cid1, cid2, info: hex(info) });
    } else if (cid1 === 0x10 && cid2 === 0x00) {
      const tag = parseClassicSingle(info);
      if (tag) events.push(tag);
    } else if (cid1 === 0x11 && (cid2 === 0x01 || cid2 === 0x00) && info.length === 0) {
      events.push({ type: "empty" });
    } else if (cid1 === 0x81 && cid2 === 0x00 && info.length >= 28) {
      events.push({ type: "params", info: info.subarray(0, 28) });
    } else if (cid1 === 0x81 && cid2 === 0x00) {
      events.push({ type: "ack", cid1 });
    } else if (cid1 === 0x82 && cid2 === 0x00) {
      const text = Array.from(info).map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : " ")).join("").replace(/\s+/g, " ").trim();
      events.push({ type: "info", text });
    } else if (cid1 === 0x11 && cid2 === 0x32) {
      const tag = parseAutoInfo(info) || parseClassicSingle(info);
      if (tag) events.push(tag);
    } else {
      events.push({ type: "raw", cid1, cid2, info: hex(info) });
    }

    return events;
  }

  function indexOfByte(buf, value) {
    for (let i = 0; i < buf.length; i += 1) if (buf[i] === value) return i;
    return -1;
  }

  function createParser() {
    let buf = new Uint8Array(0);

    function drain() {
      const events = [];
      while (buf.length > 0) {
        const start = indexOfByte(buf, SOI_RESPONSE);
        if (start < 0) {
          buf = new Uint8Array(0);
          break;
        }
        if (start > 0) buf = buf.subarray(start);
        if (buf.length < 6) break;

        const cid1 = buf[3];
        const cid2 = buf[4];

        if (cid1 === 0x11 && cid2 === 0x00 && buf[5] > 0) {
          const multi = tryClassicMulti(buf);
          if (multi.status === "need-more") break;
          if (multi.status === "reject") {
            buf = buf.subarray(1);
            continue;
          }
          events.push(...multi.events);
          buf = buf.subarray(multi.size);
          continue;
        }

        const infoLen = buf[5];
        if (infoLen > MAX_INFO) {
          buf = buf.subarray(1);
          continue;
        }
        const size = 7 + infoLen;
        if (buf.length < size) break;

        const frame = buf.subarray(0, size);
        if (checksum(frame.subarray(0, size - 1)) !== frame[size - 1]) {
          buf = buf.subarray(1);
          continue;
        }
        events.push(...decodeFrame(frame));
        buf = buf.subarray(size);
      }
      if (buf.length > 4096) buf = buf.subarray(buf.length - 512);
      return events;
    }

    return {
      push(chunk) {
        buf = concat(buf, chunk);
        return drain();
      },
      stall() {
        if (buf.length === 0) return [];
        buf = buf.subarray(1);
        return drain();
      },
      buffered() {
        return buf.length;
      },
    };
  }

  return {
    checksum,
    buildFrame,
    getInfoFrame,
    getParamsFrame,
    setParamsFrame,
    identifyMultipleFrame,
    startAutoInventoryFrame,
    stopAutoInventoryFrame,
    createParser,
    parseAutoInfo,
  };
});

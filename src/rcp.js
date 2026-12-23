// Reader Control Protocol for the QW-series UHF reader used by
// "RFID Reader Demo" (device QW0A). Frames in the demo log look like:
//   CC FF FF 20 05 10 00 30 00 E2 80 69 15 00 00 50 1D A9 12 11 EA BC 12
//   SOI ADR  CID1 CID2 LEN ANT PC    EPC (12 bytes)                    RSSI CHK
// Checksum is the two's complement of the sum of every preceding byte,
// which is the algorithm in the 900 MHz Reader Control Protocol manual.

const SOI_RESPONSE = 0xcc;
const SOI_COMMAND = 0x7c;
const MAX_INFO = 220;

// The QW demo shows 0xBC as -51 dBm and 0xBB as -52 dBm, i.e. byte - 239.
const RSSI_OFFSET = 239;

function checksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 1) sum = (sum + bytes[i]) & 0xff;
  return (~sum + 1) & 0xff;
}

function buildFrame(cid1, cid2, info = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(info) ? info : Buffer.from(info);
  const head = Buffer.from([SOI_COMMAND, 0xff, 0xff, cid1, cid2, payload.length]);
  const body = Buffer.concat([head, payload]);
  return Buffer.concat([body, Buffer.from([checksum(body)])]);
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
  return buildFrame(0x20, 0x01, Buffer.from([0x01]));
}

function stopAutoInventoryFrame() {
  return buildFrame(0x21, 0x01);
}

function rssiToDbm(raw) {
  if (raw == null || raw < 0) return null;
  const calibrated = raw - RSSI_OFFSET;
  if (calibrated <= -20 && calibrated >= -100) return calibrated;
  return raw > 127 ? raw - 256 : raw;
}

function hex(bytes) {
  return Buffer.from(bytes).toString("hex").toUpperCase();
}

function parseAutoInfo(info) {
  if (!info || info.length < 8) return null;
  const antenna = info[0];
  const pc = (info[1] << 8) | info[2];
  let epcLen = ((pc >>> 11) & 0x1f) * 2;
  if (epcLen < 4 || 3 + epcLen > info.length) epcLen = info.length - 4;
  if (epcLen < 4 || epcLen % 2 !== 0) return null;
  const epc = hex(info.subarray(3, 3 + epcLen));
  const rssiRaw = info.length > 3 + epcLen ? info[3 + epcLen] : null;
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
  if (!info || info.length < 5) return null;
  const epc = hex(info.subarray(1));
  if (epc.length < 8 || epc.length % 2 !== 0) return null;
  return { type: "tag", epc, pc: null, antenna: info[0], rssiRaw: null, rssi: null };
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
    events.push({ type: "params", info: Buffer.from(info.subarray(0, 28)) });
  } else if (cid1 === 0x81 && cid2 === 0x00) {
    events.push({ type: "ack", cid1 });
  } else if (cid1 === 0x82 && cid2 === 0x00) {
    const text = info.toString("ascii").replace(/[^\x20-\x7e]+/g, " ").replace(/\s+/g, " ").trim();
    events.push({ type: "info", text });
  } else if (cid1 === 0x11 && cid2 === 0x32) {
    const tag = parseAutoInfo(info) || parseClassicSingle(info);
    if (tag) events.push(tag);
  } else {
    events.push({ type: "raw", cid1, cid2, info: hex(info) });
  }

  return events;
}

function createParser() {
  let buf = Buffer.alloc(0);

  function drain() {
    const events = [];
    while (buf.length > 0) {
      const start = buf.indexOf(SOI_RESPONSE);
      if (start < 0) {
        buf = Buffer.alloc(0);
        break;
      }
      if (start > 0) buf = buf.subarray(start);
      if (buf.length < 6) break;

      const cid1 = buf[3];
      const cid2 = buf[4];

      // Identify-multiple replies pack a tag count where the length byte usually sits.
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
      const next = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buf = Buffer.concat([buf, next]);
      return drain();
    },
    // If a false 0xCC left the parser waiting for a length that never arrives, step ahead.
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

function toHex(buffer) {
  return Buffer.from(buffer)
    .toString("hex")
    .toUpperCase()
    .replace(/(.{2})/g, "$1 ")
    .trim();
}

module.exports = {
  RSSI_OFFSET,
  checksum,
  buildFrame,
  getInfoFrame,
  getParamsFrame,
  setParamsFrame,
  identifyMultipleFrame,
  startAutoInventoryFrame,
  stopAutoInventoryFrame,
  rssiToDbm,
  createParser,
  parseAutoInfo,
  toHex,
};

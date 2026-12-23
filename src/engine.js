(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SmartEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  function classifyRead(raw, epcLength) {
    const length = Number(epcLength) || 24;
    const source = String(raw == null ? "" : raw).toUpperCase();
    const runs = source.match(/[0-9A-F]+/g) || [];
    const exact = runs.filter((run) => run.length === length);
    if (exact.length >= 1) return { ok: true, epc: exact[0] };
    const hex = source.replace(/[^0-9A-F]/g, "");
    if (hex.length === length) return { ok: true, epc: hex };
    return { ok: false, epc: hex };
  }

  function emptyModel() {
    return { inBox: [], lastSeen: {}, cooldown: {} };
  }

  function clone(model) {
    return {
      inBox: model.inBox.slice(),
      lastSeen: Object.assign({}, model.lastSeen),
      cooldown: Object.assign({}, model.cooldown),
    };
  }

  // epc null runs the absence sweep only.
  // Unknown tags are reported and do not enter the box.
  function stepPresence(model, epc, now, opts) {
    const next = clone(model || emptyModel());
    const events = [];
    const timeoutMs = opts.timeoutMs;
    const cooldownMs = opts.cooldownMs;

    if (epc) {
      if (!opts.isKnown(epc)) {
        events.push({ type: "unknown", epc });
      } else {
        next.lastSeen[epc] = now;
        const cooling = (next.cooldown[epc] || 0) > now;
        if (!next.inBox.includes(epc) && !cooling) {
          next.inBox.push(epc);
          events.push({ type: "added", epc });
        }
      }
    }

    next.inBox = next.inBox.filter((id) => {
      const last = next.lastSeen[id] || 0;
      if (now - last >= timeoutMs) {
        next.cooldown[id] = now + cooldownMs;
        events.push({ type: "removed", epc: id });
        return false;
      }
      return true;
    });

    return { model: next, events };
  }

  function markMissing(model) {
    const next = clone(model || emptyModel());
    const events = next.inBox.map((epc) => ({ type: "missing", epc }));
    next.inBox = [];
    next.lastSeen = {};
    return { model: next, events };
  }

  return { classifyRead, emptyModel, stepPresence, markMissing };
});

(function (SB) {
  SB.reader = {
    paint(app) {
      app.setReaderPill();
      SB.markSeg(SB.$("mode-seg"), "mode", app.state.settings.reader.mode);
      SB.$("connect-reader").textContent = app.readerLive() ? "Disconnect" : "Connect reader";
      SB.$("raw-count").textContent = String(app.rawLog.length);
      SB.$("raw-log").textContent = app.rawLog.length
        ? app.rawLog.join("\n")
        : "Nothing received yet. Connect the reader and present a tag.";
    },

    setPill(app) {
      const pill = SB.$("reader-pill");
      const badge = SB.$("reader-badge");
      let text = "Reader disconnected";
      let kind = "";
      if (app.readerLive()) {
        text = "Reader connected";
        kind = "ok";
      } else if (app.tabletMode) {
        text = "Connect USB reader";
        kind = "warn";
      } else if (app.wedgeArmed()) {
        text = "Keyboard wedge";
        kind = "listen";
      }
      if (pill) {
        pill.textContent = text;
        pill.className = `pill ${kind}`.trim();
        pill.setAttribute("aria-label", app.readerLive() ? "Disconnect reader" : "Connect reader");
        pill.title = app.readerLive()
          ? "Disconnect the RFID reader."
          : app.tabletMode
            ? "Connect the USB reader plugged into this tablet."
            : app.wedgeArmed() && app.state.settings.reader.mode === "hid-keyboard"
              ? "Keyboard wedge listens automatically; no connection step is needed."
              : "Connect the RFID reader.";
      }
      if (badge && app.view === "reader") {
        badge.textContent = app.readerLive() ? "Connected" : app.wedgeArmed() ? "Listening" : "Disconnected";
        badge.className = `pill ${kind}`.trim();
        SB.$("rd-device").textContent = app.readerInfo.device;
        SB.$("rd-vid").textContent = app.readerInfo.vid === "n/a" ? "n/a" : `${app.readerInfo.vid} / ${app.readerInfo.pid}`;
        const mode = app.state.settings.reader.mode;
        SB.$("rd-mode").textContent = mode === "raw-hid" ? "Raw HID" : mode === "hid-keyboard" ? "HID keyboard" : "Auto-detect";
        SB.$("rd-rps").textContent = String(app.readTimes.length);
        SB.$("rd-epc").textContent = app.lastEpc || "none";
        const lastProduct = app.lastEpc ? app.productOf(app.lastEpc) : null;
        SB.$("rd-product").textContent = lastProduct ? lastProduct.name : app.lastEpc ? "Unregistered" : "none";
      }
    },

    demoEpc(app) {
      const length = Number(app.state.settings.reader.epcLength) || 24;
      return "E28011700000000000000001".padEnd(length, "0").slice(0, length);
    },
  };
})(window.SmartBox = window.SmartBox || {});

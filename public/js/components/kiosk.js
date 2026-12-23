(function (SB) {
  SB.kiosk = {
    paintBanner(app) {
      if (!app.tabletMode) return;
      const bannerMessage = SB.$("box-banner-message");
      const registerUnknown = SB.$("register-home-unknown");
      const connectHome = SB.$("connect-home");
      if (!bannerMessage) return;
      if (connectHome) connectHome.hidden = app.readerLive();
      if (app.counterUnknownEpc) {
        if (registerUnknown) registerUnknown.hidden = false;
        bannerMessage.textContent = `Unregistered tag ${app.counterUnknownEpc}.`;
        return;
      }
      if (registerUnknown) registerUnknown.hidden = true;
      if (!app.readerLive()) {
        bannerMessage.textContent = "Plug the USB reader into this tablet, then tap Connect reader.";
        return;
      }
      if (app.usbPhase === "learning") {
        bannerMessage.textContent = "Reading the products in the box…";
        return;
      }
      bannerMessage.textContent = app.model.inBox.length
        ? `${app.model.inBox.length} in the box. Take one out to pay.`
        : "The box is empty.";
    },

    paintServerBanner(app, data) {
      const bannerMessage = SB.$("box-banner-message");
      const registerUnknown = SB.$("register-home-unknown");
      const reader = data.reader || {};
      app.counterUnknownEpc = data.unknownEpc || "";
      if (registerUnknown) registerUnknown.hidden = !app.counterUnknownEpc;
      if (!bannerMessage) return;
      if (app.counterUnknownEpc) bannerMessage.textContent = `Unregistered tag ${app.counterUnknownEpc}.`;
      else if (!reader.connected) bannerMessage.textContent = reader.error || "Plug in the USB reader.";
      else if (reader.phase === "learning") bannerMessage.textContent = "Reading the products in the box…";
      else if (reader.phase === "watching") {
        bannerMessage.textContent = reader.inBox
          ? `${reader.inBox} in the box. Take one out to pay.`
          : "The box is empty.";
      }
      else bannerMessage.textContent = "Take a product from the box. Its name, price, and payment QR appear here.";
    },
  };
})(window.SmartBox = window.SmartBox || {});

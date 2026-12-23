(function (SB) {
  SB.sale = {
    render(app, data) {
      const bannerMessage = SB.$("box-banner-message");
      app.lastPaymentEpc = data.product && data.product.epc ? data.product.epc : "";

      if (app.tabletMode) {
        app.counterUnknownEpc = data.unknownEpc || app.pendingUnknown || "";
        SB.kiosk.paintBanner(app);
      } else {
        SB.kiosk.paintServerBanner(app, data);
      }

      const next = data.screen || "home";
      const sale = SB.$("sale");
      if (next === "out-of-stock") {
        sale.hidden = true;
        if (bannerMessage) bannerMessage.textContent = data.message || "This product is out of stock.";
        app.counterScreen = "home";
        return;
      }
      if (next === "home") {
        sale.hidden = true;
        if (app.counterScreen === "thanks") app.showView("kiosk");
        app.counterScreen = "home";
        return;
      }
      if (next === "thanks" && app.counterScreen !== "thanks") {
        app.showView("kiosk");
        SB.api("/api/state")
          .then((updated) => {
            app.state = SB.asState(updated, app.state);
            SB.storage.schedule(app);
            if (app.view !== "kiosk") app.refresh();
          })
          .catch((err) => SB.toast(err.message));
      }

      app.counterScreen = next;
      sale.hidden = false;
      const paying = next === "pay";
      SB.$("sale-pay").hidden = !paying;
      SB.$("sale-thanks").hidden = paying;
      const product = data.product || {};

      if (!paying) {
        SB.$("thanks-detail").textContent = product.name
          ? `${product.name} · ${SB.money(product.amount)}`
          : "Payment received";
        return;
      }

      SB.$("sale-name").textContent = product.name || "Product";
      SB.$("sale-cat").textContent = product.category || "";
      SB.$("sale-epc").textContent = product.epc ? `EPC ${product.epc}` : "";
      SB.$("sale-amount").textContent = SB.money(product.amount);

      const photo = SB.$("sale-photo");
      const placeholder = SB.$("sale-photo-placeholder");
      if (product.photo) {
        photo.hidden = false;
        placeholder.hidden = true;
        photo.src = `/photos/${product.photo}`;
        photo.alt = product.name || "Product image";
      } else {
        photo.hidden = true;
        placeholder.hidden = false;
      }

      const qr = SB.$("sale-qr");
      if (product.image) {
        qr.hidden = false;
        qr.src = product.image;
      } else {
        qr.hidden = true;
      }

      const expiresAt = Date.parse(product.expiresAt || "");
      const remaining = expiresAt - Date.now();
      const timerText = Number.isFinite(expiresAt)
        ? remaining > 0
          ? `Payment timer ${String(Math.floor(remaining / 60000)).padStart(2, "0")}:${String(Math.floor((remaining % 60000) / 1000)).padStart(2, "0")}`
          : "Payment timer ended"
        : "";
      SB.$("sale-msg").textContent = [product.message, timerText].filter(Boolean).join(" · ");
      SB.$("sale-paid").hidden = !product.canConfirm;
    },

    updatePayTimer(app) {
      if (SB.$("pay").hidden || !app.lastPayment) return;
      const left = new Date(app.lastPayment.expiresAt).getTime() - Date.now();
      SB.$("pay-timer").textContent = left > 0
        ? `QR valid for ${Math.ceil(left / 60000)} min`
        : "QR expired";
    },
  };
})(window.SmartBox = window.SmartBox || {});

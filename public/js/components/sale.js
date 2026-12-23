(function (SB) {
  const THANKS_MS = 5500;
  const RETURN_MS = 1500;
  const QR_VALID_MS = 120000;

  function qrExpiry() {
    return new Date(Date.now() + QR_VALID_MS).toISOString();
  }

  function timerLabel(expiresAt) {
    const remaining = Date.parse(expiresAt || "") - Date.now();
    if (!Number.isFinite(remaining)) return "QR valid for 02:00";
    if (remaining <= 0) return "QR expired";
    const total = Math.ceil(remaining / 1000);
    const mm = String(Math.floor(total / 60)).padStart(2, "0");
    const ss = String(total % 60).padStart(2, "0");
    return `QR valid for ${mm}:${ss}`;
  }

  function snapshotFromProduct(app, product, extra) {
    return {
      screen: "pay",
      unknownEpc: "",
      message: "",
      reader: {},
      product: Object.assign({
        epc: product.epc,
        name: product.name,
        category: product.category || "",
        photo: product.photo || "",
        photoSrc: product.photoSrc || "",
        amount: app.priceOf(product),
        image: "",
        provider: "",
        linkId: "",
        expiresAt: qrExpiry(),
        poll: false,
        message: "Preparing the QR…",
        canConfirm: false,
      }, extra || {}),
    };
  }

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
        app.localSale = null;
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
      const photoSrc = product.photoSrc || (product.photo ? `/photos/${product.photo}` : "");
      if (photoSrc) {
        photo.hidden = false;
        placeholder.hidden = true;
        photo.src = photoSrc;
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
        qr.removeAttribute("src");
      }

      const timer = SB.$("sale-timer");
      const remaining = Date.parse(product.expiresAt || "") - Date.now();
      timer.hidden = false;
      timer.textContent = timerLabel(product.expiresAt);
      timer.classList.toggle("ended", Number.isFinite(remaining) && remaining <= 0);
      SB.$("sale-msg").textContent = product.message || "";
      SB.$("sale-paid").hidden = !product.canConfirm;
      if (app.tabletMode && Number.isFinite(remaining) && remaining <= 0) {
        SB.sale.expire(app);
      }
    },

    holdLocal(app, data) {
      if (!app.tabletMode) return data;
      if (!app.localSale) {
        if (app.settledSaleEpc && data && (data.screen === "pay" || data.screen === "thanks")
          && data.product && data.product.epc === app.settledSaleEpc) {
          return { screen: "home", unknownEpc: "", message: "", product: null };
        }
        return data;
      }
      if (app.localSale.screen === "thanks") return app.localSale;
      if (app.localSale.screen === "pay") {
        if (data && data.screen === "thanks" && data.product && data.product.epc === app.localSale.product.epc) {
          SB.sale.finishPaid(app);
          return app.localSale;
        }
        if (data && data.screen === "pay" && data.product && data.product.image && !app.localSale.product.image) {
          app.localSale = data;
        }
        return app.localSale;
      }
      return data;
    },

    async startCheckout(app, epc) {
      if (!app.tabletMode || !app.state) return;
      if (app.usbPhase === "learning") return;
      if (app.localSale && (app.localSale.screen === "pay" || app.localSale.screen === "thanks")) return;
      app.settledSaleEpc = "";
      const product = app.productOf(epc);
      if (!product) {
        app.pendingUnknown = epc;
        SB.kiosk.paintBanner(app);
        return;
      }
      if (Number(product.stock) <= 0) {
        const bannerMessage = SB.$("box-banner-message");
        if (bannerMessage) bannerMessage.textContent = `${product.name} is out of stock.`;
        return;
      }

      app.localSale = snapshotFromProduct(app, product);
      app.saleStartedAt = Date.now();
      app.saleReturnedAt = 0;
      SB.sale.render(app, app.localSale);
      app.syncReaderScan();
      const localPhoto = await SB.storage.photoFor(epc).catch(() => "");
      if (localPhoto) {
        product.photoSrc = localPhoto;
        if (app.localSale && app.localSale.product.epc === epc) app.localSale.product.photoSrc = localPhoto;
      }

      const takeOnce = () => SB.api("/api/counter/take", {
        method: "POST",
        body: JSON.stringify({ epc }),
      });
      try {
        await SB.storage.restorePayments(app);
        let taken = await takeOnce();
        if (!taken || taken.screen !== "pay" || !taken.product || !taken.product.image) {
          await SB.storage.restore(app, { photos: true });
          await SB.storage.restorePayments(app);
          taken = await takeOnce();
        }
        if (!app.localSale || app.localSale.product.epc !== epc) return;
        if (taken && taken.screen === "out-of-stock") {
          app.localSale = null;
          SB.sale.render(app, taken);
          return;
        }
        if (taken && taken.screen === "pay" && taken.product && taken.product.epc === epc) {
          if (localPhoto) taken.product.photoSrc = localPhoto;
          if (!taken.product.expiresAt) taken.product.expiresAt = app.localSale.product.expiresAt || qrExpiry();
          if (taken.product.linkId && taken.product.provider === "razorpay") taken.product.poll = true;
          app.localSale = taken;
        }
      } catch (err) {
        if (app.localSale && app.localSale.product) app.localSale.product.message = err.message;
      }

      if (app.localSale && app.localSale.screen === "pay" && !app.localSale.product.image) {
        try {
          const qr = await SB.api("/api/payments/qr", {
            method: "POST",
            body: JSON.stringify({ epc }),
          });
          if (app.localSale && app.localSale.product.epc === epc) {
            app.localSale.product.image = qr.image || "";
            app.localSale.product.provider = qr.provider || "";
            app.localSale.product.linkId = qr.link || qr.linkId || "";
            app.localSale.product.expiresAt = qr.expiresAt || app.localSale.product.expiresAt || qrExpiry();
            app.localSale.product.poll = qr.provider === "razorpay";
            app.localSale.product.canConfirm = qr.provider === "upi";
            app.localSale.product.message = qr.provider === "upi"
              ? `Pay ${qr.nameOnQr || "BeautyPOD"} with any UPI app, then tap Payment received.`
              : "Scan to pay. The screen continues when Razorpay confirms it.";
          }
        } catch (err) {
          if (app.localSale && app.localSale.product.epc === epc && !app.localSale.product.image) {
            app.localSale.product.message = err.message || "Add a UPI id or turn on Razorpay in Smart Hub settings.";
          }
        }
      }

      if (app.localSale) SB.sale.render(app, app.localSale);
      SB.sale.watchPayment(app);
    },

    watchPayment(app) {
      clearInterval(app.payWatchTimer);
      const sale = app.localSale;
      const canWatch = sale && sale.screen === "pay" && sale.product && sale.product.linkId
        && (sale.product.poll || sale.product.provider === "razorpay");
      if (!canWatch) return;
      const checkPaid = async () => {
        if (!app.localSale || app.localSale.screen !== "pay") {
          clearInterval(app.payWatchTimer);
          return;
        }
        const expiresAt = Date.parse(app.localSale.product.expiresAt || "");
        if (Number.isFinite(expiresAt) && expiresAt <= Date.now()) {
          SB.sale.expire(app);
          return;
        }
        try {
          const id = encodeURIComponent(app.localSale.product.linkId);
          const epc = encodeURIComponent(app.localSale.product.epc);
          const status = await SB.api(`/api/payments/status?id=${id}&epc=${epc}`);
          if (status.paid) SB.sale.finishPaid(app);
        } catch (err) {
          if (app.localSale && app.localSale.product && !app.localSale.product.image) {
            app.localSale.product.message = err.message;
            SB.sale.render(app, app.localSale);
          }
        }
      };
      checkPaid();
      app.payWatchTimer = setInterval(checkPaid, 1000);
    },

    finishPaid(app) {
      if (!app.localSale || app.localSale.screen !== "pay") return;
      clearInterval(app.payWatchTimer);
      const product = app.localSale.product || {};
      app.settledSaleEpc = product.epc || "";
      app.localSale = {
        screen: "thanks",
        unknownEpc: "",
        message: "",
        product,
      };
      SB.sale.render(app, app.localSale);
      SB.api("/api/counter/paid", {
        method: "POST",
        body: JSON.stringify({
          epc: product.epc,
          linkId: product.linkId,
          provider: product.provider,
        }),
      }).then(() => SB.api("/api/state")).then((updated) => {
        app.state = SB.asState(updated, app.state);
        SB.storage.schedule(app);
      }).catch(() => {});
      clearTimeout(app.thanksTimer);
      app.thanksTimer = setTimeout(() => {
        app.localSale = null;
        SB.sale.render(app, { screen: "home" });
        app.syncReaderScan();
        app.startNextRemoval();
      }, THANKS_MS);
    },

    async confirmPaid(app) {
      const product = app.localSale && app.localSale.product;
      try {
        await SB.api("/api/counter/paid", {
          method: "POST",
          body: JSON.stringify({
            epc: product && product.epc,
            linkId: product && product.linkId,
            provider: product && product.provider,
          }),
        });
      } catch (err) {
        SB.toast(err.message);
        return;
      }
      SB.sale.finishPaid(app);
    },

    async expire(app) {
      if (!app.localSale || app.localSale.screen !== "pay" || app.saleExpiring) return;
      app.saleExpiring = true;
      const linkId = app.localSale.product && app.localSale.product.linkId;
      clearInterval(app.payWatchTimer);
      const qr = SB.$("sale-qr");
      qr.hidden = true;
      qr.removeAttribute("src");
      const timer = SB.$("sale-timer");
      if (timer) {
        timer.hidden = false;
        timer.textContent = "QR expired";
        timer.classList.add("ended");
      }
      SB.$("sale-msg").textContent = "Payment timer ended. Take the product again to get a new QR.";
      try {
        if (linkId) {
          await SB.api("/api/payments/cancel", {
            method: "POST",
            body: JSON.stringify({ linkId }),
          });
        }
      } catch {
        /* The kiosk still closes the expired QR. */
      }
      await SB.sale.dismiss(app);
      app.saleExpiring = false;
    },

    async dismiss(app) {
      clearInterval(app.payWatchTimer);
      clearTimeout(app.thanksTimer);
      if (app.localSale && app.localSale.product && app.localSale.product.epc) {
        app.settledSaleEpc = app.localSale.product.epc;
      }
      app.localSale = null;
      app.saleReturnedAt = 0;
      SB.sale.render(app, { screen: "home" });
      app.syncReaderScan();
      app.startNextRemoval();
      try {
        await SB.api("/api/counter/dismiss", { method: "POST", body: "{}" });
      } catch (err) {
        SB.toast(err.message);
      }
    },

    restoreFalseRemoval(app, epc) {
      if (!app.model.inBox.includes(epc)) app.model.inBox.push(epc);
      app.model.lastSeen[epc] = Date.now();
      delete app.model.cooldown[epc];
      app.pendingRemovals = app.pendingRemovals.filter((id) => id !== epc);
      SB.sale.dismiss(app);
    },

    noteReturn(app, epc) {
      if (!app.tabletMode || !app.localSale || app.localSale.screen !== "pay") return false;
      if (!app.localSale.product || app.localSale.product.epc !== epc) return false;
      if (Date.now() - (app.saleStartedAt || 0) < 2500) {
        SB.sale.restoreFalseRemoval(app, epc);
        return true;
      }
      if (!app.saleReturnedAt) app.saleReturnedAt = Date.now();
      if (Date.now() - app.saleReturnedAt >= RETURN_MS) SB.sale.dismiss(app);
      return true;
    },

    updatePayTimer(app) {
      if (app.localSale && app.localSale.screen === "pay") {
        const remaining = Date.parse(app.localSale.product.expiresAt || "") - Date.now();
        if (Number.isFinite(remaining) && remaining <= 0) {
          SB.sale.expire(app);
          return;
        }
        SB.sale.render(app, app.localSale);
      }
      if (SB.$("pay").hidden || !app.lastPayment) return;
      const left = new Date(app.lastPayment.expiresAt).getTime() - Date.now();
      SB.$("pay-timer").textContent = left > 0
        ? `QR valid for ${Math.ceil(left / 60000)} min`
        : "QR expired";
    },
  };
})(window.SmartBox = window.SmartBox || {});

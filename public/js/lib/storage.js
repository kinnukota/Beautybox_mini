(function (SB) {
  function openLocalDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("beautypod-smartbox", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("kv");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function localGet(key) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readonly");
      const req = tx.objectStore("kv").get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function localSet(key, value) {
    const db = await openLocalDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function photoDataUrl(product) {
    if (!product || !product.photo) return "";
    try {
      const response = await fetch(`/photos/${product.photo}`);
      if (!response.ok) return "";
      const blob = await response.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(blob);
      });
    } catch {
      return "";
    }
  }

  SB.storage = {
    async photoFor(epc) {
      const local = await localGet("snapshot").catch(() => null);
      return (local && local.photos && local.photos[epc]) || "";
    },

    async savePayments(patch) {
      const payments = patch && patch.payments;
      if (!payments) return;
      const current = (await localGet("payments").catch(() => null)) || {};
      const next = Object.assign({}, current);
      if (typeof payments.razorpayEnabled === "boolean") next.razorpayEnabled = payments.razorpayEnabled;
      if (payments.keyId) next.keyId = payments.keyId;
      if (payments.keySecret) next.keySecret = payments.keySecret;
      if (payments.razorpayWebhookSecret) next.razorpayWebhookSecret = payments.razorpayWebhookSecret;
      if (payments.nameOnQr) next.nameOnQr = payments.nameOnQr;
      if (payments.qrValidMin) next.qrValidMin = payments.qrValidMin;
      if (payments.upiId != null) next.upiId = payments.upiId;
      if (payments.clearKeySecret) next.keySecret = "";
      await localSet("payments", next);
    },

    async restorePayments(app) {
      if (!app.tabletMode || !app.state) return;
      const vault = await localGet("payments").catch(() => null);
      const local = await localGet("snapshot").catch(() => null);
      const fromSnap = local && local.settings && local.settings.payments;
      const upiId = (vault && vault.upiId) || (fromSnap && fromSnap.upiId) || "";
      const keyId = (vault && vault.keyId) || "";
      const keySecret = (vault && vault.keySecret) || "";
      const razorpayEnabled = Boolean((vault && vault.razorpayEnabled) || (keyId && keySecret));
      const server = app.state.settings.payments;
      const needsRazorpay = razorpayEnabled && keyId && keySecret && (!server.keySecretSet || !server.razorpayEnabled);
      const needsUpi = Boolean(upiId) && server.upiId !== upiId;
      if (!needsRazorpay && !needsUpi) return;
      const payments = {};
      if (needsUpi) payments.upiId = upiId;
      if (needsRazorpay) {
        payments.razorpayEnabled = true;
        payments.keyId = keyId;
        payments.keySecret = keySecret;
        if (vault.nameOnQr) payments.nameOnQr = vault.nameOnQr;
        if (vault.qrValidMin) payments.qrValidMin = vault.qrValidMin;
        if (vault.razorpayWebhookSecret) payments.razorpayWebhookSecret = vault.razorpayWebhookSecret;
      }
      app.state = SB.asState(await SB.api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ payments }),
      }), app.state);
    },

    async persist(app) {
      if (!app.tabletMode || !app.state) return;
      const photos = {};
      for (const product of app.state.products) {
        const dataUrl = await photoDataUrl(product);
        if (dataUrl) photos[product.epc] = dataUrl;
      }
      await localSet("snapshot", {
        savedAt: Date.now(),
        settings: app.state.settings,
        products: app.state.products,
        photos,
      });
    },

    schedule(app) {
      if (!app.tabletMode) return;
      clearTimeout(app.persistTimer);
      app.persistTimer = setTimeout(() => {
        SB.storage.persist(app).catch(() => {});
      }, 400);
    },

    async restore(app, options) {
      if (!app.tabletMode) return;
      const force = Boolean(options && options.force);
      const withPhotos = !options || options.photos !== false;
      const local = await localGet("snapshot").catch(() => null);
      if (!local || !Array.isArray(local.products) || !local.products.length) return;
      const serverProducts = app.state.products || [];
      const serverByEpc = new Map(serverProducts.map((item) => [item.epc, item]));
      const merged = [];
      const seen = new Set();
      local.products.forEach((item) => {
        const current = serverByEpc.get(item.epc);
        if (!current) {
          merged.push(item);
          seen.add(item.epc);
          return;
        }
        const localAt = Date.parse(item.updatedAt || "") || 0;
        const serverAt = Date.parse(current.updatedAt || "") || 0;
        merged.push(serverAt > localAt ? current : item);
        seen.add(item.epc);
      });
      serverProducts.forEach((item) => {
        if (!seen.has(item.epc)) merged.push(item);
      });
      const localHasMore = merged.some((item) => !serverByEpc.has(item.epc))
        || merged.length !== serverProducts.length
        || merged.some((item) => {
          const current = serverByEpc.get(item.epc);
          return current && (Number(current.stock) !== Number(item.stock) || current.name !== item.name || Number(current.price) !== Number(item.price));
        });
      const localUpi = local.settings && local.settings.payments && local.settings.payments.upiId;
      if (!force && !localHasMore && app.state.settings.payments.upiId === localUpi) return;
      app.state = SB.asState(await SB.api("/api/restore", {
        method: "POST",
        body: JSON.stringify({ settings: local.settings, products: merged }),
      }), app.state);
      if (!withPhotos) return;
      for (const product of app.state.products) {
        const dataUrl = local.photos && local.photos[product.epc];
        if (!dataUrl) continue;
        try {
          app.state = SB.asState(await SB.api(`/api/products/${product.epc}/photo`, {
            method: "POST",
            body: JSON.stringify({ dataUrl }),
          }), app.state);
        } catch {
          /* Photo can be added again from Catalogue. */
        }
      }
    },
  };
})(window.SmartBox = window.SmartBox || {});

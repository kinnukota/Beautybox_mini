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

    async restore(app) {
      if (!app.tabletMode) return;
      const local = await localGet("snapshot").catch(() => null);
      if (!local || !Array.isArray(local.products) || !local.products.length) return;
      const serverEpcs = new Set((app.state.products || []).map((item) => item.epc));
      const localHasMore = local.products.some((item) => !serverEpcs.has(item.epc))
        || local.products.length > (app.state.products || []).length
        || local.products.some((item) => {
          const current = (app.state.products || []).find((row) => row.epc === item.epc);
          return current && Number(current.stock) !== Number(item.stock);
        });
      const localUpi = local.settings && local.settings.payments && local.settings.payments.upiId;
      if (!localHasMore && app.state.settings.payments.upiId === localUpi) return;
      app.state = SB.asState(await SB.api("/api/restore", {
        method: "POST",
        body: JSON.stringify({ settings: local.settings, products: local.products }),
      }), app.state);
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

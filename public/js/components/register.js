(function (SB) {
  const PHOTO_PLACEHOLDER = `<svg viewBox="0 0 64 64"><rect x="14" y="18" width="36" height="30" rx="4"/><path d="M22 18v-4h20v4"/></svg>`;

  SB.register = {
    open(app, epc) {
      app.backView = app.view === "register" ? app.backView : app.view === "kiosk" ? "dashboard" : app.view;
      app.editing = Boolean(epc && app.productOf(epc));
      app.pendingPhoto = null;
      app.stopCamera();
      const product = app.editing ? app.productOf(epc) : null;
      SB.$("register-title").textContent = app.editing ? "Edit product" : "Register product";
      SB.$("f-epc").value = product ? product.epc : epc || "";
      SB.$("f-epc").disabled = app.editing;
      SB.$("f-name").value = product ? product.name : "";
      SB.$("f-category").value = product ? product.category : "";
      SB.$("f-price").value = product ? product.price : "";
      SB.$("f-stock").value = product ? product.stock : 1;
      const locId = app.state.settings.location.locationId;
      const locPrice = product && product.locationPrices ? product.locationPrices[locId] : "";
      SB.$("f-loc-price").value = locPrice == null ? "" : locPrice;
      SB.$("loc-price-wrap").hidden = !app.state.settings.location.perLocationPrices;
      SB.$("epc-help").textContent = `Scan a tag on the reader. Expected length: ${app.state.settings.reader.epcLength} hex characters.`;
      SB.$("product-error").textContent = "";
      SB.$("delete-product").hidden = !app.editing;
      SB.markSeg(SB.$("category-chips"), "cat", product ? product.category : "");
      SB.$("photo-preview").innerHTML = product && product.photo
        ? `<img alt="" src="/photos/${SB.esc(product.photo)}">`
        : PHOTO_PLACEHOLDER;
      SB.$("take-photo").textContent = "Take photo";
      app.showView("register");
      if (!product) SB.$("f-epc").focus();
    },

    showPhoto(app, dataUrl) {
      app.pendingPhoto = dataUrl;
      SB.$("photo-preview").innerHTML = `<img alt="Product photo" src="${dataUrl}">`;
    },

    bind(app) {
      SB.$("product-form").onsubmit = async (event) => {
        event.preventDefault();
        SB.$("product-error").textContent = "";
        const locationPrices = {};
        if (app.state.settings.location.perLocationPrices && SB.$("f-loc-price").value !== "") {
          locationPrices[app.state.settings.location.locationId] = Number(SB.$("f-loc-price").value);
        }
        try {
          const saved = await SB.api("/api/products", {
            method: "POST",
            body: JSON.stringify({
              epc: SB.$("f-epc").value,
              name: SB.$("f-name").value,
              category: SB.$("f-category").value,
              price: Number(SB.$("f-price").value),
              stock: Number(SB.$("f-stock").value),
              locationPrices,
            }),
          });
          app.state = SB.asState(saved, app.state);
          const epc = saved.product.epc;
          if (app.pendingPhoto) {
            app.state = SB.asState(await SB.api(`/api/products/${epc}/photo`, {
              method: "POST",
              body: JSON.stringify({ dataUrl: app.pendingPhoto }),
            }), app.state);
          }
          if (app.pendingUnknown === epc) app.pendingUnknown = "";
          SB.$("kiosk-note").hidden = true;
          await SB.storage.persist(app);
          SB.toast("Product saved");
          app.showView("catalogue");
        } catch (err) {
          SB.$("product-error").textContent = err.message;
        }
      };

      SB.$("delete-product").onclick = async () => {
        const epc = SB.$("f-epc").value.trim().toUpperCase();
        app.state = SB.asState(await SB.api(`/api/products/${epc}`, { method: "DELETE" }), app.state);
        app.model.inBox = app.model.inBox.filter((id) => id !== epc);
        delete app.model.lastSeen[epc];
        await SB.storage.persist(app);
        SB.toast("Product deleted");
        app.showView("catalogue");
      };

      SB.$("register-unknown").onclick = () => SB.register.open(app, app.pendingUnknown);
      SB.$("dismiss-unknown").onclick = () => {
        app.pendingUnknown = "";
        SB.$("kiosk-note").hidden = true;
        SB.dashboard.paint(app);
      };

      SB.$("take-photo").onclick = async () => {
        try {
          if (app.cameraStream) {
            const video = SB.$("photo-preview").querySelector("video");
            const canvas = document.createElement("canvas");
            canvas.width = video.videoWidth || 640;
            canvas.height = video.videoHeight || 480;
            canvas.getContext("2d").drawImage(video, 0, 0);
            app.stopCamera();
            SB.register.showPhoto(app, canvas.toDataURL("image/jpeg", 0.86));
            SB.$("take-photo").textContent = "Take photo";
            return;
          }
          app.cameraStream = await navigator.mediaDevices.getUserMedia({ video: true });
          SB.$("photo-preview").innerHTML = `<video autoplay playsinline></video>`;
          SB.$("photo-preview").querySelector("video").srcObject = app.cameraStream;
          SB.$("take-photo").textContent = "Capture";
        } catch (err) {
          SB.toast(err.message);
        }
      };

      SB.$("choose-photo").onclick = () => SB.$("photo-file").click();
      SB.$("photo-file").onchange = () => {
        const file = SB.$("photo-file").files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => SB.register.showPhoto(app, reader.result);
        reader.readAsDataURL(file);
      };
    },
  };
})(window.SmartBox = window.SmartBox || {});

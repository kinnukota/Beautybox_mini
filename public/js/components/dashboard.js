(function (SB) {
  SB.dashboard = {
    paint(app) {
      const box = app.model.inBox.map(app.productOf).filter(Boolean);
      const value = box.reduce((sum, product) => sum + app.priceOf(product), 0);
      SB.$("stat-count").textContent = String(box.length);
      SB.$("stat-value").textContent = SB.money(value);
      SB.$("box-count").textContent = String(box.length);
      SB.$("loc-label").textContent = app.state.settings.location.locationName;
      SB.$("box-label").textContent = `Box ${app.state.settings.location.boxId}`;

      const added = app.latest("added");
      const removed = app.latest("removed");
      SB.$("stat-added").textContent = added ? added.productName || added.epc : "Nothing yet";
      SB.$("stat-added-meta").textContent = added ? `${added.epc || ""} · ${SB.stamp(added.at)}` : "";
      SB.$("stat-removed").textContent = removed ? removed.productName || removed.epc : "Nothing yet";
      SB.$("stat-removed-meta").textContent = removed ? `${removed.epc || ""} · ${SB.stamp(removed.at)}` : "";

      SB.$("box-list").innerHTML = box.length
        ? `<div class="row-list">${box.map((product) => `
            <article>
              <div><strong>${SB.esc(product.name)}</strong><p>${SB.esc(product.category)} · ${SB.esc(product.epc)}</p></div>
              <div>${SB.esc(SB.money(app.priceOf(product)))}</div>
            </article>`).join("")}</div>`
        : `<div class="quiet"><h4>The box is empty</h4><p>Put a registered product on the reader. New tags show a banner so you can register them.</p></div>`;

      SB.$("last-removal").innerHTML = removed
        ? `<div class="row-list"><article><div><strong>${SB.esc(removed.productName || "Untagged")}</strong><p>${SB.esc(removed.epc || "")} · ${SB.esc(SB.stamp(removed.at))} · ${SB.esc(SB.money(removed.price))}</p></div></article></div>
           ${app.lastPayment && app.lastPayment.epc === removed.epc && app.lastPayment.image ? `<img class="mini-qr" alt="Payment QR" src="${SB.esc(app.lastPayment.image)}">` : ""}
           <pre class="payload">${SB.esc(JSON.stringify(removed.payload, null, 2))}</pre>`
        : `<div class="quiet"><h4>No removals yet</h4><p>When a product is taken out, its QR code and the exact JSON sent appear here.</p></div>`;

      const recent = app.state.events.slice(0, 8);
      SB.$("activity").innerHTML = recent.length
        ? `<div class="row-list">${recent.map((event) => `
            <article>
              <div><strong>${SB.esc(event.productName || event.epc || event.type)}</strong><p>${SB.esc(event.type)} · ${SB.esc(SB.stamp(event.at))}</p></div>
              <span class="status ${SB.esc(event.status)}">${SB.esc(SB.statusLabel(event.status))}</span>
            </article>`).join("")}</div>`
        : `<div class="quiet"><h4>No activity yet</h4><p>Inserts, removals, unknown tags and sync results appear here.</p></div>`;

      const banner = SB.$("unknown-banner");
      if (app.pendingUnknown) {
        banner.hidden = false;
        SB.$("unknown-epc").textContent = app.pendingUnknown;
      } else {
        banner.hidden = true;
      }
      app.setReaderPill();
      app.setWebhookPill();
    },
  };
})(window.SmartBox = window.SmartBox || {});

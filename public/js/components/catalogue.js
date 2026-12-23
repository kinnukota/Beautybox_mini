(function (SB) {
  SB.catalogue = {
    paint(app) {
      const query = SB.$("search").value.trim().toLowerCase();
      const items = app.state.products.filter((product) => {
        const blob = `${product.name} ${product.category} ${product.epc}`.toLowerCase();
        return !query || blob.includes(query);
      });
      SB.$("catalogue-list").innerHTML = items.length
        ? `<div class="product-grid">${items.map((product) => `
            <button type="button" class="product-card" data-action="edit-product" data-epc="${SB.esc(product.epc)}">
              ${product.photo ? `<img src="/photos/${SB.esc(product.photo)}" alt="">` : `<span class="ph">Box</span>`}
              <span>
                <h3>${SB.esc(product.name)}</h3>
                <p>${SB.esc(product.category)} · ${SB.esc(SB.money(app.priceOf(product)))}</p>
                <p>${SB.esc(product.epc)}</p>
                <p>Stock: ${SB.esc(product.stock)}</p>
                ${app.model.inBox.includes(product.epc) ? `<span class="badge">In box</span>` : ""}
              </span>
            </button>`).join("")}</div>`
        : `<div class="quiet"><h4>${app.state.products.length ? "No matches" : "No products yet"}</h4><p>${app.state.products.length ? "Try another name, category, or EPC." : "Put a tagged product on the reader and tap Register on the dashboard banner, or use Add product."}</p></div>`;
    },
  };
})(window.SmartBox = window.SmartBox || {});

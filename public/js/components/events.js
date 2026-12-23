(function (SB) {
  SB.events = {
    paint(app) {
      const type = document.querySelector("#type-filters .active")?.dataset.type || "all";
      const status = document.querySelector("#status-filters .active")?.dataset.status || "any";
      const rows = app.state.events.filter((event) => (
        (type === "all" || event.type === type) && (status === "any" || event.status === status)
      ));
      SB.$("event-list").innerHTML = rows.length
        ? rows.map((event) => `
            <article class="event-row">
              <div>
                <strong>${SB.esc(event.productName || event.epc || "Test")}</strong>
                <p>${SB.esc(event.type)} · ${SB.esc(event.epc)} · ${SB.esc(SB.stamp(event.at))}${event.error ? ` · ${SB.esc(event.error)}` : ""}</p>
              </div>
              <span class="status ${SB.esc(event.status)}">${SB.esc(SB.statusLabel(event.status))}</span>
            </article>`).join("")
        : `<div class="quiet"><h4>No events</h4><p>Events appear here as products go in and out of the box.</p></div>`;
    },
  };
})(window.SmartBox = window.SmartBox || {});

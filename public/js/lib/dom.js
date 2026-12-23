(function (SB) {
  SB.$ = (id) => document.getElementById(id);

  SB.esc = (value) => String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));

  SB.toast = (message) => {
    const el = SB.$("toast");
    el.textContent = message;
    el.hidden = false;
    clearTimeout(SB.toast.timer);
    SB.toast.timer = setTimeout(() => {
      el.hidden = true;
    }, 3200);
  };

  SB.markSeg = (container, attr, value) => {
    if (!container) return;
    container.querySelectorAll("button").forEach((button) => {
      button.classList.toggle("active", button.dataset[attr] === String(value));
    });
  };
})(window.SmartBox = window.SmartBox || {});

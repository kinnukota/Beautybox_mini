(function (SB) {
  SB.api = async (url, options) => {
    const response = await fetch(url, Object.assign({
      headers: { "Content-Type": "application/json" },
    }, options || {}));
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text };
    }
    if (!response.ok) throw new Error(data.error || "Request failed");
    return data;
  };

  SB.asState = (data, fallback) => {
    if (data && data.settings && data.products) return data;
    if (data && data.state) return data.state;
    return fallback;
  };

  SB.download = async (url, filename) => {
    const response = await fetch(url);
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Download failed");
    }
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  };
})(window.SmartBox = window.SmartBox || {});

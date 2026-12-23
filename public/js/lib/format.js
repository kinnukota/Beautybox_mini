(function (SB) {
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  SB.money = (value) => new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
  }).format(Number(value) || 0);

  SB.clockText = () => {
    const date = new Date();
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${DAYS[date.getDay()]} ${String(date.getDate()).padStart(2, "0")} ${MONTHS[date.getMonth()]} ${hh}:${mm}`;
  };

  SB.stamp = (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return `${String(date.getDate()).padStart(2, "0")} ${MONTHS[date.getMonth()]} ${hh}:${mm}`;
  };

  SB.statusLabel = (status) => {
    if (status === "sent") return "Sent";
    if (status === "failed") return "Failed";
    if (status === "pending") return "Pending";
    return "No webhook";
  };

  SB.hexId = (value) => {
    if (value == null || value === "") return "n/a";
    return `0x${Number(value).toString(16).padStart(4, "0")}`;
  };

  SB.beep = (freq, dur) => {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = SB.beep.ctx || (SB.beep.ctx = new Ctx());
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = freq;
    gain.gain.value = 0.05;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  };
})(window.SmartBox = window.SmartBox || {});

(function (SB) {
  SB.settings = {
    sync(app) {
      const s = app.state.settings;
      SB.markSeg(SB.$("image-seg"), "image", s.webhook.imageMode || "none");
      SB.markSeg(SB.$("set-mode-seg"), "mode", s.reader.mode);
      SB.markSeg(SB.$("mode-seg"), "mode", s.reader.mode);
      SB.markSeg(SB.$("baud-seg"), "baud", s.reader.baud);
      SB.markSeg(SB.$("mute-seg"), "mute", s.reader.buzzerMuted ? "true" : "false");
      SB.$("rzp-enabled").checked = Boolean(s.payments.razorpayEnabled);
      SB.$("gps-enabled").checked = Boolean(s.location.includeGps);
      SB.$("per-loc").checked = Boolean(s.location.perLocationPrices);
      SB.$("keep-awake").checked = Boolean(s.display.keepScreenOn);
      SB.$("rf-label").textContent = String(s.reader.rfPowerDbm);
      SB.$("timeout-label").textContent = Number(s.presence.absentTimeoutSec).toFixed(1).replace(".0", "");
      SB.$("cool-label").textContent = Number(s.presence.cooldownSec).toFixed(1);
      if (s.payments.keySecretSet) SB.$("rzp-secret").placeholder = "Saved on this PC";
      SB.$("rzp-webhook-secret").value = "";
      SB.$("rzp-webhook-secret").placeholder = s.payments.razorpayWebhookSecretSet
        ? "Saved on this PC"
        : "Razorpay webhook signing secret";
      if (s.webhook.secretSet) SB.$("wh-secret").placeholder = "Saved on this PC";
      SB.$("upi-name-label").textContent = s.payments.nameOnQr || "BeautyPOD";
    },

    paint(app) {
      const s = app.state.settings;
      SB.$("upi-id").value = s.payments.upiId || "";
      SB.$("rzp-enabled").checked = Boolean(s.payments.razorpayEnabled);
      SB.$("rzp-key").value = s.payments.keyId || "";
      SB.$("rzp-secret").value = "";
      SB.$("rzp-secret").placeholder = s.payments.keySecretSet ? "Saved on this PC" : "Key secret";
      SB.$("rzp-webhook-secret").value = "";
      SB.$("rzp-webhook-secret").placeholder = s.payments.razorpayWebhookSecretSet
        ? "Saved on this PC"
        : "Razorpay webhook signing secret";
      SB.$("rzp-name").value = s.payments.nameOnQr || "BeautyPOD";
      SB.$("rzp-mins").value = s.payments.qrValidMin || 5;
      SB.$("upi-name-label").textContent = s.payments.nameOnQr || "BeautyPOD";
      SB.$("wh-url").value = s.webhook.url || "";
      SB.$("wh-secret").value = "";
      SB.$("wh-secret").placeholder = s.webhook.secretSet ? "Saved on this PC" : "Webhook secret";
      SB.$("loc-id").value = s.location.locationId;
      SB.$("loc-name").value = s.location.locationName;
      SB.$("box-id").value = s.location.boxId;
      SB.$("device-id").value = s.location.deviceId;
      SB.$("gps-enabled").checked = Boolean(s.location.includeGps);
      SB.$("per-loc").checked = Boolean(s.location.perLocationPrices);
      SB.$("staff-user").value = s.staff.username;
      SB.$("staff-pass").value = "";
      SB.$("epc-len").value = s.reader.epcLength;
      SB.$("rf-power").value = s.reader.rfPowerDbm;
      SB.$("rf-label").textContent = String(s.reader.rfPowerDbm);
      SB.$("absent-timeout").value = s.presence.absentTimeoutSec;
      SB.$("timeout-label").textContent = Number(s.presence.absentTimeoutSec).toFixed(1).replace(".0", "");
      SB.$("cooldown").value = s.presence.cooldownSec;
      SB.$("cool-label").textContent = Number(s.presence.cooldownSec).toFixed(1);
      SB.$("keep-awake").checked = Boolean(s.display.keepScreenOn);
      SB.$("epc-note").textContent = `${s.reader.epcLength} for a 96-bit EPC when the length is 24. Reads of any other length are dropped as noise.`;
      SB.settings.sync(app);
      app.settingsPainted = true;
    },

    collect(kind) {
      if (kind === "upi") return { payments: { upiId: SB.$("upi-id").value } };
      if (kind === "razorpay") {
        return {
          payments: {
            razorpayEnabled: SB.$("rzp-enabled").checked,
            keyId: SB.$("rzp-key").value,
            keySecret: SB.$("rzp-secret").value,
            razorpayWebhookSecret: SB.$("rzp-webhook-secret").value,
            nameOnQr: SB.$("rzp-name").value,
            qrValidMin: Number(SB.$("rzp-mins").value),
          },
        };
      }
      if (kind === "webhook") {
        return {
          webhook: {
            url: SB.$("wh-url").value,
            secret: SB.$("wh-secret").value,
            imageMode: document.querySelector("#image-seg .active")?.dataset.image || "none",
          },
        };
      }
      if (kind === "location") {
        return {
          location: {
            locationId: SB.$("loc-id").value,
            locationName: SB.$("loc-name").value,
            boxId: SB.$("box-id").value,
            deviceId: SB.$("device-id").value,
          },
        };
      }
      if (kind === "staff") {
        return { staff: { username: SB.$("staff-user").value, password: SB.$("staff-pass").value } };
      }
      return {};
    },

    async save(app, patch, message) {
      try {
        app.state = SB.asState(await SB.api("/api/settings", {
          method: "PUT",
          body: JSON.stringify(patch),
        }), app.state);
        if (app.tabletMode) await SB.storage.savePayments(patch);
        SB.settings.sync(app);
        app.applySideEffects();
        SB.storage.schedule(app);
        if (message) SB.toast(message);
      } catch (err) {
        SB.toast(err.message);
      }
    },
  };
})(window.SmartBox = window.SmartBox || {});

(function (SB) {
  SB.login = {
    open() {
      SB.$("login").hidden = false;
      SB.$("login-error").textContent = "";
      SB.$("login-user").focus();
    },

    bind(app) {
      SB.$("open-login").onclick = () => SB.login.open();
      SB.$("register-home-unknown").onclick = () => {
        app.pendingUnknown = app.counterUnknownEpc;
        SB.login.open();
      };
      SB.$("login-cancel").onclick = () => {
        SB.$("login").hidden = true;
      };
      SB.$("toggle-pass").onclick = () => {
        const input = SB.$("login-pass");
        input.type = input.type === "password" ? "text" : "password";
      };
      SB.$("login-form").onsubmit = async (event) => {
        event.preventDefault();
        try {
          await SB.api("/api/login", {
            method: "POST",
            body: JSON.stringify({
              username: SB.$("login-user").value,
              password: SB.$("login-pass").value,
            }),
          });
          sessionStorage.setItem("smartbox-staff", "1");
          SB.$("login-pass").value = "";
          app.showView("dashboard");
        } catch (err) {
          SB.$("login-error").textContent = err.message;
        }
      };
    },
  };
})(window.SmartBox = window.SmartBox || {});

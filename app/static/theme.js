"use strict";

(() => {
  const system = window.matchMedia("(prefers-color-scheme: dark)");
  // Pinokio can choose a new port at launch. A host cookie follows that change.
  const cookieName = "ben3_theme";
  let preference;
  try {
    preference = document.cookie.split("; ").find((item) => item.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  } catch {
    // An embedded browser may disable cookie access.
  }

  function applyTheme() {
    const theme = preference === "light" || preference === "dark"
      ? preference
      : system.matches ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    for (const button of document.querySelectorAll("[data-theme-choice]")) {
      button.setAttribute("aria-pressed", String(button.dataset.themeChoice === theme));
    }
  }

  applyTheme();
  system.addEventListener("change", applyTheme);
  document.addEventListener("DOMContentLoaded", () => {
    applyTheme();
    for (const button of document.querySelectorAll("[data-theme-choice]")) {
      button.addEventListener("click", () => {
        preference = button.dataset.themeChoice;
        applyTheme();
        try {
          document.cookie = cookieName + "=" + preference + "; Path=/; Max-Age=31536000; SameSite=Lax";
        } catch {
          // The selection still applies for this page when storage is unavailable.
        }
      });
    }
  });
})();

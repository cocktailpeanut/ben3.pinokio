const metadata = require("./pinokio.json")

module.exports = {
  version: "7.0",
  ...metadata,
  menu: async (kernel, info) => {
    for (const [file, text] of [["update.js", "Updating"], ["reset.js", "Resetting"], ["install.js", "Installing"]]) {
      if (info.running(file)) return [{ default: true, icon: "fa-solid fa-terminal", text, href: file }]
    }
    if (info.running("start.js")) {
      const url = info.local("start.js")?.url
      const terminal = { icon: "fa-solid fa-terminal", text: "Terminal", href: "start.js" }
      return url ? [{ default: true, icon: "fa-solid fa-rocket", text: "Open Web UI", href: url }, terminal] : [{ ...terminal, default: true }]
    }
    const install = { icon: "fa-solid fa-plug", text: "Install", href: "install.js" }
    if (!info.exists("app/env/.ben3-ready") || !info.exists("app/models/default/ben3.pth")) {
      return [{ ...install, default: true }]
    }
    return [
      { default: true, icon: "fa-solid fa-power-off", text: "Start", href: "start.js" },
      { icon: "fa-solid fa-arrows-rotate", text: "Update", href: "update.js" },
      install,
      { icon: "fa-solid fa-rotate-left", text: "Reset", href: "reset.js", confirm: "Remove the installed environment, default model and temporary jobs?" }
    ]
  }
}

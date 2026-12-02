module.exports = {
  run: [{
    method: "shell.run",
    params: {
      shell: "bash",
      message: "if git rev-parse --verify '@{upstream}' >/dev/null 2>&1; then git pull --ff-only; else echo 'Local checkout. Refreshing installed dependencies.'; fi"
    }
  }, {
    method: "script.start",
    params: { uri: "install.js" }
  }]
}

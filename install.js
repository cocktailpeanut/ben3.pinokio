module.exports = {
  requires: { bundle: "ai" },
  run: [{
    method: "shell.run",
    params: {
      path: "app",
      venv: "env",
      message: "uv pip install -r requirements.txt {{platform === 'darwin' ? '' : '--torch-backend auto'}}"
    }
  }, {
    method: "hf.download",
    params: {
      path: "app",
      _: ["PramaLLC/BEN3", "ben3.pth"],
      revision: "7b3e49e2b12e5ea3fc18ca52a410dc9fe3e9f538",
      "local-dir": "models/default"
    }
  }, {
    method: "shell.run",
    params: {
      path: "app",
      venv: "env",
      message: "python -c \"import ben3, flask; from pathlib import Path; assert Path('models/default/ben3.pth').is_file(); Path('env/.ben3-ready').touch()\""
    }
  }]
}

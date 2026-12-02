module.exports = {
  run: ["app/env", "app/models/default", "app/work"].map(path => ({
    when: "{{exists('" + path + "')}}",
    method: "fs.rm",
    params: { path }
  }))
}

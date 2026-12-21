import { View, div } from "gpui-kit";
import { checking, closeOverlay, exec, focused, notify, props, settings, spaces, window } from "herdr";

export default class Finder extends View {
  init(_, cx) {
    if (checking()) return;
    const focus = focused();
    const overlay = props().overlay;
    const space = spaces().find(s => s.id === focus?.space);
    cx.spawn(async () => {
      try {
        const platform = window()?.platform;
        const native = platform === "windows" && !settings().wsl;
        const cwd = focus?.cwd;
        const absolute = native ? /^[a-z]:[\\/]/i : /^\/(?!\/)/;
        if (!focus?.terminal || space?.machine !== null || typeof cwd !== "string" || /[\0\r\n]/.test(cwd) || !absolute.test(cwd)) {
          notify({title: "当前分屏没有可打开的本机目录", level: "warning"});
          return;
        }
        // Pass the directory as cwd, never as Explorer flags or shell input.
        const result = platform === "windows"
          ? await exec("powershell.exe", ["-NoProfile","-NonInteractive","-Command","Invoke-Item -LiteralPath . -ErrorAction Stop"], {cwd,timeout:5000})
          : platform === "macos" ? await exec("/usr/bin/open", ["-a","Finder","."], {cwd,timeout:5000})
          : await exec("xdg-open", ["."], {cwd,timeout:5000});
        if (result.code !== 0)
          notify({title: "文件管理器无法打开当前目录", level: "error"});
      } catch (error) {
        notify({title: "打开目录失败", body: String(error), level: "error"});
      } finally {
        closeOverlay(overlay);
      }
    });
  }

  render() { return div().child("正在打开目录…"); }
}

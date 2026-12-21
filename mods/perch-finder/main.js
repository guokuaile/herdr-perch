import { View, div } from "gpui-kit";
import { checking, closeOverlay, exec, focused, notify, props, spaces } from "herdr";

export default class Finder extends View {
  init(_, cx) {
    if (checking()) return;
    const focus = focused();
    const overlay = props().overlay;
    const space = spaces().find(s => s.id === focus?.space);
    cx.spawn(async () => {
      try {
        if (!focus?.terminal || space?.machine !== null || !focus.cwd?.startsWith("/")) {
          notify({title: "当前分屏没有可打开的本机目录", level: "warning"});
          return;
        }
        const result = await exec("/usr/bin/open", ["-a", "Finder", focus.cwd], {timeout: 5000});
        if (result.code !== 0) notify({title: "Finder 无法打开当前目录", level: "error"});
      } catch (error) {
        notify({title: "打开 Finder 失败", body: String(error), level: "error"});
      } finally {
        closeOverlay(overlay);
      }
    });
  }

  render() { return div().child("正在打开 Finder…"); }
}

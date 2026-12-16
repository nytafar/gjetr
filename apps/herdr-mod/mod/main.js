// Gjetr Live panel for herdr: call the Chief of Staff, call the focused terminal's session, hang up.
// A remote control for local mode on this machine (gjetr-live local); it carries no audio itself.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, focused, props, theme } from "herdr";
import { lineForTerminal, perform, status, summary } from "./actions.js";

export default class GjetrLive extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.terminal = focused()?.terminal ?? null;
    this.state = null;
    this.message = "";
    this.busy = false;
    if (checking()) return;
    cx.spawn(async (cx) => this.refresh(cx));
  }

  async refresh(cx) {
    this.state = await status(exec);
    cx.notify();
  }

  act(cx, action) {
    if (this.busy) return;
    this.busy = true;
    this.message = action.kind === "dial" ? `Calling ${action.line}…` : "Hanging up…";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await perform(exec, action, (ms) => cx.sleep(ms));
      this.message = r.text;
      this.busy = false;
      await this.refresh(cx);
      if (r.ok) closeOverlay(props()?.overlay);
    });
  }

  render(cx) {
    const t = theme();
    const line = lineForTerminal(this.terminal);
    const inCall = !!this.state?.local?.call;
    const button = (id, key, label, onClick, enabled = true) =>
      h_flex().id(id).h(34).px(12).gap(10).items_center().rounded(8).bg(enabled ? t.raised : t.popover)
        .text_color(enabled ? t.foreground : t.dim).cursor_pointer().hover((s) => s.opacity(0.88))
        .on_click(() => enabled && onClick())
        .child(div().w(18).text_color(t.dim).child(key)).child(div().flex_1().child(label));
    return v_flex()
      .id("gjetr-live")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "c") this.act(cx, { kind: "dial", line: "cos" });
        else if (e.key === "t" && line) this.act(cx, { kind: "dial", line });
        else if (e.key === "h") this.act(cx, { kind: "hangup" });
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().p(14).gap(8).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Gjetr Live"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.muted).child(this.state ? summary(this.state) : "Checking…"))
      .child(button("cos", "c", "Call the Chief of Staff", () => this.act(cx, { kind: "dial", line: "cos" })))
      .child(button("term", "t", line ? `Call this terminal (${this.terminal})` : "Call this terminal (none focused)", () => line && this.act(cx, { kind: "dial", line }), !!line))
      .child(button("hang", "h", "Hang up", () => this.act(cx, { kind: "hangup" }), inCall))
      .child(div().text_size(12).text_color(t.dim).child(this.message));
  }
}

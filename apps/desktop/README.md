# Linux probe: GTK 4, WebKitGTK and a native terminal

One native Wayland window with Gjetr's pages (WebKitGTK) and a terminal that is not a web page: libghostty-vt
drawn by GTK, through [gtkghostty](https://github.com/mfat/gtkghostty). It answers one question: is this good
enough beside Ghostty to build the Linux client on? It is not the client. The pages show their gallery data,
nothing talks to the host, and nothing here is decided.

    sudo pacman -S --needed libghostty-vt webkitgtk-6.0 meson gobject-introspection
    npm run build -w @gjetr/ui        # from the repo root: the pages
    ./setup.sh                        # gtkghostty at a pinned commit, into ~/scratch/linux-client
    ./run.sh                          # your shell; ./run.sh -- claude for a program

| Keys | |
| --- | --- |
| Ctrl+Shift+J | the middle: terminal or session page |
| Ctrl+Shift+K | a see-through page floating over the terminal |
| Ctrl+Shift+H / L | focus the agents panel / the middle |

`--font "JetBrainsMono Nerd Font 9"`, `--size 1400x900`, `--no-pages`, `--float` and `--still` (the pages'
endless animations off) change the window. The colours are Omarchy's current theme.

## Measuring

- `./run.sh --bench idle|flood|paced|ink|dense|light|echo|correct [--secs 5] [--grid 120x40] [--shot x.png]` prints
  one JSON line. The workloads are those of `findings/terminal-bench-oma.md` in the project's docs.
- `./on-screen.sh <seconds> <command>` runs it as a floating window on workspace `$WS` without taking the focus
  (Hyprland 0.57). The screen has to be on, and the workspace showing, or the window gets no frames.
- `./versus.sh ink|dense|light` plays the same output in Ghostty and here, and measures both from outside.
  `TRACE=1` counts the frames each hands to the compositor.
- `./matrix.sh` runs everything twice.

Check the screen first: with many blurred windows on a workspace, Hyprland draws it at 30 frames on oma's Intel
GPU, for every program.

## Try by hand

1. Type fast in the terminal, in a shell and in Claude Code. Does it feel like Ghostty?
2. Norwegian keys and dead keys: `@ $ { [ ] } \ | ~ ´e ¨o ^a æøå`, in the terminal and in the session page's box.
3. Move the focus with the keys above and with clicks. Does any key land in the wrong place?
4. Resize the window with the floating page showing. Look for flicker, or a page that trails behind.
5. Scroll with the wheel and the touchpad in Claude Code and in a long shell history.
6. Select with the mouse, copy, paste.

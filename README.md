# Desktop Items Widget

A GNOME Shell extension that shows your Desktop folder as a scrollable grid. Supports GNOME 50 and 51.

## Install

```sh
git clone https://github.com/kevin-coder25/desktopicons-widget.git
./desktopicons-widget/install.sh
```

Then log out and back in. Run the same script again to update after `git pull`, or remove the widget
with `./desktopicons-widget/install.sh --uninstall`.

The script installs for your user only and refuses to run as root.

## Security

- The widget does not use the network and does not run shell commands.
- `.desktop` launchers run only after you choose "Allow Launching".
- File operations go through GNOME Files, so they can be undone there.

## Licence

[MIT](LICENSE)

// The right-click menu for items and for the empty part of the card.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import * as Dialog from 'resource:///org/gnome/shell/ui/dialog.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import * as Actions from './fileActions.js';
import {FLOAT, Spatial, addLift} from './spatial.js';

/** Asks for a name that is free in `dir`, then passes it to `onAccept`. `look` is the card's theme classes. */
function askName({look, title, label, name, selection, dir, onAccept}) {
    const dialog = new ModalDialog.ModalDialog({styleClass: ['dw-dialog', ...look].join(' ')});
    const content = new Dialog.MessageDialogContent({title});
    const entry = new St.Entry({text: name, can_focus: true, x_expand: true});
    const problem = new St.Label({text: ' ', style_class: 'dw-dialog-problem'});
    content.add_child(entry);
    content.add_child(problem);
    dialog.contentLayout.add_child(content);

    let done = false;
    const check = () => {
        const text = entry.text.trim();
        let error = '';
        if (text.includes('/'))
            error = 'Names cannot contain “/”.';
        else if (text === '.' || text === '..')
            error = 'That name is reserved.';
        else if (text && text !== name && dir.get_child(text).query_exists(null))
            error = 'Something with that name already exists.';
        problem.text = error || ' ';
        return text && !error ? text : null;
    };
    const accept = () => {
        const text = check();
        if (done || !text)
            return;
        done = true;
        dialog.close();
        if (text !== name)
            onAccept(text);
    };
    dialog.setButtons([
        {label: 'Cancel', action: () => dialog.close(), key: Clutter.KEY_Escape},
        {label, action: accept, default: true},
    ]);
    entry.clutter_text.connect('text-changed', check);
    entry.clutter_text.connect('activate', accept);
    // Tilted less than the card, because there is text to read and type here.
    new Spatial(dialog.dialogLayout._dialog, {
        radius: 30, tilt: 1.2,
        layers: () => [[[dialog.buttonLayout], FLOAT], [[dialog.contentLayout], 10]],
    }).setTheme(look);
    dialog.buttonLayout.get_children().forEach(button => addLift(button, button, 1));
    dialog.setInitialKeyFocus(entry.clutter_text);
    if (dialog.open())
        entry.clutter_text.set_selection(0, selection);
    else
        dialog.destroy();
}

export class ItemMenu {
    /**
     * @param {St.Widget} owner the card
     * @param {{open: Function, reload: Function, selectAll: Function}} handlers
     */
    constructor(owner, handlers) {
        this._handlers = handlers;
        this._look = [];
        this._menu = new PopupMenu.PopupMenu(Main.layoutManager.dummyCursor, 0, St.Side.TOP);
        this._menu.actor.add_style_class_name('background-menu dw-menu');
        Main.layoutManager.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();
        const {box} = this._menu;
        this._spatial = new Spatial(box, {
            radius: 20, tilt: 1.4,
            // Everything but the sheen, which comes first.
            layers: () => [[box.get_children().slice(1), 12]],
        });
        this._manager = new PopupMenu.PopupMenuManager(owner);
        this._manager.addMenu(this._menu);
    }

    /** @param {string[]} look the card's theme classes */
    setTheme(look) {
        this._look = look;
        this._spatial.setTheme(look);
        const {actor} = this._menu;
        for (const name of ['dw-light', 'dw-dark', 'dw-solid']) {
            if (look.includes(name))
                actor.add_style_class_name(name);
            else
                actor.remove_style_class_name(name);
        }
    }

    /** Shows the menu for `items`, or for the Desktop folder `dir` when there are none. */
    popup(x, y, items, dir) {
        this._menu.removeAll();
        if (items.length > 1)
            this._fillItems(items);
        else if (items.length)
            this._fillItem(items[0], dir);
        else
            this._fillDesktop(dir);
        Main.layoutManager.setDummyCursorGeometry(x, y, 0, 0);
        this._menu.open();
    }

    _separator() {
        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    _fillItems(items) {
        const menu = this._menu;
        const files = items.map(i => i.file);
        const ready = items.filter(i => !i.untrusted);
        if (ready.length) {
            menu.addAction(`Open ${ready.length} Items`, () => ready.forEach(i => this._handlers.open(i)));
            this._separator();
        }
        menu.addAction('Cut', () => Actions.toClipboard('cut', files));
        menu.addAction('Copy', () => Actions.toClipboard('copy', files));
        this._separator();
        menu.addAction('Move to Trash', () => Actions.trash(files));
        this._separator();
        menu.addAction('Properties', () => Actions.showProperties(files));
    }

    _fillItem(item, dir) {
        const menu = this._menu;
        const {file, id} = item;
        if (!item.untrusted)
            menu.addAction('Open', () => this._handlers.open(item));
        if (item.isLauncher) {
            menu.addAction(item.untrusted ? 'Allow Launching' : 'Don’t Allow Launching',
                () => Actions.setTrusted(file, item.untrusted, this._handlers.reload));
        } else {
            this._addOpenWith(item);
        }

        this._separator();
        menu.addAction('Cut', () => Actions.toClipboard('cut', [file]));
        menu.addAction('Copy', () => Actions.toClipboard('copy', [file]));

        this._separator();
        menu.addAction('Rename…', () => {
            // Leave the extension out of the selection, as Files does.
            const dot = item.isFolder ? -1 : id.lastIndexOf('.');
            askName({
                look: this._look,
                title: 'Rename', label: 'Rename', name: id, dir,
                selection: dot > 0 ? [...id.slice(0, dot)].length : -1,
                onAccept: name => Actions.rename(file, name),
            });
        });
        menu.addAction('Move to Trash', () => Actions.trash([file]));

        this._separator();
        menu.addAction('Show in Files', () => Actions.showInFiles([file]));
        menu.addAction('Properties', () => Actions.showProperties([file]));
    }

    _addOpenWith(item) {
        const apps = item.contentType
            ? Gio.AppInfo.get_recommended_for_type(item.contentType) : [];
        if (!apps.length)
            return;
        const sub = new PopupMenu.PopupSubMenuMenuItem('Open With');
        for (const app of apps)
            sub.menu.addAction(app.get_name(), () => this._handlers.open(item, app));
        this._menu.addMenuItem(sub);
    }

    _fillDesktop(dir) {
        const menu = this._menu;
        menu.addAction('New Folder…', () => askName({
            look: this._look, title: 'New Folder', label: 'Create', name: '', selection: -1, dir,
            onAccept: name => Actions.createFolder(dir, name),
        }));
        menu.addAction('Paste', () => Actions.paste(dir)).setSensitive(Actions.canPaste());
        menu.addAction('Select All', () => this._handlers.selectAll());
        this._separator();
        menu.addAction('Open Desktop in Files',
            () => this._handlers.open({name: 'Desktop', file: dir}));
        this._separator();
        menu.addSettingsAction('Change Background…', 'gnome-background-panel.desktop');
        menu.addSettingsAction('Display Settings', 'gnome-display-panel.desktop');
    }

    destroy() {
        this._menu.destroy();
        this._menu = null;
        this._manager = null;
    }
}

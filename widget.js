// The card itself: a header and a scrolling grid, four columns by three visible rows.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DragDrop} from './dragDrop.js';
import {ItemMenu} from './menu.js';
import {RubberBand, Selection, extraKeys} from './selection.js';
import {FLOAT, Spatial, addLift} from './spatial.js';

const COLUMNS = 4;
const VERTICAL = Clutter.Orientation.VERTICAL;

export class DesktopWidget {
    /** @param {Function} getModel returns the DesktopModel, or null once disabled */
    constructor(getModel) {
        this._getModel = getModel;
        this._items = new Map();
        this._selection = new Selection();
        this._mouse = new Gio.Settings({schema_id: 'org.gnome.desktop.peripherals.mouse'});
        this._lastClick = {id: null, time: 0};
        const nautilus = Gio.SettingsSchemaSource.get_default()
            .lookup('org.gnome.nautilus.preferences', true);
        this._nautilus = nautilus ? new Gio.Settings({settings_schema: nautilus}) : null;

        this._count = new St.Label({
            style_class: 'dw-count', y_align: Clutter.ActorAlign.CENTER,
        });
        const header = new St.BoxLayout({style_class: 'dw-header'});
        header.add_child(new St.Label({
            text: 'Desktop', style_class: 'dw-title', x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        }));
        header.add_child(this._count);

        this._rows = new St.BoxLayout({style_class: 'dw-rows', orientation: VERTICAL});
        // The .dw-scroll height in stylesheet.css is what shows exactly three rows.
        this._scroll = new St.ScrollView({
            style_class: 'dw-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            child: this._rows,
        });

        this.actor = new St.BoxLayout({
            name: 'desktopItemsWidget', orientation: VERTICAL, reactive: true,
        });
        this.actor.add_child(header);
        this.actor.add_child(this._scroll);

        this._spatial = new Spatial(this.actor, {
            radius: 30, tilt: 2.4, layers: () => [[[header], FLOAT], [[this._scroll], 10]],
        });

        this._menu = new ItemMenu(this.actor, {
            open: (item, app) => this._open(item, app),
            reload: () => this._getModel()?.reload(),
            selectAll: () => this._selection.all(),
        });
        this.setTheme({light: false, solid: false});
        const tileAt = (x, y) => this._tileAt(x, y);
        this._band = new RubberBand(this.actor, this._scroll, this._items, this._selection, tileAt);
        this._dragDrop = new DragDrop({
            actor: this.actor,
            tileAt,
            itemOf: tile => this._items.get(tile),
            beginDrag: item => {
                if (!this._selection.has(item.id))
                    this._selection.only(item.id);
                return this._selection.items;
            },
            getDir: () => this._getModel()?.dir ?? null,
            fail: (item, e) => this._fail(item, e),
        });
        this._dragDrop.makeCard();
        const rightClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true,
        });
        rightClick.connect('recognize', () => {
            const {x, y} = rightClick.get_coords_abs();
            this._popup(x, y);
        });
        this.actor.add_action(rightClick);
    }

    _tileAt(x, y) {
        let tile = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        while (tile && !this._items.has(tile))
            tile = tile.get_parent();
        return tile;
    }

    _popup(x, y) {
        const model = this._getModel();
        if (!model)
            return;
        const item = this._items.get(this._tileAt(x, y));
        if (!item)
            this._selection.clear();
        else if (!this._selection.has(item.id))
            this._selection.only(item.id);
        this._menu.popup(x, y, this._selection.items, model.dir);
    }

    /**
     * Cosmic Aurora Glass, the Lunaria calendar widget's look. See spatial.js for its depth.
     * @param {{light: boolean, solid: boolean}} look solid drops the transparency
     */
    setTheme({light, solid}) {
        const look = [light ? 'dw-light' : 'dw-dark', ...solid ? ['dw-solid'] : []];
        this.actor.style_class = ['dw-root', 'dw-card', ...look].join(' ');
        this._spatial.setTheme(look);
        this._menu.setTheme(look);
    }

    setItems(items) {
        this._dragDrop.forgetTiles();
        this._items.clear();
        this._rows.destroy_all_children();
        this._count.text = `${items.length}`;

        if (!items.length) {
            this._rows.add_child(new St.Label({
                text: 'Nothing on the desktop', style_class: 'dw-empty',
            }));
            this._selection.setTiles(this._items);
            return;
        }
        for (let i = 0; i < items.length; i += COLUMNS) {
            const row = new St.BoxLayout({style_class: 'dw-row'});
            items.slice(i, i + COLUMNS).forEach(item => row.add_child(this._tile(item)));
            this._rows.add_child(row);
        }
        this._selection.setTiles(this._items);
    }

    _tile(item) {
        const label = new St.Label({
            text: item.name, style_class: 'dw-tile-label', x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.END,
            line_alignment: Pango.Alignment.CENTER,
        });
        const box = new St.BoxLayout({orientation: VERTICAL, style_class: 'dw-tile-box'});
        const icon = new St.Icon({
            gicon: item.icon, fallback_icon_name: 'text-x-generic',
            style_class: 'dw-tile-icon', x_align: Clutter.ActorAlign.CENTER,
        });
        box.add_child(icon);
        box.add_child(label);

        const tile = new St.Button({
            style_class: 'dw-tile', track_hover: true,
            accessible_name: item.name, child: box,
        });
        this._items.set(tile, item);
        tile.connect('clicked', () => this._onClicked(item));
        this._dragDrop.makeTile(tile, item, icon);
        addLift(tile, icon);
        return tile;
    }

    _onClicked(item) {
        const {ctrl, shift} = extraKeys();
        if (ctrl || shift) {
            if (shift)
                this._selection.extendTo(item.id, ctrl);
            else
                this._selection.toggle(item.id);
            this._lastClick = {id: null, time: 0};
            return;
        }
        this._selection.only(item.id);

        if (this._nautilus?.get_string('click-policy') !== 'single') {
            const now = GLib.get_monotonic_time() / 1000;
            const {id, time} = this._lastClick;
            const limit = this._mouse.get_int('double-click');
            if (id !== item.id || now - time > limit) {
                this._lastClick = {id: item.id, time: now};
                return;
            }
            this._lastClick = {id: null, time: 0};
        }
        this._open(item);
    }

    _fail(item, e) {
        Main.notifyError(`Could not open ${item.name}`, e.message);
    }

    /** @param {Gio.AppInfo} [app] opens the item instead of its default application */
    _open(item, app = null) {
        const fail = e => this._fail(item, e);
        const context = global.create_app_launch_context(0, -1);
        if (item.untrusted) {
            Main.notify(item.name, 'This launcher is not allowed to run yet. ' +
                'Right-click it and choose “Allow Launching”.');
            return;
        }
        try {
            if (item.app) {
                item.app.launch([], context);
                return;
            }
            if (app) {
                app.launch_uris([item.file.get_uri()], context);
                return;
            }
            Gio.AppInfo.launch_default_for_uri_async(item.file.get_uri(), context, null,
                (_o, res) => {
                    try {
                        Gio.AppInfo.launch_default_for_uri_finish(res);
                    } catch (e) {
                        fail(e);
                    }
                });
        } catch (e) {
            fail(e);
        }
    }

    destroy() {
        this._menu.destroy();
        this._band.destroy();
        this._dragDrop.destroy();
        this.actor.destroy();
    }
}

// Desktop Items Widget: placement, stacking and theme. See widget.js for the card.
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {DesktopModel} from './desktopModel.js';
import {DesktopWidget} from './widget.js';

const GAP = 8;
// Identifies the object Desktop Icons NG exposes for reserving space.
const DING_AREA_UUID = '130cbc66-235c-4bd6-8571-98d2d8bba5e2';
// ColorProject marks its card with these when transparency is unwanted.
const SOLID_CLASS = /(^|\s)cp-(contrast|opaque)(\s|$)/;

export default class DesktopItemsWidgetExtension extends Extension {
    enable() {
        this._card = null;
        this._laterId = 0;
        this._reserved = null;

        this._widget = new DesktopWidget(() => this._model);
        global.window_group.add_child(this._widget.actor);
        this._model = new DesktopModel(items => this._widget.setItems(items));

        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed::color-scheme', () => this._syncTheme(), this);

        // ColorProject may load after us, or rebuild its card at any time.
        const background = Main.layoutManager._backgroundGroup;
        background.connectObject(
            'child-added', () => this._findCard(),
            'child-removed', () => this._findCard(), this);
        global.display.connectObject(
            'restacked', () => this._restack(),
            'workareas-changed', () => this._queuePlace(), this);
        Main.layoutManager.connectObject('monitors-changed', () => this._queuePlace(), this);
        Main.extensionManager.connectObject('extension-state-changed', () => {
            this._reserved = null;
            this._queuePlace();
        }, this);
        this._widget.actor.connectObject('notify::allocation', () => this._queuePlace(), this);

        this._syncTheme();
        this._findCard();
        this._restack();
    }

    _findCard() {
        const card = Main.layoutManager._backgroundGroup.get_children()
            .find(a => a.has_style_class_name?.('cp-card')) ?? null;
        if (card !== this._card) {
            this._card?.disconnectObject(this);
            this._card = card;
            card?.connectObject(
                'notify::allocation', () => this._queuePlace(),
                'notify::visible', () => this._queuePlace(),
                'notify::style-class', () => this._syncTheme(),
                'destroy', () => {
                    this._card = null;
                    this._syncTheme();
                    this._queuePlace();
                }, this);
            this._syncTheme();
        }
        this._queuePlace();
    }

    _syncTheme() {
        this._widget.setTheme({
            // The same rule as the calendar widget's "System" theme.
            light: this._interface.get_string('color-scheme') !== 'prefer-dark',
            solid: SOLID_CLASS.test(this._card?.style_class ?? ''),
        });
    }

    /** Above desktop windows, whose transparent surface would take our clicks; below the rest. */
    _restack() {
        const {actor} = this._widget;
        const desktop = global.get_window_actors()
            .filter(a => a.get_parent() === global.window_group &&
                a.meta_window?.get_window_type() === Meta.WindowType.DESKTOP)
            .at(-1) ?? Main.layoutManager._backgroundGroup;
        if (actor.get_previous_sibling() !== desktop)
            global.window_group.set_child_above_sibling(actor, desktop);
    }

    // Allocation signals arrive mid-layout, where moving an actor is not allowed.
    _queuePlace() {
        if (this._laterId)
            return;
        this._laterId = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._laterId = 0;
            this._place();
            return false;
        });
    }

    _place() {
        const index = Main.layoutManager.primaryIndex;
        const monitor = Main.layoutManager.primaryMonitor;
        const area = monitor && Main.layoutManager.getWorkAreaForMonitor(index);
        if (!area)
            return;
        const {actor} = this._widget;
        const below = this._card?.visible;
        const wantX = below ? this._card.x : area.x + GAP * 2;
        const wantY = below ? this._card.y + this._card.height + GAP : area.y + GAP * 2;
        const x = Math.max(area.x, Math.min(wantX, area.x + area.width - actor.width - GAP));
        const y = Math.max(area.y, Math.min(wantY, area.y + area.height - actor.height - GAP));
        actor.set_position(Math.round(x), Math.round(y));
        this._reserve(index, Math.round(x - monitor.x + actor.width + GAP));
    }

    /** Asks Desktop Icons NG to keep its icons out of the strip the widget covers. */
    _reserve(index, left) {
        // Reserving more than half would push the icons off a small screen.
        if (left > Main.layoutManager.primaryMonitor.width / 2)
            left = 0;
        const key = `${index}:${left}`;
        if (this._reserved === key)
            return;
        this._reserved = key;
        this._setMargins({[index]: {top: 0, bottom: 0, left, right: 0}});
    }

    _setMargins(margins) {
        for (const uuid of Main.extensionManager.getUuids()) {
            const ext = Main.extensionManager.lookup(uuid);
            const area = ext?.stateObj?.DesktopIconsUsableArea;
            if (ext?.state === ExtensionState.ACTIVE && area?.uuid === DING_AREA_UUID)
                area.setMarginsForExtension(this.uuid, margins);
        }
    }

    disable() {
        this._setMargins(null);
        if (this._laterId)
            global.compositor.get_laters().remove(this._laterId);
        this._laterId = 0;
        Main.layoutManager._backgroundGroup.disconnectObject(this);
        global.display.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        this._interface.disconnectObject(this);
        this._interface = null;
        this._card?.disconnectObject(this);
        this._card = null;
        this._model.destroy();
        this._model = null;
        this._widget.actor.disconnectObject(this);
        this._widget.destroy();
        this._widget = null;
    }
}

// Dragging items out of tiles, and dropping onto the card from tiles or from other windows.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';

import * as Actions from './fileActions.js';

const {SELECTION_DND} = Meta.SelectionType;
const URI_LIST_MIME = 'text/uri-list';
const NOT_FILES = /^(https?|mailto|data|blob|about|javascript):/i;
const TOUCH_HOLD_MS = 200;

const ctrlHeld = () => !!(global.get_pointer()[2] & Clutter.ModifierType.CONTROL_MASK);

export class DragDrop {
    /**
     * @param {object} host
     * @param {St.Widget} host.actor the card
     * @param {Function} host.tileAt (x, y) => tile or null, in stage coordinates
     * @param {Function} host.itemOf tile => item
     * @param {Function} host.beginDrag item => the items to drag, selecting it if needed
     * @param {Function} host.getDir the Desktop folder, or null once disabled
     * @param {Function} host.fail (item, error) reports a launch failure
     */
    constructor(host) {
        this._host = host;
        this._hovered = null;
        this._external = null;

        // Also called for drags that come from application windows.
        this._monitor = {
            dragMotion: event => {
                const files = event.source?.desktopWidgetFiles ??
                    (this._external ? this._external.files : null);
                this._setHovered(files
                    ? this._target(event.x, event.y, files, !!this._external)?.tile : null);
                return DND.DragMotionResult.CONTINUE;
            },
        };
        DND.addDragMonitor(this._monitor);

        // The shell is never offered drops from windows. It can, however, see the data being
        // dragged, and the drag ending while the pointer is over the card.
        this._selection = global.display.get_selection();
        this._selection.connectObject('owner-changed', (_s, type, source) => {
            if (type !== SELECTION_DND)
                return;
            if (source)
                this._externalBegin();
            else
                this._externalEnd();
        }, this);
    }

    // --- Tiles ---

    makeTile(tile, item, icon) {
        let files = [];
        tile._delegate = {
            get desktopWidgetFiles() {
                return files;
            },
            getDragActor: () => this._dragActor(item, files.length),
            getDragActorSource: () => icon,
        };
        const draggable = DND.makeDraggable(tile, {timeoutThreshold: TOUCH_HOLD_MS});
        draggable.connect('drag-begin', () => {
            files = this._host.beginDrag(item).map(i => i.file);
        });
        draggable.connect('drag-end', () => this._setHovered(null));
    }

    /** Lets the card take part in the shell's own drags. */
    makeCard() {
        this._host.actor._delegate = {
            handleDragOver: source => {
                const files = source?.desktopWidgetFiles;
                if (!files)
                    return DND.DragMotionResult.CONTINUE;
                const [x, y] = global.get_pointer();
                const target = this._target(x, y, files, false);
                if (!target)
                    return DND.DragMotionResult.NO_DROP;
                return target.app || ctrlHeld()
                    ? DND.DragMotionResult.COPY_DROP : DND.DragMotionResult.MOVE_DROP;
            },
            acceptDrop: source => {
                const files = source?.desktopWidgetFiles;
                const [x, y] = global.get_pointer();
                const target = files && this._target(x, y, files, false);
                if (!target)
                    return false;
                this._drop(target, files, ctrlHeld());
                return true;
            },
        };
    }

    _dragActor(item, count) {
        const actor = new St.Widget({layout_manager: new Clutter.BinLayout()});
        actor.add_child(new St.Icon({
            gicon: item.icon, fallback_icon_name: 'text-x-generic', style_class: 'dw-tile-icon',
        }));
        if (count > 1) {
            actor.add_child(new St.Label({
                text: `${count}`, style_class: 'dw-drag-count', x_expand: true, y_expand: true,
                x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END,
            }));
        }
        return actor;
    }

    // --- Drags from application windows ---

    _externalBegin() {
        const external = {
            files: [],
            // Other applications rarely expect their file to disappear, so only Files may move.
            mayMove: global.display.focus_window?.get_wm_class() === 'org.gnome.Nautilus',
        };
        this._external = external;
        if (!this._selection.get_mimetypes(SELECTION_DND).includes(URI_LIST_MIME))
            return;
        const stream = Gio.MemoryOutputStream.new_resizable();
        this._selection.transfer_async(SELECTION_DND, URI_LIST_MIME, -1, stream, null,
            (selection, res) => {
                try {
                    selection.transfer_finish(res);
                    stream.close(null);
                    external.files = new TextDecoder()
                        .decode(stream.steal_as_bytes().get_data() ?? new Uint8Array())
                        .split(/\r?\n/)
                        .filter(l => l && !l.startsWith('#') && !NOT_FILES.test(l))
                        .map(uri => Gio.File.new_for_uri(uri));
                } catch (e) {
                    console.warn(`DesktopItemsWidget: cannot read the drag: ${e.message}`);
                }
            });
    }

    _externalEnd() {
        const external = this._external;
        this._external = null;
        this._setHovered(null);
        const [x, y, state] = global.get_pointer();
        // The button is still held when a drag is cancelled with Escape.
        if (!external?.files.length || state & Clutter.ModifierType.BUTTON1_MASK)
            return;
        const target = this._target(x, y, external.files, true);
        if (target)
            this._drop(target, external.files, ctrlHeld() || !external.mayMove);
    }

    // --- Both ---

    /** Where a drop at x, y would go: a folder, a launcher, or the Desktop itself. */
    _target(x, y, files, external) {
        const picked = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
        if (!picked || !this._host.actor.contains(picked))
            return null;
        const tile = this._host.tileAt(x, y);
        const item = tile ? this._host.itemOf(tile) : null;
        if (item && !files.some(f => f.equal(item.file))) {
            if (item.isFolder)
                return {tile, dir: item.file};
            if (item.app)
                return {tile, app: item.app, item};
        }
        // The tiles are already on the Desktop.
        const dir = external ? this._host.getDir() : null;
        return dir ? {tile: null, dir} : null;
    }

    _drop({dir, app, item}, files, copy) {
        if (dir) {
            Actions.transfer(files, dir, copy);
            return;
        }
        try {
            app.launch_uris(files.map(f => f.get_uri()), global.create_app_launch_context(0, -1));
        } catch (e) {
            this._host.fail(item, e);
        }
    }

    _setHovered(tile) {
        if (this._hovered === (tile ?? null))
            return;
        this._hovered?.remove_style_pseudo_class('drop');
        this._hovered = tile ?? null;
        this._hovered?.add_style_pseudo_class('drop');
    }

    /** The tiles are about to be destroyed. */
    forgetTiles() {
        this._hovered = null;
    }

    destroy() {
        DND.removeDragMonitor(this._monitor);
        this._selection.disconnectObject(this);
        this._external = null;
        this._hovered = null;
    }
}

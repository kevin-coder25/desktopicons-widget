// The contents of the Desktop folder, kept up to date by a directory monitor.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const RELOAD_DELAY_MS = 200;
const BATCH = 64;
const ATTRIBUTES = [
    'standard::name', 'standard::display-name', 'standard::icon', 'standard::is-hidden',
    'standard::is-backup', 'access::can-execute', 'unix::mode', 'metadata::trusted',
    'thumbnail::path', 'standard::content-type', 'standard::type',
].join(',');
const WRITABLE_BY_OTHERS = 0o002;

Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');

export class DesktopModel {
    constructor(onChanged) {
        this._onChanged = onChanged;
        this._reloadId = 0;
        this._loading = false;
        this._stale = false;
        this._cancellable = new Gio.Cancellable();
        this._dir = Gio.File.new_for_path(
            GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP) ??
            GLib.build_filenamev([GLib.get_home_dir(), 'Desktop']));

        try {
            this._monitor = this._dir.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            this._monitor.connect('changed', (_m, _file, _other, event) => {
                // Fires continuously during a download; CHANGES_DONE_HINT follows it.
                if (event !== Gio.FileMonitorEvent.CHANGED)
                    this._queueReload();
            });
        } catch (e) {
            console.warn(`DesktopItemsWidget: Desktop is not being watched: ${e.message}`);
        }
        this._load();
    }

    get dir() {
        return this._dir;
    }

    /** For changes the monitor cannot see, such as a launcher's trusted flag. */
    reload() {
        if (!this._cancellable.is_cancelled())
            this._queueReload();
    }

    _queueReload() {
        if (this._reloadId)
            return;
        this._reloadId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, RELOAD_DELAY_MS, () => {
            this._reloadId = 0;
            this._load();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _load() {
        if (this._loading) {
            this._stale = true;
            return;
        }
        this._loading = true;
        const cancellable = this._cancellable;
        let items = [];
        try {
            const children = await this._dir.enumerate_children_async(ATTRIBUTES,
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, cancellable);
            for (;;) {
                // eslint-disable-next-line no-await-in-loop
                const infos = await children.next_files_async(BATCH,
                    GLib.PRIORITY_DEFAULT, cancellable);
                if (!infos.length)
                    break;
                items.push(...infos
                    .filter(i => !i.get_is_hidden() && !i.get_is_backup())
                    .map(i => this._item(i)));
            }
        } catch (e) {
            if (!cancellable.is_cancelled())
                console.warn(`DesktopItemsWidget: cannot read Desktop: ${e.message}`);
            items = [];
        }
        this._loading = false;
        if (cancellable.is_cancelled())
            return;
        items.sort((a, b) => a.name.localeCompare(b.name, undefined, {numeric: true}));
        this._onChanged(items);
        if (this._stale) {
            this._stale = false;
            this._queueReload();
        }
    }

    _item(info) {
        const id = info.get_name();
        const file = this._dir.get_child(id);
        const item = {
            id, file, name: info.get_display_name(), icon: info.get_icon(),
            app: null, untrusted: false, isLauncher: false,
            contentType: info.get_content_type(),
            isFolder: info.get_file_type() === Gio.FileType.DIRECTORY,
        };

        if (id.endsWith('.desktop')) {
            // The same rule as Desktop Icons: a launcher runs only once it is allowed.
            const trusted = info.get_attribute_as_string('metadata::trusted') === 'true' &&
                info.get_attribute_boolean('access::can-execute') &&
                !(info.get_attribute_uint32('unix::mode') & WRITABLE_BY_OTHERS);
            const app = trusted ? GioUnix.DesktopAppInfo.new_from_filename(file.get_path()) : null;
            item.isLauncher = true;
            item.untrusted = !trusted;
            if (app) {
                item.app = app;
                item.name = app.get_name();
                item.icon = app.get_icon() ?? item.icon;
            }
            return item;
        }

        const thumbnail = info.get_attribute_byte_string('thumbnail::path');
        if (thumbnail)
            item.icon = new Gio.FileIcon({file: Gio.File.new_for_path(thumbnail)});
        return item;
    }

    destroy() {
        this._cancellable.cancel();
        this._monitor?.cancel();
        if (this._reloadId)
            GLib.source_remove(this._reloadId);
        this._reloadId = 0;
    }
}

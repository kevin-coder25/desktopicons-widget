// What the menu can do to files. Nautilus does the actual work over D-Bus, so conflicts,
// progress and undo (Ctrl+Z in Files) behave exactly as they do in its own windows.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CLIPBOARD = St.ClipboardType.CLIPBOARD;
const FILES_MIME = 'x-special/gnome-copied-files';
const URI_LIST_MIME = 'text/uri-list';
const OWNER_EXECUTE = 0o100;
const WRITABLE_BY_OTHERS = 0o002;

Gio._promisify(Gio.File.prototype, 'query_info_async');

function callNautilus(path, iface, method, params, what) {
    Gio.DBus.session.call('org.gnome.Nautilus', path, iface, method, params, null,
        Gio.DBusCallFlags.NONE, GLib.MAXINT32, null, (bus, res) => {
            try {
                bus.call_finish(res);
            } catch (e) {
                Main.notifyError(what, e.message);
            }
        });
}

const operate = (method, params, what) => callNautilus('/org/gnome/Nautilus/FileOperations2',
    'org.gnome.Nautilus.FileOperations2', method, params, what);
const uris = files => files.map(f => f.get_uri());
const show = (method, files) => callNautilus('/org/freedesktop/FileManager1',
    'org.freedesktop.FileManager1', method,
    new GLib.Variant('(ass)', [uris(files), '']), 'Could not open Files');

export const showInFiles = files => show('ShowItems', files);
export const showProperties = files => show('ShowItemProperties', files);

export function trash(files) {
    operate('TrashURIs', new GLib.Variant('(asa{sv})', [uris(files), {}]),
        'Could not move to Trash');
}

export function rename(file, name) {
    operate('RenameURI', new GLib.Variant('(ssa{sv})', [file.get_uri(), name, {}]),
        'Could not rename');
}

export function createFolder(dir, name) {
    operate('CreateFolder', new GLib.Variant('(ssa{sv})', [dir.get_uri(), name, {}]),
        'Could not create the folder');
}

/** @param {'copy'|'cut'} verb the clipboard format Files itself uses */
export function toClipboard(verb, files) {
    St.Clipboard.get_default().set_content(CLIPBOARD, FILES_MIME,
        new GLib.Bytes(new TextEncoder().encode([verb, ...uris(files)].join('\n'))));
}

export function canPaste() {
    const types = St.Clipboard.get_default().get_mimetypes(CLIPBOARD);
    return types.includes(FILES_MIME) || types.includes(URI_LIST_MIME);
}

export function paste(dir) {
    const clipboard = St.Clipboard.get_default();
    const mime = clipboard.get_mimetypes(CLIPBOARD).includes(FILES_MIME)
        ? FILES_MIME : URI_LIST_MIME;
    clipboard.get_content(CLIPBOARD, mime, (_c, bytes) => {
        const lines = new TextDecoder().decode(bytes?.get_data() ?? new Uint8Array())
            .split(/\r?\n/).filter(l => l && !l.startsWith('#'));
        const cut = mime === FILES_MIME && lines.shift() === 'cut';
        if (!lines.length)
            return;
        operate(cut ? 'MoveURIs' : 'CopyURIs',
            new GLib.Variant('(assa{sv})', [lines, dir.get_uri(), {}]), 'Could not paste');
        // Cut files can only be moved once.
        if (cut)
            clipboard.set_text(CLIPBOARD, '');
    });
}

const filesystem = async file => (await file.query_info_async('id::filesystem',
    Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null)).get_attribute_string('id::filesystem');

/** Puts dropped files into `dir`. Like Files, a move to another drive becomes a copy. */
export async function transfer(files, dir, copy) {
    // A folder cannot go into itself.
    files = files.filter(f => !f.equal(dir) && !dir.has_prefix(f));
    if (!copy) {
        files = files.filter(f => !f.get_parent()?.equal(dir));
        try {
            const ids = await Promise.all([dir, ...files].map(filesystem));
            copy = ids.some(id => id !== ids[0]);
        } catch {
            copy = true;
        }
    }
    if (files.length) {
        operate(copy ? 'CopyURIs' : 'MoveURIs',
            new GLib.Variant('(assa{sv})', [uris(files), dir.get_uri(), {}]),
            copy ? 'Could not copy' : 'Could not move');
    }
}

/** Marks a .desktop launcher as allowed to run, by the same rule desktopModel.js checks. */
export function setTrusted(file, trusted, done) {
    try {
        const info = new Gio.FileInfo();
        info.set_attribute_string('metadata::trusted', `${trusted}`);
        if (trusted) {
            const mode = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null)
                .get_attribute_uint32('unix::mode');
            info.set_attribute_uint32('unix::mode',
                (mode & 0o7777 | OWNER_EXECUTE) & ~WRITABLE_BY_OTHERS);
        }
        file.set_attributes_async(info, Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_DEFAULT, null,
            (f, res) => {
                try {
                    f.set_attributes_finish(res);
                } catch (e) {
                    Main.notifyError('Could not change the launcher', e.message);
                }
                done();
            });
    } catch (e) {
        Main.notifyError('Could not change the launcher', e.message);
    }
}

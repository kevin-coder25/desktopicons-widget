// Which items are selected, and the rubber band that selects by dragging over empty space.
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class Selection {
    constructor() {
        this._ids = new Set();
        this._anchor = null;
        this._tiles = new Map();
        this._order = [];
    }

    /** @param {Map} tiles tile => item, in display order. What is still there stays selected. */
    setTiles(tiles) {
        this._tiles = tiles;
        this._order = [...tiles.values()].map(i => i.id);
        this.set([...this._ids].filter(id => this._order.includes(id)));
    }

    get ids() {
        return [...this._ids];
    }

    get items() {
        return [...this._tiles.values()].filter(i => this._ids.has(i.id));
    }

    has(id) {
        return this._ids.has(id);
    }

    set(ids) {
        this._ids = new Set(ids);
        for (const [tile, item] of this._tiles) {
            if (this._ids.has(item.id))
                tile.add_style_pseudo_class('selected');
            else
                tile.remove_style_pseudo_class('selected');
        }
    }

    only(id) {
        this._anchor = id;
        this.set([id]);
    }

    toggle(id) {
        this._anchor = id;
        this.set(this._ids.has(id) ? this.ids.filter(i => i !== id) : [...this._ids, id]);
    }

    /** Selects from the last plainly clicked item to this one. */
    extendTo(id, keep) {
        const from = this._order.indexOf(this._anchor);
        if (from < 0) {
            this.only(id);
            return;
        }
        const to = this._order.indexOf(id);
        const range = this._order.slice(Math.min(from, to), Math.max(from, to) + 1);
        this.set(keep ? [...this._ids, ...range] : range);
    }

    all() {
        this.set(this._order);
    }

    clear() {
        this._anchor = null;
        this.set([]);
    }
}

export const extraKeys = () => {
    const state = global.get_pointer()[2];
    return {
        ctrl: !!(state & Clutter.ModifierType.CONTROL_MASK),
        shift: !!(state & Clutter.ModifierType.SHIFT_MASK),
    };
};

const extents = actor => {
    const {origin, size} = actor.get_transformed_extents();
    return {x1: origin.x, y1: origin.y, x2: origin.x + size.width, y2: origin.y + size.height};
};
const overlap = (a, b) => ({
    x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1),
    x2: Math.min(a.x2, b.x2), y2: Math.min(a.y2, b.y2),
});

export class RubberBand {
    /**
     * @param {St.Widget} card
     * @param {St.Widget} viewport the visible part of the grid
     * @param {Map} tiles
     * @param {Selection} selection
     * @param {Function} tileAt
     */
    constructor(card, viewport, tiles, selection, tileAt) {
        this._band = null;
        let base = [];
        const onEmpty = (_g, event) => tileAt(...event.get_coords()) === null;

        const click = new Clutter.ClickGesture({required_button: Clutter.BUTTON_PRIMARY});
        click.connect('should-handle-sequence', onEmpty);
        click.connect('recognize', () => {
            const {ctrl, shift} = extraKeys();
            if (!ctrl && !shift)
                selection.clear();
        });
        card.add_action(click);

        const pan = new Clutter.PanGesture({
            required_button: Clutter.BUTTON_PRIMARY, max_n_points: 1,
        });
        // Touch drags are left to scrolling.
        pan.connect('should-handle-sequence', (g, event) =>
            event.type() !== Clutter.EventType.TOUCH_BEGIN && onEmpty(g, event));
        pan.connect('recognize', () => {
            const {ctrl, shift} = extraKeys();
            base = ctrl || shift ? selection.ids : [];
            this._band = new St.Widget({style_class: 'dw-band'});
            Main.uiGroup.add_child(this._band);
        });
        pan.connect('pan-update', () => {
            if (!this._band)
                return;
            const a = pan.get_begin_centroid_abs();
            const b = pan.get_centroid_abs();
            const band = overlap(extents(card), {
                x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y),
                x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y),
            });
            this._band.set_position(band.x1, band.y1);
            this._band.set_size(Math.max(1, band.x2 - band.x1), Math.max(1, band.y2 - band.y1));

            const visible = overlap(band, extents(viewport));
            const hit = [...tiles].filter(([tile]) => {
                const o = overlap(visible, extents(tile));
                return o.x1 < o.x2 && o.y1 < o.y2;
            }).map(([, item]) => item.id);
            selection.set([...base, ...hit]);
        });
        pan.connect('end', () => this.destroy());
        pan.connect('cancel', () => this.destroy());
        card.add_action(pan);
    }

    destroy() {
        this._band?.destroy();
        this._band = null;
    }
}

// The Spatial UI of the Lunaria calendar widget (SpatialStage in its widget.py), for shell actors:
// a glass surface that tilts towards the pointer, with layers floating in front of it and a soft
// light that follows the pointer. A shader draws all of it from a flat picture of the surface, since
// Clutter does not smooth actors that are transformed. The actors themselves stay where they are,
// at most a few pixels from their picture. At rest the shader is off, so text stays crisp.
import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import St from 'gi://St';

const PERSPECTIVE = 1100;
const TILT_SPEED = 11;
const SETTLED = 0.004;
const LIGHT_RADIUS = 190;
const LIFT_MS = 180;
/** How far a floating layer sits in front of its glass, as the calendar's ornament does. */
export const FLOAT = 26;

const TAU = 2 * Math.PI;
// The calendar's inset shadows, which St cannot stack: light from the top left, shade at the
// bottom right, and a bright upper edge.
const DARK = {
    light: [150 / 255, 168 / 255, 1, 0.20], shade: [8 / 255, 11 / 255, 32 / 255, 0.26],
    edge: [1, 1, 1, 0.34],
};
const LIGHT = {
    light: [1, 1, 1, 0.55], shade: [196 / 255, 210 / 255, 246 / 255, 0.34],
    edge: [1, 1, 1, 1],
};

// The light that follows the pointer, the same in both themes so that it never washes out text.
const GLOW = [0.80, 0.88, 1, 0.11];
// Room around a layer, so that its smoothed edges are not cut off.
const LAYER_MARGIN = 2;

const motionAllowed = () => {
    const settings = St.Settings.get();
    return settings.enable_animations && Number(settings.reduced_motion ?? 0) !== 1;
};
const clamp = v => Math.max(-1, Math.min(1, v));

/** Stretches an actor over its whole parent, outside the parent's own layout. */
const CoverParent = GObject.registerClass({
    GTypeName: 'DesktopWidgetCoverParent',
}, class CoverParent extends Clutter.Constraint {
    vfunc_update_allocation(actor, box) {
        const parent = actor.get_parent();
        if (parent)
            box.init_rect(0, 0, parent.allocation.get_width(), parent.allocation.get_height());
    }
});

const DECLARATIONS = `
uniform sampler2D tex;
uniform vec2 picture;    // size of the picture, in pixels like everything below
uniform vec2 centre;     // middle of the surface in the picture
uniform vec2 extent;     // half the size of the surface
uniform float radius;
uniform vec4 turn;       // sin and cos about x, then about y
uniform vec4 glow;
uniform vec3 light;      // the pointer from the middle, and how far the light reaches
uniform vec4 near_rect;  // floating layers: left, top, right, bottom from the middle
uniform vec4 far_rect;
uniform vec2 near_rows;  // first and last row of the nearest layer that may be drawn
uniform vec2 depths;
uniform float eye;

// The point of the plane at this depth that is seen at s.
vec2 seen(vec2 s, float depth) {
    vec2 u = s / eye;
    vec3 across = vec3(turn.w, turn.x * turn.z, -turn.y * turn.z);
    vec3 down = vec3(0.0, turn.y, turn.x);
    vec3 out_of = vec3(turn.z, -turn.x * turn.w, turn.y * turn.w);
    vec2 a = across.xy + u * across.z;
    vec2 b = down.xy + u * down.z;
    vec2 r = s - depth * (out_of.xy + u * out_of.z);
    return vec2(r.x * b.y - r.y * b.x, a.x * r.y - a.y * r.x) / (a.x * b.y - a.y * b.x);
}
vec4 pixel(vec2 p) {
    return texture2D(tex, (p + 0.5) / picture);
}
vec4 smooth_pixel(vec2 p) {
    vec2 at = p + centre - 0.5;
    vec2 i = floor(at);
    vec2 f = at - i;
    return mix(mix(pixel(i), pixel(i + vec2(1.0, 0.0)), f.x),
        mix(pixel(i + vec2(0.0, 1.0)), pixel(i + vec2(1.0, 1.0)), f.x), f.y);
}
bool within(vec2 p, vec4 rect) {
    return all(greaterThan(p, rect.xy)) && all(lessThan(p, rect.zw));
}
`;
const CODE = `
vec2 s = cogl_tex_coord_in[0].xy * picture - centre;
vec2 plate = seen(s, 0.0);
vec2 near_p = seen(s, depths.x);
vec2 far_p = seen(s, depths.y);
vec2 corner = abs(plate) - extent + radius;
float edge = length(max(corner, 0.0)) + min(max(corner.x, corner.y), 0.0) - radius;
// Layers stay clear of the surface's own outline.
bool inside = edge < -2.0;
vec4 color = smooth_pixel(inside && within(near_p, near_rect)
    ? vec2(near_p.x, clamp(near_p.y, near_rows.x, near_rows.y))
    : inside && within(far_p, far_rect) ? far_p : plate);
float lit = glow.a * clamp(0.5 - edge, 0.0, 1.0) * max(0.0, 1.0 - distance(plate, light.xy) / light.z);
color = vec4(glow.rgb * lit, lit) + color * (1.0 - lit);
cogl_color_out = color * cogl_color_in;
`;

const TiltEffect = GObject.registerClass({
    GTypeName: 'DesktopWidgetTiltEffect',
}, class TiltEffect extends Clutter.ShaderEffect {
    /** Called before each paint, because the surface can change size while it is tilted. */
    prepare = null;

    vfunc_get_static_snippet() {
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, null);
        snippet.set_replace(CODE);
        return snippet;
    }

    vfunc_paint_target(node, paintContext) {
        const texture = this.get_texture();
        const glass = this.get_actor();
        if (texture && glass) {
            this.prepare?.();
            const size = [texture.get_width(), texture.get_height()];
            const scale = glass.get_resource_scale();
            const [, paintBox] = glass.get_paint_box();
            const [x, y] = glass.get_transformed_position();
            // The picture is a little larger than the paint box, by the same amount all round.
            const start = [x - paintBox.x1, y - paintBox.y1];
            const inner = [paintBox.get_width(), paintBox.get_height()];
            this.set_uniform_float('picture', 2, size);
            this.set_uniform_float('centre', 2, [glass.width, glass.height].map((length, i) =>
                (start[i] + length / 2) * scale + (size[i] - inner[i] * scale) / 2));
        }
        super.vfunc_paint_target(node, paintContext);
    }
});

export class Spatial {
    /**
     * @param {St.Widget} glass the surface. It gets a first child of no size for the sheen, so
     *     its layout must not use spacing.
     * @param {object} options
     * @param {number} options.radius the surface's corner radius
     * @param {number} options.tilt the largest tilt, in degrees
     * @param {Function} options.layers returns up to two [actors, depth] pairs, the nearest first;
     *     each layer is the area that those children of the glass cover
     */
    constructor(glass, {radius, tilt, layers}) {
        this._glass = glass;
        this._radius = radius;
        this._tilt = tilt * Math.PI / 180;
        this._layers = layers;
        this._look = [];
        // Pointer x and y in -1..1, and hover amount 0..1.
        this._pose = [0, 0, 0];
        this._target = [0, 0, 0];
        this._timeline = null;

        this._sheen = new St.DrawingArea({reactive: false});
        this._sheen.add_constraint(new CoverParent());
        this._sheen.connect('repaint', () => this._paint());
        glass.insert_child_at_index(this._sheen, 0);
        this._effect = new TiltEffect({enabled: false});
        this._effect.prepare = () => this._setUniforms();
        glass.add_effect(this._effect);

        glass.set({reactive: true, track_hover: true});
        glass.connect('captured-event::motion', (_a, event) => {
            this._onMotion(...event.get_coords());
            return Clutter.EVENT_PROPAGATE;
        });
        glass.connect('notify::hover', () => {
            if (!glass.hover)
                this._aim(0, 0, 0);
        });
        glass.connect('notify::mapped', () => {
            if (!glass.mapped)
                this._flatten();
        });
        glass.connect('destroy', () => {
            this._stop();
            this._glass = null;
        });
        St.Settings.get().connectObject('notify', () => {
            if (!motionAllowed())
                this._flatten();
        }, glass);
    }

    /** @param {string[]} look the card's theme classes */
    setTheme(look) {
        this._look = look;
        // Solid means contrast matters more than glass.
        this._sheen.visible = !look.includes('dw-solid');
        this._sheen.queue_repaint();
    }

    _onMotion(x, y) {
        if (!motionAllowed())
            return;
        const [left, top] = this._glass.get_transformed_position();
        this._aim(clamp((x - left) * 2 / this._glass.width - 1),
            clamp((y - top) * 2 / this._glass.height - 1), 1);
    }

    _aim(...target) {
        this._target = target;
        if (this._timeline || !this._glass?.mapped || target.every((t, i) => t === this._pose[i]))
            return;
        this._timeline = new Clutter.Timeline({
            actor: this._glass, duration: 1000, repeat_count: -1,
        });
        this._timeline.connect('new-frame', timeline => this._advance(timeline.get_delta() / 1000));
        this._timeline.start();
    }

    _advance(seconds) {
        const k = 1 - Math.exp(-Math.min(0.05, seconds) * TILT_SPEED);
        this._pose = this._pose.map((p, i) => p + (this._target[i] - p) * k);
        if (this._pose.every((p, i) => Math.abs(this._target[i] - p) < SETTLED)) {
            this._pose = [...this._target];
            this._stop();
        }
        this._apply();
    }

    _stop() {
        this._timeline?.stop();
        this._timeline = null;
    }

    _flatten() {
        this._stop();
        this._target = [0, 0, 0];
        this._pose = [0, 0, 0];
        this._effect.enabled = false;
    }

    _apply() {
        this._effect.enabled = this._pose.some(p => p);
        if (this._effect.enabled)
            this._effect.queue_repaint();
    }

    _setUniforms() {
        const [px, py, hover] = this._pose;
        const {width, height} = this._glass;
        const scale = this._glass.get_resource_scale();
        const set = (name, ...values) => this._effect.set_uniform_float(name, values.length, values);
        const [a, b] = [-py * this._tilt, px * this._tilt];
        const [red, green, blue, alpha] = GLOW;
        const unit = St.ThemeContext.get_for_stage(global.stage).scale_factor * scale;

        set('turn', Math.sin(a), Math.cos(a), Math.sin(b), Math.cos(b));
        set('eye', PERSPECTIVE * unit);
        set('extent', width / 2 * scale, height / 2 * scale);
        set('radius', this._radius * unit);
        set('glow', red, green, blue, this._sheen.visible ? alpha * hover : 0);
        set('light', px * width / 2 * scale, py * height / 2 * scale, LIGHT_RADIUS * unit);

        const layers = this._layers();
        const boxesOf = i => (layers[i]?.[0] ?? []).filter(c => c.visible).map(c => c.allocation);
        const depths = ['near_rect', 'far_rect'].map((name, i) => {
            const boxes = boxesOf(i);
            // Nothing is within an empty rectangle.
            const rect = boxes.length ? [
                Math.min(...boxes.map(c => c.x1)) - width / 2 - LAYER_MARGIN,
                Math.min(...boxes.map(c => c.y1)) - height / 2 - LAYER_MARGIN,
                Math.max(...boxes.map(c => c.x2)) - width / 2 + LAYER_MARGIN,
                Math.max(...boxes.map(c => c.y2)) - height / 2 + LAYER_MARGIN,
            ] : [0, 0, 0, 0];
            if (i === 0) {
                // The margin may reach into the other layer. Repeat the last row of this one there,
                // rather than draw a strip of the other layer twice. Rows are sampled mid-pixel.
                let [first, last] = [rect[1], rect[3]];
                for (const other of boxes.length ? boxesOf(1) : []) {
                    const [top, bottom] = [other.y1 - height / 2, other.y2 - height / 2];
                    if (top >= last - LAYER_MARGIN)
                        last = Math.min(last, top - 0.5);
                    else if (bottom <= first + LAYER_MARGIN)
                        first = Math.max(first, bottom + 0.5);
                }
                set('near_rows', first * scale, last * scale);
            }
            set(name, ...rect.map(v => v * scale));
            return (layers[i]?.[1] ?? 0) * hover * unit;
        });
        set('depths', ...depths);
    }

    _paint() {
        const cr = this._sheen.get_context();
        const [w, h] = this._sheen.get_surface_size();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const colors = this._look.includes('dw-light') ? LIGHT : DARK;
        const fade = (gradient, [r, g, b, alpha]) => {
            gradient.addColorStopRGBA(0, r, g, b, alpha);
            gradient.addColorStopRGBA(1, r, g, b, 0);
            return gradient;
        };
        const outline = inset => {
            const r = Math.min(this._radius * scale, w / 2, h / 2) - inset;
            cr.newSubPath();
            cr.arc(w - inset - r, inset + r, r, -TAU / 4, 0);
            cr.arc(w - inset - r, h - inset - r, r, 0, TAU / 4);
            cr.arc(inset + r, h - inset - r, r, TAU / 4, TAU / 2);
            cr.arc(inset + r, inset + r, r, TAU / 2, TAU * 3 / 4);
            cr.closePath();
        };
        const fill = pattern => {
            cr.setSource(pattern);
            outline(0);
            cr.fill();
        };

        if (w > 2 && h > 2) {
            fill(fade(new Cairo.LinearGradient(0, 0, w * 0.35, h * 0.55), colors.light));
            fill(fade(new Cairo.LinearGradient(w, h, w * 0.65, h * 0.45), colors.shade));
            cr.setSource(fade(new Cairo.LinearGradient(0, 0, 0, this._radius * scale), colors.edge));
            cr.setLineWidth(scale);
            outline(1.5 * scale);
            cr.stroke();
        }
        cr.$dispose();
    }
}

/**
 * Raises a control under the pointer and pushes it in while pressed.
 * @param {St.Button} button
 * @param {Clutter.Actor} actor what moves: the button, or a part of it
 * @param {number} raised its scale under the pointer
 */
export function addLift(button, actor = button, raised = 1.05) {
    actor.set_pivot_point(0.5, 0.5);
    const sync = () => {
        const up = button.hover && !button.pressed;
        const scale = button.pressed ? 0.95 : up ? raised : 1;
        actor.ease({
            scale_x: scale, scale_y: scale, translation_y: up ? -1 : 0,
            duration: motionAllowed() ? LIFT_MS : 0,
            mode: Clutter.AnimationMode.EASE_OUT_CUBIC,
        });
    };
    button.connect('notify::hover', sync);
    button.connect('notify::pressed', sync);
}

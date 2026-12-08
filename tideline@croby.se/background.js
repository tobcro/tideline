import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {contains, gridCells} from './geometry.js';

const TRANSITION_MS = 250;

// Uncovered strips this thin or thinner still count as covered, so rounding
// in tiled layouts (e.g. an odd width split in two) doesn't keep the bar
// translucent.
const COVER_TOLERANCE_PX = 2;

const BLACK = {red: 0, green: 0, blue: 0};
const WHITE = {red: 255, green: 255, blue: 255};

/**
 * Parse a '#rrggbb' color, as the preferences write it.
 *
 * @param {string} hex - the color
 * @param {object} fallback - returned when hex is not a valid color
 * @returns {{red: number, green: number, blue: number}}
 */
export function parseColor(hex, fallback = BLACK) {
    const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
    if (!match)
        return fallback;
    const [red, green, blue] = match.slice(1).map(h => parseInt(h, 16));
    return {red, green, blue};
}

/**
 * The background and border colors for the current style, as the
 * preferences set them.
 *
 * @param {Gio.Settings} settings - Tideline's settings
 * @param {boolean} light - whether GNOME's Dark Style is off
 * @returns {object}
 */
export function themeColors(settings, light) {
    const suffix = light ? '-light' : '';
    return {
        background: parseColor(settings.get_string(`background-color${suffix}`),
            light ? WHITE : BLACK),
        border: parseColor(settings.get_string(`border-color${suffix}`),
            light ? BLACK : WHITE),
        borderOpacity: settings.get_int('border-opacity') / 100,
        borderWidth: settings.get_int('border-width'),
        showBorder: settings.get_boolean('border'),
    };
}

/**
 * How to outline something highlighted, such as the window picked in the
 * tiling popup: in the border's color and width when the border is on,
 * otherwise in the GNOME accent color.
 *
 * @param {Gio.Settings} settings - Tideline's settings
 * @param {boolean} light - whether GNOME's Dark Style is off
 * @returns {{width: number, color: string}}
 */
export function highlightBorder(settings, light) {
    const {border, borderOpacity, borderWidth, showBorder} = themeColors(settings, light);
    if (!showBorder)
        return {width: 2, color: '-st-accent-color'};
    return {
        width: borderWidth,
        color: `rgba(${border.red}, ${border.green}, ${border.blue}, ${borderOpacity})`,
    };
}

/**
 * Inline style for a surface drawn like the bar, e.g. the tiling preview:
 * the background color at the given opacity, rounded corners, and the
 * border when it is on. Without a border, accentOutline outlines it in the
 * GNOME accent color instead.
 *
 * @param {Gio.Settings} settings - Tideline's settings
 * @param {object} params
 * @param {boolean} params.light - whether GNOME's Dark Style is off
 * @param {number} params.opacity - background opacity, 0 to 1
 * @param {number} params.radius - corner radius in pixels
 * @param {boolean} params.accentOutline - outline in the accent color
 * @returns {string}
 */
export function surfaceStyle(settings, {light, opacity, radius, accentOutline = false}) {
    const {background, showBorder} = themeColors(settings, light);
    let style = `background-color: rgba(${background.red}, ${background.green}, ` +
        `${background.blue}, ${opacity}); border-radius: ${radius}px;`;
    if (showBorder || accentOutline) {
        const {width, color} = highlightBorder(settings, light);
        style += ` border: ${width}px solid ${color};`;
    }
    return style;
}

/**
 * Paints the taskbar backgrounds so they can fade between a translucent and
 * a solid color depending on whether a maximized window is on the same
 * monitor (or windows tiled to fill it). The primary taskbar's background is
 * drawn on the panel box; secondary bars are added with addTarget().
 *
 * With the Zones style, each bar is split into rounded zones (Activities,
 * apps, clock) that carry the translucent color while the bar itself stays
 * clear. A maximized window brings back the single solid bar.
 *
 * The overview overwrites Main.panel's inline style when it opens and
 * closes, so the color lives on the panel box instead and the panel itself
 * is made transparent by the stylesheet.
 *
 * The colors follow GNOME's dark style: each has a dark and a light
 * setting, and in the light style the bars get the tideline-light class so
 * the stylesheet can turn text and icons dark.
 */
export class DynamicBackground {
    constructor(settings) {
        this._settings = settings;
        this._updateId = 0;
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interfaceSettings.connectObject('changed::color-scheme', () => {
            this._loadColors();
            this.update();
        }, this);
        this._loadColors();
        this._windows = new Set();
        this._inOverview = Main.overview.visible;
        this._zones = settings.get_boolean('zones');
        this._zoneGeometry = {
            radius: settings.get_int('zone-radius'),
            float: settings.get_int('zone-float'),
            gap: settings.get_int('zone-gap'),
            padding: settings.get_int('zone-padding'),
        };
        // bar actor -> {getMonitor, zones}
        this._targets = new Map();
        this.addTarget(Main.layoutManager.panelBox, null,
            [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox]);

        Main.panel.add_style_class_name('tideline-transparent');

        if (settings.get_boolean('dynamic-opacity')) {
            global.display.connectObject(
                'window-created', (_display, window) => this._trackWindow(window),
                'window-entered-monitor', () => this.update(),
                'window-left-monitor', () => this.update(),
                this);
            global.workspace_manager.connectObject(
                'active-workspace-changed', () => this.update(), this);

            for (const actor of global.get_window_actors())
                this._trackWindow(actor.meta_window);
        }

        // Track the overview ourselves: Main.overview.visible stays true
        // until the closing animation ends, and the bar should start fading
        // back as soon as it begins.
        Main.overview.connectObject(
            'showing', () => {
                this._inOverview = true;
                this.update();
            },
            'hiding', () => {
                this._inOverview = false;
                this.update();
            },
            this);

        this.update();
    }

    _loadColors() {
        // 'default' means no preference, which GNOME shows as light.
        this._light = this._interfaceSettings.get_string('color-scheme') !== 'prefer-dark';
        this._colors = themeColors(this._settings, this._light);
    }

    /**
     * @param {Clutter.Actor} actor - the whole bar
     * @param {number|null} monitorIndex - its monitor, or null for the primary
     * @param {Clutter.Actor[]} zones - the bar's zones, left to right
     */
    addTarget(actor, monitorIndex, zones = []) {
        const getMonitor = () => monitorIndex ?? Main.layoutManager.primaryIndex;
        if (!this._zones)
            zones = [];

        zones.forEach((zone, i) => {
            zone.add_style_class_name('tideline-zone');
            if (i === 0)
                zone.add_style_class_name('tideline-zone-start');
            if (i === zones.length - 1)
                zone.add_style_class_name('tideline-zone-end');
        });

        this._targets.set(actor, {getMonitor, zones});
        // The shell may destroy a bar itself, e.g. while shutting down.
        actor.connectObject('destroy', () => this._targets.delete(actor), this);
        this.update();
    }

    removeTarget(actor) {
        const target = this._targets.get(actor);
        if (target)
            this._clearZones(target.zones);
        actor.remove_style_class_name('tideline-light');
        actor.disconnectObject(this);
        this._targets.delete(actor);
    }

    _clearZones(zones) {
        for (const zone of zones) {
            zone.set_style(null);
            zone.remove_style_class_name('tideline-zone');
            zone.remove_style_class_name('tideline-zone-start');
            zone.remove_style_class_name('tideline-zone-end');
        }
    }

    _trackWindow(window) {
        if (this._windows.has(window))
            return;

        this._windows.add(window);
        window.connectObject(
            'notify::maximized-horizontally', () => this.update(),
            'notify::maximized-vertically', () => this.update(),
            'notify::minimized', () => this.update(),
            'workspace-changed', () => this.update(),
            // Tiled windows fill the screen without being maximized.
            'size-changed', () => this._queueUpdate(),
            'position-changed', () => this._queueUpdate(),
            'unmanaged', () => {
                window.disconnectObject(this);
                this._windows.delete(window);
                this.update();
            },
            this);
        this.update();
    }

    /**
     * Whether the monitor's work area is filled by windows: one maximized
     * window, or several (e.g. tiled side by side) that together leave no
     * gaps.
     *
     * @param {number} monitor - the monitor index
     * @returns {boolean}
     */
    _isCovered(monitor) {
        if (this._inOverview)
            return false;

        const workspace = global.workspace_manager.get_active_workspace();
        const windows = [...this._windows].filter(w =>
            w.get_window_type() === Meta.WindowType.NORMAL &&
            !w.minimized &&
            w.get_monitor() === monitor &&
            w.located_on_workspace(workspace));

        if (windows.some(w => w.is_maximized()))
            return true;
        if (windows.length < 2)
            return false;

        const area = workspace.get_work_area_for_monitor(monitor);
        const rects = windows.map(w => w.get_frame_rect());
        return this._rectsCover(area, rects);
    }

    _rectsCover(area, rects) {
        return gridCells(area, rects).every(cell =>
            cell.width <= COVER_TOLERANCE_PX || cell.height <= COVER_TOLERANCE_PX ||
            rects.some(r => contains(r, cell)));
    }

    _style(opacity) {
        const {red, green, blue} = this._colors.background;
        return `background-color: rgba(${red}, ${green}, ${blue}, ${opacity}); ` +
            `transition-duration: ${TRANSITION_MS}ms;`;
    }

    _borderStyle(visible) {
        // The width stays the same and only the color fades, so showing or
        // hiding the border never shifts the layout.
        const {border, borderOpacity, borderWidth} = this._colors;
        const alpha = visible ? borderOpacity : 0;
        return ` border: ${borderWidth}px solid rgba(${border.red}, ${border.green}, ` +
            `${border.blue}, ${alpha});`;
    }

    _zoneStyle(zone, opacity, showBorder) {
        // The shape comes from the Zones settings, so it is inline rather
        // than in the stylesheet; the outer zones also keep a gap to the
        // screen edges.
        const {radius, float, gap, padding} = this._zoneGeometry;
        const left = zone.has_style_class_name('tideline-zone-start') ? gap : 0;
        const right = zone.has_style_class_name('tideline-zone-end') ? gap : 0;
        return `${this._style(opacity)} border-radius: ${radius}px; ` +
            `margin: 0 ${right}px ${float}px ${left}px; padding: 0 ${padding}px;` +
            (this._colors.showBorder ? this._borderStyle(showBorder) : '');
    }

    // Moving or resizing a window fires many signals in a row; recompute
    // once they settle.
    _queueUpdate() {
        if (this._updateId)
            return;
        this._updateId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._updateId = 0;
            this.update();
            return GLib.SOURCE_REMOVE;
        });
    }

    /**
     * Recompute every background. Call it after zones change contents, e.g.
     * when the Activities button is shown or hidden.
     */
    update() {
        const dynamic = this._settings.get_boolean('dynamic-opacity');
        const translucent = this._settings.get_int('background-opacity') / 100;
        // In the overview everything may stay clear, so the overview gets
        // the spotlight.
        const clear = this._inOverview && this._settings.get_boolean('overview-transparent');
        // A clear bar sits on the overview's dark backdrop, so it keeps
        // light text even in the light style.
        const lightText = this._light && !clear;

        for (const [actor, {getMonitor, zones}] of this._targets) {
            let barOpacity = 0;
            let zoneOpacity = 0;
            // The border only shows in the normal state: not in the
            // overview, and not over a maximized window's solid bar.
            let showBorder = false;
            if (!clear && dynamic && this._isCovered(getMonitor())) {
                barOpacity = 1;
            } else if (!clear) {
                const opacity = dynamic ? translucent : 1;
                if (zones.length > 0)
                    zoneOpacity = opacity;
                else
                    barOpacity = opacity;
                showBorder = true;
            }

            // In Zones mode the bar itself never gets a border, so it needs
            // no border width at all.
            const barBorder = this._colors.showBorder && zones.length === 0
                ? this._borderStyle(showBorder) : '';
            actor.set_style(this._style(barOpacity) + barBorder);
            if (lightText)
                actor.add_style_class_name('tideline-light');
            else
                actor.remove_style_class_name('tideline-light');
            for (const zone of zones) {
                // An empty zone (e.g. no Activities button) gets no pill.
                const empty = !zone.get_children().some(child => child.visible);
                zone.set_style(this._zoneStyle(zone, empty ? 0 : zoneOpacity,
                    showBorder && !empty));
            }
        }
    }

    destroy() {
        if (this._updateId) {
            GLib.source_remove(this._updateId);
            this._updateId = 0;
        }
        for (const window of this._windows)
            window.disconnectObject(this);
        this._windows.clear();
        global.display.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);
        this._interfaceSettings.disconnectObject(this);
        this._interfaceSettings = null;
        Main.overview.disconnectObject(this);

        for (const [actor, {zones}] of this._targets) {
            actor.disconnectObject(this);
            actor.set_style(null);
            actor.remove_style_class_name('tideline-light');
            this._clearZones(zones);
        }
        this._targets.clear();
        Main.panel.remove_style_class_name('tideline-transparent');
    }
}

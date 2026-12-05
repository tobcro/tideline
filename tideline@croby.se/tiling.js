import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {surfaceStyle} from './background.js';
import {LAYOUTS, LayoutPicker, slotRect} from './layoutPicker.js';
import {TilingPopup} from './tilingPopup.js';

// Tiling, modelled on Ubuntu's Tiling Assistant (GPL-2.0-or-later, by
// Leleat): drag a window to an edge or corner, or use Super + arrows and the
// numpad, to snap it to a half or a quarter; fill the space left with the
// Tiling Popup; tiled windows raise and resize together.

const TILING_ASSISTANTS = [
    'tiling-assistant@ubuntu.com',
    'tiling-assistant@leleat-on-github',
];

// How close to a work area edge the pointer must be to snap there.
const EDGE_AREA = 15;
// Windows grabbed by the titlebar sit at the top edge; within this many
// pixels of the pointer, count that as being at the top.
const TITLEBAR_GRAB = 50;
// A window dragged this close to the bottom counts as being there.
const BOTTOM_WINDOW_AREA = 75;
// Holding a window at the top edge switches from maximize to the top half.
const HOLD_TOP_MS = 600;
// A tiled window gets its old size back once dragged this far.
const UNTILE_DISTANCE = 10;
const DRAG_POLL_MS = 16;
const PREVIEW_ANIMATION_TIME = 150;
// Dragging a window this close to the top, near the middle, brings up the
// layout picker; it goes away once the pointer leaves it by this margin.
const PICKER_TRIGGER_HEIGHT = 120;
const PICKER_TRIGGER_WIDTH = 600;
const PICKER_MARGIN = 60;
// A free area smaller than this is not worth offering windows for.
const MIN_FREE_SIZE = 100;

// GNOME's own tiling, switched off while Tideline tiles. The originals are
// kept in the tiling-overridden setting so they come back even after a crash.
const OVERRIDES = [
    ['org.gnome.mutter', 'edge-tiling', new GLib.Variant('b', false)],
    ['org.gnome.mutter.keybindings', 'toggle-tiled-left', new GLib.Variant('as', [])],
    ['org.gnome.mutter.keybindings', 'toggle-tiled-right', new GLib.Variant('as', [])],
    ['org.gnome.desktop.wm.keybindings', 'maximize', new GLib.Variant('as', [])],
    ['org.gnome.desktop.wm.keybindings', 'unmaximize', new GLib.Variant('as', [])],
];

const KEYBINDINGS = {
    'tiling-left-half': 'left',
    'tiling-right-half': 'right',
    'tiling-top-half': 'top',
    'tiling-bottom-half': 'bottom',
    'tiling-topleft-quarter': 'topleft',
    'tiling-topright-quarter': 'topright',
    'tiling-bottomleft-quarter': 'bottomleft',
    'tiling-bottomright-quarter': 'bottomright',
    'tiling-maximize': 'maximize',
    'tiling-restore': 'restore',
};

// Kept at module level so tiles survive the extension being disabled and
// enabled again, as happens around the lock screen.
// window -> {rect: tile without gaps, untiled: frame before tiling}
const tiles = new Map();
// window -> array of windows tiled together (shared between them)
const groups = new Map();

const rect = ({x, y, width, height}) => ({x, y, width, height});
const right = r => r.x + r.width;
const bottom = r => r.y + r.height;
const sameRect = (a, b) => a && b &&
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const intersects = (a, b) =>
    a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

/**
 * Whether Ubuntu's Tiling Assistant is on or about to be. During startup it
 * may not have loaded yet, so its place in the enabled list counts too.
 *
 * @returns {boolean}
 */
export function tilingAssistantWanted() {
    const manager = Main.extensionManager;
    const wanted = manager._getEnabledExtensions?.() ?? [];
    return TILING_ASSISTANTS.some(uuid => {
        const extension = manager.lookup(uuid);
        // GNOME announces DEACTIVATING before calling disable(), which then
        // puts back GNOME's tiling; take over only once that has happened.
        if (extension) {
            return extension.enabled ||
                extension.state === ExtensionState.ACTIVE ||
                extension.state === ExtensionState.DEACTIVATING;
        }
        return Main.layoutManager._startingUp && wanted.includes(uuid);
    });
}

export class TilingManager {
    constructor(settings) {
        this._settings = settings;
        this._interfaceSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._active = false;
        this._drag = null;
        this._resize = null;
        this._preview = null;
        this._popup = null;
        this._picker = null;
        this._raising = false;

        Main.extensionManager.connectObject('extension-state-changed',
            () => this._sync(), this);
        settings.connectObject('changed::tiling', () => this._sync(), this);
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete',
                () => this._sync(), this);
        }
        this._sync();
    }

    _sync() {
        const active = this._settings.get_boolean('tiling') && !tilingAssistantWanted();
        if (active === this._active) {
            // Overrides left behind by a crash while Tiling Assistant was off.
            if (!active)
                this._restoreOverrides();
            return;
        }

        this._active = active;
        if (active)
            this._activate();
        else
            this._deactivate();
    }

    _activate() {
        this._applyOverrides();

        for (const [name, action] of Object.entries(KEYBINDINGS)) {
            Main.wm.addKeybinding(name, this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL,
                () => this._onKeybinding(action));
        }

        global.display.connectObject(
            'grab-op-begin', (_display, window, op) => this._onGrabBegin(window, op),
            'grab-op-end', (_display, window, op) => this._onGrabEnd(window, op),
            this);

        // Pick up tiles from before a lock screen or settings change.
        for (const window of [...tiles.keys()]) {
            if (window.get_compositor_private())
                this._trackWindow(window);
            else
                this._forget(window);
        }
    }

    _deactivate() {
        global.display.disconnectObject(this);
        for (const name of Object.keys(KEYBINDINGS))
            Main.wm.removeKeybinding(name);

        this._endDrag();
        this._endResize();
        this._closePicker();
        this._popup?.close();
        this._popup = null;
        this._preview?.destroy();
        this._preview = null;

        for (const window of tiles.keys())
            window.disconnectObject(this);

        this._restoreOverrides();
    }

    destroy() {
        Main.extensionManager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        if (this._active)
            this._deactivate();
        this._active = false;
        this._interfaceSettings = null;
    }

    // GNOME's own tiling settings

    _applyOverrides() {
        const record = this._settings.get_value('tiling-overridden').deepUnpack();
        const fresh = Object.keys(record).length === 0;

        for (const [schemaId, key, value] of OVERRIDES) {
            const settings = this._schemaSettings(schemaId, key);
            if (!settings)
                continue;
            if (fresh) {
                // Remember only values the user set, so defaults stay defaults.
                record[`${schemaId}/${key}`] =
                    new GLib.Variant('mv', settings.get_user_value(key));
            }
            settings.set_value(key, value);
        }

        if (fresh)
            this._settings.set_value('tiling-overridden', new GLib.Variant('a{sv}', record));
    }

    _restoreOverrides() {
        const record = this._settings.get_value('tiling-overridden').deepUnpack();
        if (Object.keys(record).length === 0)
            return;

        for (const [id, variant] of Object.entries(record)) {
            const slash = id.lastIndexOf('/');
            const [schemaId, key] = [id.slice(0, slash), id.slice(slash + 1)];
            const settings = this._schemaSettings(schemaId, key);
            if (!settings)
                continue;
            const original = variant.get_maybe();
            if (original)
                settings.set_value(key, original);
            else
                settings.reset(key);
        }
        this._settings.set_value('tiling-overridden', new GLib.Variant('a{sv}', {}));
    }

    _schemaSettings(schemaId, key) {
        const schema = Gio.SettingsSchemaSource.get_default().lookup(schemaId, true);
        if (!schema?.has_key(key))
            return null;
        return new Gio.Settings({schema_id: schemaId});
    }

    // Geometry

    _gap() {
        return this._settings.get_int('zone-gap');
    }

    _workArea(monitor) {
        return rect(global.workspace_manager.get_active_workspace()
            .get_work_area_for_monitor(monitor));
    }

    _tileRect(kind, wa) {
        const halfW = Math.round(wa.width / 2);
        const halfH = Math.round(wa.height / 2);
        const left = {x: wa.x, width: halfW};
        const rightCol = {x: wa.x + halfW, width: wa.width - halfW};
        const top = {y: wa.y, height: halfH};
        const bottomRow = {y: wa.y + halfH, height: wa.height - halfH};
        const full = {x: wa.x, y: wa.y, width: wa.width, height: wa.height};

        switch (kind) {
        case 'left': return {...full, ...left};
        case 'right': return {...full, ...rightCol};
        case 'top': return {...full, ...top};
        case 'bottom': return {...full, ...bottomRow};
        case 'topleft': return {...left, ...top};
        case 'topright': return {...rightCol, ...top};
        case 'bottomleft': return {...left, ...bottomRow};
        case 'bottomright': return {...rightCol, ...bottomRow};
        default: return full;
        }
    }

    // A tile is laid out without gaps so neighbours share exact edges; the
    // gap goes on when it is applied: a full gap at the work area's edges
    // and half a gap on each side between windows.
    _withGaps(r, wa) {
        const g = this._gap();
        const x1 = r.x + (r.x === wa.x ? g : Math.floor(g / 2));
        const y1 = r.y + (r.y === wa.y ? g : Math.floor(g / 2));
        const x2 = right(r) - (right(r) === right(wa) ? g : Math.ceil(g / 2));
        const y2 = bottom(r) - (bottom(r) === bottom(wa) ? g : Math.ceil(g / 2));
        return {x: x1, y: y1, width: Math.max(x2 - x1, 1), height: Math.max(y2 - y1, 1)};
    }

    // The tile a frame stands for, given the tile it started out as.
    _withoutGaps(frame, ref, wa) {
        const g = this._gap();
        const x1 = frame.x - (ref.x === wa.x ? g : Math.floor(g / 2));
        const y1 = frame.y - (ref.y === wa.y ? g : Math.floor(g / 2));
        const x2 = right(frame) + (right(ref) === right(wa) ? g : Math.ceil(g / 2));
        const y2 = bottom(frame) + (bottom(ref) === bottom(wa) ? g : Math.ceil(g / 2));
        return {x: x1, y: y1, width: x2 - x1, height: y2 - y1};
    }

    // Tiling and untiling

    _tileable(window) {
        return window &&
            window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.is_skip_taskbar() &&
            window.allows_move() &&
            // Maximized windows count as not resizable until restored.
            (window.allows_resize() || window.is_maximized());
    }

    isTiled(window) {
        return tiles.has(window);
    }

    tile(window, tileRect, {popup = true, slots = null} = {}) {
        if (!this._tileable(window))
            return;

        const monitor = window.get_monitor();
        const wa = this._workArea(monitor);
        const state = tiles.get(window) ?? {};

        if (window.is_maximized()) {
            window.unmaximize();
        } else if (!state.untiled) {
            state.untiled = rect(window.get_frame_rect());
        }
        if (window.is_fullscreen())
            window.unmake_fullscreen();
        // A window tiled straight from maximized gets a sensible size back.
        state.untiled ??= this._defaultUntiled(wa);
        state.rect = {...tileRect};
        tiles.set(window, state);

        this._leaveGroup(window);
        window.unminimize();
        window.raise();

        const {x, y, width, height} = this._withGaps(tileRect, wa);
        // Move first: some apps only resize, not move, in one request.
        window.move_frame(true, x, y);
        window.move_resize_frame(true, x, y, width, height);

        this._trackWindow(window);
        this._buildGroup(window);

        if (popup && this._settings.get_boolean('tiling-popup'))
            this._openPopup(window, slots);
    }

    _defaultUntiled(wa) {
        const width = Math.round(wa.width * 2 / 3);
        const height = Math.round(wa.height * 2 / 3);
        return {
            x: wa.x + Math.round((wa.width - width) / 2),
            y: wa.y + Math.round((wa.height - height) / 2),
            width,
            height,
        };
    }

    untile(window, {keepPointer = false} = {}) {
        const state = tiles.get(window);
        if (!state)
            return;

        this._forget(window);
        const {untiled} = state;
        if (keepPointer) {
            // Keep the grabbed spot of the titlebar under the pointer.
            const frame = window.get_frame_rect();
            const [px] = global.get_pointer();
            const x = Math.round(px - (px - frame.x) * untiled.width / Math.max(frame.width, 1));
            window.move_resize_frame(true, x, frame.y, untiled.width, untiled.height);
        } else {
            window.move_resize_frame(true, untiled.x, untiled.y, untiled.width, untiled.height);
        }
    }

    _trackWindow(window) {
        window.disconnectObject(this);
        window.connectObject(
            'unmanaged', () => this._forget(window),
            'workspace-changed', () => this._leaveGroup(window),
            'raised', () => this._onRaised(window),
            this);
    }

    _forget(window) {
        window.disconnectObject(this);
        this._leaveGroup(window);
        tiles.delete(window);
    }

    // Tile groups

    /**
     * Group a freshly tiled window with the tiled windows it sits beside:
     * those on the same monitor and workspace, from the top of the stack
     * down, that don't overlap a window already in the group.
     *
     * @param {Meta.Window} window
     */
    _buildGroup(window) {
        const workspace = window.get_workspace();
        const monitor = window.get_monitor();
        const stack = global.display.sort_windows_by_stacking(
            workspace?.list_windows() ?? []).reverse();

        const group = [window];
        const taken = [tiles.get(window).rect];
        for (const other of stack) {
            const state = tiles.get(other);
            if (other === window || !state || other.minimized ||
                other.get_monitor() !== monitor)
                continue;
            if (taken.some(r => intersects(r, state.rect)))
                continue;
            group.push(other);
            taken.push(state.rect);
        }

        for (const member of group) {
            this._leaveGroup(member);
            groups.set(member, group);
        }
    }

    _leaveGroup(window) {
        const group = groups.get(window);
        if (!group)
            return;
        group.splice(group.indexOf(window), 1);
        groups.delete(window);
    }

    _onRaised(window) {
        if (this._raising || !this._settings.get_boolean('tiling-groups'))
            return;
        const group = groups.get(window);
        if (!group || group.length < 2)
            return;

        // Bring the others forward too, then the raised one back on top.
        this._raising = true;
        for (const other of group) {
            if (other !== window && !other.minimized)
                other.raise();
        }
        window.raise();
        this._raising = false;
    }

    // Keyboard

    _onKeybinding(action) {
        const window = global.display.focus_window;
        if (!this._tileable(window))
            return;

        if (action === 'maximize') {
            if (window.is_maximized()) {
                window.unmaximize();
            } else {
                // GNOME restores a maximized window to where it was, so a
                // tiled window comes back tiled.
                window.maximize();
            }
            return;
        }

        if (action === 'restore') {
            if (window.is_maximized())
                window.unmaximize();
            else if (tiles.has(window))
                this.untile(window);
            return;
        }

        const tileRect = this._tileRect(action, this._workArea(window.get_monitor()));
        // The same shortcut again puts the window back.
        if (sameRect(tiles.get(window)?.rect, tileRect) && !window.is_maximized())
            this.untile(window);
        else
            this.tile(window, tileRect);
    }

    // Dragging

    _isMove(op) {
        return op === Meta.GrabOp.MOVING || op === Meta.GrabOp.MOVING_UNCONSTRAINED;
    }

    _isResize(op) {
        return op !== Meta.GrabOp.NONE && !this._isMove(op) &&
            op !== Meta.GrabOp.KEYBOARD_MOVING && op !== Meta.GrabOp.WINDOW_BASE;
    }

    _onGrabBegin(window, op) {
        if (!this._tileable(window))
            return;

        if (this._isMove(op))
            this._beginDrag(window);
        else if (this._isResize(op) && tiles.has(window))
            this._beginResize(window);
    }

    _onGrabEnd(window, op) {
        if (this._drag?.window === window && this._isMove(op))
            this._finishDrag();
        else if (this._resize?.window === window)
            this._finishResize();
    }

    _beginDrag(window) {
        this._endDrag();
        const [x, y] = global.get_pointer();
        this._drag = {
            window,
            start: {x, y},
            untilePending: tiles.has(window),
            kind: null,
            tileRect: null,
            monitor: global.display.get_current_monitor(),
            holdId: 0,
        };
        this._drag.pollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DRAG_POLL_MS, () => {
            this._onDragTick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _endDrag() {
        if (!this._drag)
            return;
        GLib.source_remove(this._drag.pollId);
        if (this._drag.holdId)
            GLib.source_remove(this._drag.holdId);
        this._drag = null;
        this._hidePreview();
        this._closePicker();
    }

    _onDragTick() {
        const drag = this._drag;
        const window = drag.window;
        const [px, py] = global.get_pointer();

        if (drag.untilePending) {
            if (Math.hypot(px - drag.start.x, py - drag.start.y) < UNTILE_DISTANCE)
                return;
            drag.untilePending = false;
            this.untile(window, {keepPointer: true});
        }

        const monitor = global.display.get_current_monitor();
        const wa = this._workArea(monitor);
        const frame = window.get_frame_rect();

        const atLeft = px <= wa.x + EDGE_AREA;
        const atRight = px >= right(wa) - EDGE_AREA;
        const atTop = py <= wa.y + EDGE_AREA;
        const atBottom = py >= bottom(wa) - EDGE_AREA;
        // The titlebar stops at the top of the work area, while the pointer
        // may stay a little lower, so also go by where the window is.
        const windowAtTop = py - frame.y < TITLEBAR_GRAB && frame.y <= wa.y;
        const windowAtBottom = frame.y >= bottom(wa) - BOTTOM_WINDOW_AREA;

        let kind = null;
        if (atLeft && (atTop || windowAtTop))
            kind = 'topleft';
        else if (atRight && (atTop || windowAtTop))
            kind = 'topright';
        else if (atLeft && (atBottom || windowAtBottom))
            kind = 'bottomleft';
        else if (atRight && (atBottom || windowAtBottom))
            kind = 'bottomright';
        else if (atTop)
            kind = drag.kind === 'top' ? 'top' : 'maximize';
        else if (atBottom)
            kind = 'bottom';
        else if (atLeft)
            kind = 'left';
        else if (atRight)
            kind = 'right';

        const slot = this._settings.get_boolean('tiling-layouts')
            ? this._updatePicker(monitor, wa, px, py) : null;
        if (slot)
            kind = `layout-${slot.layoutIndex}-${slot.slotIndex}`;

        if (kind === drag.kind && monitor === drag.monitor)
            return;

        drag.kind = kind;
        drag.monitor = monitor;
        if (drag.holdId) {
            GLib.source_remove(drag.holdId);
            drag.holdId = 0;
        }

        if (!kind) {
            drag.tileRect = null;
            this._hidePreview();
            return;
        }

        drag.layout = slot;
        const maximize = kind === 'maximize';
        if (slot)
            drag.tileRect = slotRect(LAYOUTS[slot.layoutIndex][slot.slotIndex], wa);
        else
            drag.tileRect = maximize ? wa : this._tileRect(kind, wa);
        this._showPreview(window, maximize ? wa : this._withGaps(drag.tileRect, wa));

        // Holding at the top edge switches from maximize to the top half.
        if (kind === 'maximize') {
            drag.holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_TOP_MS, () => {
                drag.holdId = 0;
                if (this._drag !== drag || drag.kind !== 'maximize')
                    return GLib.SOURCE_REMOVE;
                drag.kind = 'top';
                drag.tileRect = this._tileRect('top', wa);
                this._showPreview(window, this._withGaps(drag.tileRect, wa));
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    _finishDrag() {
        const {window, kind, tileRect, monitor, layout} = this._drag;
        this._endDrag();
        if (!kind)
            return;

        if (window.get_monitor() !== monitor)
            window.move_to_monitor(monitor);

        if (kind === 'maximize') {
            window.maximize();
        } else if (layout) {
            // Offer windows for the layout's other slots next.
            const wa = this._workArea(monitor);
            const slots = LAYOUTS[layout.layoutIndex]
                .filter((_slot, i) => i !== layout.slotIndex)
                .map(s => slotRect(s, wa));
            this.tile(window, tileRect, {slots});
        } else {
            this.tile(window, tileRect);
        }
    }

    // Layout picker

    /**
     * Shows or hides the layout picker for the pointer and returns the slot
     * under it, if any.
     *
     * @param {number} monitor
     * @param {object} wa
     * @param {number} px
     * @param {number} py
     * @returns {object|null}
     */
    _updatePicker(monitor, wa, px, py) {
        if (this._picker && this._pickerMonitor !== monitor)
            this._closePicker();

        if (!this._picker) {
            const nearTop = py <= wa.y + PICKER_TRIGGER_HEIGHT;
            const nearMiddle = Math.abs(px - (wa.x + wa.width / 2)) <= PICKER_TRIGGER_WIDTH / 2;
            if (!nearTop || !nearMiddle)
                return null;
            this._picker = new LayoutPicker({
                wa,
                top: this._gap(),
                height: this._settings.get_int('panel-height'),
                radius: this._settings.get_int('zone-radius'),
                light: this._interfaceSettings.get_string('color-scheme') !== 'prefer-dark',
                style: this._surfaceStyle(this._barOpacity(), false),
            });
            this._pickerMonitor = monitor;
        } else if (!this._picker.isNear(px, py, PICKER_MARGIN)) {
            this._closePicker();
            return null;
        }
        return this._picker.pick(px, py);
    }

    _closePicker() {
        this._picker?.close();
        this._picker = null;
    }

    // Snap preview

    _showPreview(window, target) {
        const actor = window.get_compositor_private();
        if (!actor)
            return;

        if (!this._preview) {
            this._preview = new St.Widget({style_class: 'tideline-tile-preview'});
            global.window_group.add_child(this._preview);
        }
        const preview = this._preview;
        preview.set_style(this._surfaceStyle(this._previewOpacity(), true));
        if (preview.get_parent() === global.window_group)
            global.window_group.set_child_below_sibling(preview, actor);

        if (!preview.visible || preview.opacity === 0) {
            // Grow out of the window itself, like GNOME's own preview.
            const frame = window.get_frame_rect();
            preview.set_position(frame.x, frame.y);
            preview.set_size(frame.width, frame.height);
            preview.opacity = 0;
            preview.show();
        }

        preview.remove_all_transitions();
        preview.ease({
            x: target.x,
            y: target.y,
            width: target.width,
            height: target.height,
            opacity: 255,
            duration: PREVIEW_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _hidePreview() {
        const preview = this._preview;
        if (!preview?.visible)
            return;
        preview.remove_all_transitions();
        preview.ease({
            opacity: 0,
            duration: PREVIEW_ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => preview.hide(),
        });
    }

    // The translucency setting decides how much of the background colour
    // shows; previews stay see-through either way so windows below show.
    _previewOpacity() {
        const opacity = this._settings.get_int('background-opacity') / 100;
        return Math.min(Math.max(opacity, 0.3), 0.8);
    }

    // The layout picker and the window list look like the taskbar itself:
    // as translucent as it is over the desktop.
    _barOpacity() {
        if (!this._settings.get_boolean('dynamic-opacity'))
            return 1;
        return this._settings.get_int('background-opacity') / 100;
    }

    _surfaceStyle(opacity, accentOutline) {
        const light = this._interfaceSettings.get_string('color-scheme') !== 'prefer-dark';
        return surfaceStyle(this._settings, {
            light,
            opacity,
            radius: this._settings.get_int('zone-radius'),
            accentOutline,
        });
    }

    // Resizing together

    _beginResize(window) {
        this._endResize();
        const wa = this._workArea(window.get_monitor());
        const group = (groups.get(window) ?? [window]).filter(w => tiles.has(w));
        this._resize = {
            window,
            wa,
            start: new Map(group.map(w => [w, {...tiles.get(w).rect}])),
            idleId: 0,
        };
        window.connectObject('size-changed', () => this._queueResizeTick(), this._resize);
    }

    _queueResizeTick() {
        const resize = this._resize;
        if (!resize || resize.idleId)
            return;
        resize.idleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            resize.idleId = 0;
            this._onResizeTick();
            return GLib.SOURCE_REMOVE;
        });
    }

    _onResizeTick() {
        const {window, wa, start} = this._resize;
        const from = start.get(window);
        const to = this._withoutGaps(window.get_frame_rect(), from, wa);
        tiles.get(window).rect = to;

        const edges = [
            ['x', from.x, to.x],
            ['x2', right(from), right(to)],
            ['y', from.y, to.y],
            ['y2', bottom(from), bottom(to)],
        ].filter(([edge, before, after]) => before !== after &&
            // Pulling a window off the screen edge leaves the others there.
            before !== (edge[0] === 'x' ? wa.x : wa.y) &&
            before !== (edge[0] === 'x' ? right(wa) : bottom(wa)));
        if (edges.length === 0)
            return;

        for (const [other, rect0] of start) {
            if (other === window)
                continue;
            const r = {x1: rect0.x, x2: right(rect0), y1: rect0.y, y2: bottom(rect0)};
            for (const [edge, before, after] of edges) {
                const axis = edge[0];
                // A neighbour across the moved edge, or one lined up with it
                // on the same side, follows it.
                for (const side of ['1', '2']) {
                    if (r[`${axis}${side}`] === before)
                        r[`${axis}${side}`] = after;
                }
            }
            const next = {x: r.x1, y: r.y1, width: r.x2 - r.x1, height: r.y2 - r.y1};
            if (next.width < 1 || next.height < 1 || sameRect(next, tiles.get(other).rect))
                continue;
            tiles.get(other).rect = next;
            const {x, y, width, height} = this._withGaps(next, wa);
            other.move_resize_frame(true, x, y, width, height);
        }
    }

    _finishResize() {
        if (this._resize)
            this._onResizeTick();
        this._endResize();
    }

    _endResize() {
        if (!this._resize)
            return;
        if (this._resize.idleId)
            GLib.source_remove(this._resize.idleId);
        this._resize.window.disconnectObject(this._resize);
        this._resize = null;
    }

    // Tiling Popup

    /**
     * The single rectangle of the work area that the window's tile group
     * leaves free, if there is exactly one.
     *
     * @param {Meta.Window} window
     * @returns {object|null}
     */
    _freeRect(window) {
        const wa = this._workArea(window.get_monitor());
        const group = (groups.get(window) ?? [window]).filter(w => tiles.has(w));
        const rects = group.map(w => tiles.get(w).rect);

        // Split the work area along every tile edge; each cell is then either
        // inside a tile or free.
        const xs = [...new Set([wa.x, right(wa), ...rects.flatMap(r => [r.x, right(r)])])]
            .filter(v => v >= wa.x && v <= right(wa)).sort((a, b) => a - b);
        const ys = [...new Set([wa.y, bottom(wa), ...rects.flatMap(r => [r.y, bottom(r)])])]
            .filter(v => v >= wa.y && v <= bottom(wa)).sort((a, b) => a - b);

        const free = [];
        for (let i = 0; i < xs.length - 1; i++) {
            for (let j = 0; j < ys.length - 1; j++) {
                const cell = {x: xs[i], y: ys[j], width: xs[i + 1] - xs[i], height: ys[j + 1] - ys[j]};
                if (!rects.some(r => intersects(r, cell)))
                    free.push(cell);
            }
        }
        if (free.length === 0)
            return null;

        const box = {
            x: Math.min(...free.map(c => c.x)),
            y: Math.min(...free.map(c => c.y)),
        };
        box.width = Math.max(...free.map(c => right(c))) - box.x;
        box.height = Math.max(...free.map(c => bottom(c))) - box.y;
        // Only offer it when the free cells make up exactly that rectangle.
        const area = free.reduce((sum, c) => sum + c.width * c.height, 0);
        if (area !== box.width * box.height ||
            box.width < MIN_FREE_SIZE || box.height < MIN_FREE_SIZE)
            return null;
        return box;
    }

    _openPopup(window, slots = null) {
        // After a layout from the picker, fill its open slots one by one;
        // otherwise offer the one free area the tiles leave, if any.
        let freeRect, rest = [];
        if (slots) {
            const taken = (groups.get(window) ?? [window])
                .filter(w => tiles.has(w))
                .map(w => tiles.get(w).rect);
            [freeRect, ...rest] = slots.filter(slot => !taken.some(r => intersects(r, slot)));
        } else {
            freeRect = this._freeRect(window);
        }
        if (!freeRect)
            return;

        const group = groups.get(window) ?? [window];
        const workspace = global.workspace_manager.get_active_workspace();
        const candidates = global.display.get_tab_list(Meta.TabList.NORMAL, workspace)
            .filter(w => !group.includes(w) && this._tileable(w));
        if (candidates.length === 0)
            return;

        const wa = this._workArea(window.get_monitor());
        const light = this._interfaceSettings.get_string('color-scheme') !== 'prefer-dark';
        this._popup?.close();
        this._popup = new TilingPopup({
            windows: candidates,
            area: this._withGaps(freeRect, wa),
            light,
            areaStyle: this._surfaceStyle(this._previewOpacity(), true),
            boxStyle: this._surfaceStyle(this._barOpacity(), false),
            radius: this._settings.get_int('zone-radius'),
            onPick: picked => {
                this._popup = null;
                Main.activateWindow(picked);
                if (picked.get_monitor() !== window.get_monitor())
                    picked.move_to_monitor(window.get_monitor());
                this.tile(picked, freeRect, {slots: slots && rest});
            },
            onCancel: () => {
                this._popup = null;
            },
        });
        if (!this._popup.open())
            this._popup = null;
    }
}

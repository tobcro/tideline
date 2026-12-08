import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// Each layout is a list of slots as fractions of the work area:
// [x, y, width, height].
export const LAYOUTS = [
    [[0, 0, 1 / 2, 1], [1 / 2, 0, 1 / 2, 1]],
    [[0, 0, 2 / 3, 1], [2 / 3, 0, 1 / 3, 1]],
    [[0, 0, 1 / 3, 1], [1 / 3, 0, 1 / 3, 1], [2 / 3, 0, 1 / 3, 1]],
    [[0, 0, 1, 1]],
    [[0, 0, 1 / 2, 1], [1 / 2, 0, 1 / 2, 1 / 2], [1 / 2, 1 / 2, 1 / 2, 1 / 2]],
    [
        [0, 0, 1 / 2, 1 / 2], [1 / 2, 0, 1 / 2, 1 / 2],
        [0, 1 / 2, 1 / 2, 1 / 2], [1 / 2, 1 / 2, 1 / 2, 1 / 2],
    ],
    [[0, 0, 1 / 4, 1], [1 / 4, 0, 1 / 2, 1], [3 / 4, 0, 1 / 4, 1]],
];

// Space above and below the layouts; the picker is as tall as the taskbar.
const VERTICAL_PADDING = 8;
const SLOT_SPACING = 3;
const ANIMATION_TIME = 150;
// The picker slides down this far as it appears, and back up as it goes.
const SLIDE_DISTANCE = 12;
// Smallest height of a layout picture.
const MIN_LAYOUT_HEIGHT = 16;

/**
 * The slot of a layout in work area pixels, without gaps. Slots next to each
 * other share their edges exactly, so they tile and resize together.
 *
 * @param {number[]} slot
 * @param {object} wa
 * @returns {object}
 */
export function slotRect([fx, fy, fw, fh], wa) {
    const x1 = wa.x + Math.round(fx * wa.width);
    const y1 = wa.y + Math.round(fy * wa.height);
    const x2 = wa.x + Math.round((fx + fw) * wa.width);
    const y2 = wa.y + Math.round((fy + fh) * wa.height);
    return {x: x1, y: y1, width: x2 - x1, height: y2 - y1};
}

/**
 * Small pictures of window layouts, shown at the top of the screen while a
 * window is dragged, like Snap Layouts on Windows. The window manager holds
 * the pointer during a drag, so the picker finds the slot under the pointer
 * itself instead of relying on hover.
 */
export const LayoutPicker = GObject.registerClass(
class LayoutPicker extends St.BoxLayout {
    _init({wa, top, height, radius, light, style}) {
        // Keep the outer layouts clear of the rounded ends.
        const sidePadding = VERTICAL_PADDING + Math.round(radius / 2);
        super._init({
            style_class: 'tideline-layout-picker',
            style: `${style} padding: ${VERTICAL_PADDING}px ${sidePadding}px;`,
            height,
            opacity: 0,
        });
        if (light)
            this.add_style_class_name('tideline-light');

        const layoutHeight = Math.max(height - 2 * VERTICAL_PADDING, MIN_LAYOUT_HEIGHT);
        const layoutWidth = Math.round(layoutHeight * wa.width / wa.height);
        this._slots = [];
        for (const [layoutIndex, layout] of LAYOUTS.entries()) {
            const box = new St.Widget({
                style_class: 'tideline-layout',
                width: layoutWidth,
                height: layoutHeight,
            });
            for (const [slotIndex, slot] of layout.entries()) {
                const [fx, fy, fw, fh] = slot;
                // Half the spacing on each inner side keeps the gaps even.
                const inset = edge => (edge === 0 || edge === 1 ? 0 : SLOT_SPACING / 2);
                const x1 = Math.round(fx * layoutWidth + inset(fx));
                const y1 = Math.round(fy * layoutHeight + inset(fy));
                const x2 = Math.round((fx + fw) * layoutWidth - inset(fx + fw));
                const y2 = Math.round((fy + fh) * layoutHeight - inset(fy + fh));
                const actor = new St.Widget({
                    style_class: 'tideline-layout-slot',
                    x: x1,
                    y: y1,
                    width: x2 - x1,
                    height: y2 - y1,
                });
                box.add_child(actor);
                this._slots.push({actor, layoutIndex, slotIndex});
            }
            this.add_child(box);
        }

        this._highlighted = null;
        Main.layoutManager.uiGroup.add_child(this);

        // Center it near the top of the work area once its size is known.
        const [, width] = this.get_preferred_width(-1);
        this.set_position(Math.round(wa.x + (wa.width - width) / 2), wa.y + top);
        this.translation_y = -SLIDE_DISTANCE;
        this.ease({
            opacity: 255,
            translation_y: 0,
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    /**
     * Whether the pointer is over the picker or close below it.
     *
     * @param {number} x
     * @param {number} y
     * @param {number} margin
     * @returns {boolean}
     */
    isNear(x, y, margin) {
        const [px, py] = this.get_transformed_position();
        const [width, height] = this.get_transformed_size();
        return x >= px - margin && x < px + width + margin &&
            y < py + height + margin;
    }

    /**
     * Highlights the slot under the pointer and returns which it is.
     *
     * @param {number} x
     * @param {number} y
     * @returns {{layoutIndex: number, slotIndex: number}|null}
     */
    pick(x, y) {
        const hit = this._slots.find(({actor}) => {
            const [ax, ay] = actor.get_transformed_position();
            const [width, height] = actor.get_transformed_size();
            return x >= ax && x < ax + width && y >= ay && y < ay + height;
        }) ?? null;

        if (hit !== this._highlighted) {
            this._highlighted?.actor.remove_style_pseudo_class('selected');
            hit?.actor.add_style_pseudo_class('selected');
            this._highlighted = hit;
        }
        return hit && {layoutIndex: hit.layoutIndex, slotIndex: hit.slotIndex};
    }

    close() {
        this.remove_all_transitions();
        this.ease({
            opacity: 0,
            translation_y: -SLIDE_DISTANCE,
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this.destroy(),
        });
    }
});

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SHOW_DELAY_MS = 300;
const ANIMATION_TIME = 150;
// Space between a tooltip and the button it belongs to.
const GAP = 8;

/**
 * Small tooltip shown above a button in the bar while it is hovered.
 */
export class HoverLabel {
    constructor(actor, text, shouldShow = () => true) {
        this._actor = actor;
        this._shouldShow = shouldShow;
        this._timeoutId = 0;

        this._label = new St.Label({
            style_class: 'dash-label tideline-label',
            text,
            opacity: 0,
        });
        this._label.hide();
        Main.layoutManager.uiGroup.add_child(this._label);

        actor.connectObject('notify::hover', () => this._sync(), this);
    }

    setText(text) {
        this._label.text = text;
    }

    _sync() {
        this._clearTimeout();
        if (this._actor.hover && this._shouldShow()) {
            this._timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT,
                SHOW_DELAY_MS, () => {
                    this._timeoutId = 0;
                    this.show();
                    return GLib.SOURCE_REMOVE;
                });
        } else {
            this.hide();
        }
    }

    show() {
        if (!this._actor.get_stage())
            return;

        this._label.show();
        const [stageX, stageY] = this._actor.get_transformed_position();
        const [width] = this._actor.get_transformed_size();
        const labelWidth = this._label.width;
        const monitor = Main.layoutManager.findMonitorForActor(this._actor);

        let x = Math.floor(stageX + (width - labelWidth) / 2);
        if (monitor)
            x = Math.clamp(x, monitor.x, monitor.x + monitor.width - labelWidth);
        const y = stageY - this._label.height - GAP;

        this._label.set_position(x, y);
        this._label.ease({
            opacity: 255,
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    hide() {
        this._clearTimeout();
        this._label.ease({
            opacity: 0,
            duration: ANIMATION_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => this._label.hide(),
        });
    }

    _clearTimeout() {
        if (this._timeoutId) {
            GLib.source_remove(this._timeoutId);
            this._timeoutId = 0;
        }
    }

    destroy() {
        this._clearTimeout();
        this._actor.disconnectObject(this);
        this._label.destroy();
    }
}

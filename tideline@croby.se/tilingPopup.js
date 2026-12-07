import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const THUMBNAIL_WIDTH = 200;
const THUMBNAIL_HEIGHT = 130;
const MIN_THUMBNAIL_WIDTH = 90;
const ITEM_SPACING = 8;
// Padding and borders around the thumbnails, inside the popup and items.
const BOX_PADDING = 12;
const ITEM_PADDING = 8;
const ICON_SIZE = 16;
const FADE_TIME = 120;

/**
 * One window offered for the free space: a live thumbnail with the app icon
 * and window title below it.
 */
const TilingPopupItem = GObject.registerClass(
class TilingPopupItem extends St.Button {
    _init(window, thumbnailWidth, radius, highlight) {
        super._init({
            style_class: 'tideline-tiling-item',
            reactive: true,
            can_focus: true,
            track_hover: true,
        });
        this.window = window;
        this._radius = Math.max(radius - 4, 4);
        this._highlight = highlight;
        this.setSelected(false);

        const box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'tideline-tiling-item-box',
        });
        this.set_child(box);
        box.add_child(this._createThumbnail(thumbnailWidth));

        const caption = new St.BoxLayout({style_class: 'tideline-tiling-item-caption'});
        box.add_child(caption);

        const app = Shell.WindowTracker.get_default().get_window_app(window);
        if (app) {
            caption.add_child(app.create_icon_texture(ICON_SIZE));
        }
        const title = new St.Label({
            text: window.get_title() ?? app?.get_name() ?? '',
            style_class: 'tideline-tiling-item-title',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        title.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        title.width = Math.max(thumbnailWidth - ICON_SIZE - 6, 20);
        caption.add_child(title);
    }

    // Outlined like the bar's border (or in the accent colour without one);
    // the width stays put so selecting never shifts the row.
    setSelected(selected) {
        const {width, color} = this._highlight;
        this.set_style(`border-radius: ${this._radius}px; ` +
            `border: ${width}px solid ${selected ? color : 'transparent'};`);
        if (selected)
            this.add_style_pseudo_class('selected');
        else
            this.remove_style_pseudo_class('selected');
    }

    _createThumbnail(maxWidth) {
        const frame = this.window.get_frame_rect();
        const scale = Math.min(
            maxWidth / Math.max(frame.width, 1),
            THUMBNAIL_HEIGHT * maxWidth / THUMBNAIL_WIDTH / Math.max(frame.height, 1),
            1);

        // A fixed-size slot keeps the row even; the thumbnail sits centred.
        const slot = new St.Widget({
            layout_manager: new Clutter.BinLayout(),
            width: maxWidth,
            height: Math.round(THUMBNAIL_HEIGHT * maxWidth / THUMBNAIL_WIDTH),
        });
        const bin = new Clutter.Actor({
            width: Math.round(frame.width * scale),
            height: Math.round(frame.height * scale),
            clip_to_allocation: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        slot.add_child(bin);

        const actor = this.window.get_compositor_private();
        if (actor) {
            // Offset the clone so only the visible frame shows, not the
            // client-side shadows around it.
            const buffer = this.window.get_buffer_rect();
            bin.add_child(new Clutter.Clone({
                source: actor,
                x: Math.round((buffer.x - frame.x) * scale),
                y: Math.round((buffer.y - frame.y) * scale),
                width: Math.round(buffer.width * scale),
                height: Math.round(buffer.height * scale),
            }));
        }
        if (this.window.minimized)
            bin.opacity = 160;
        return slot;
    }
});

/**
 * Offers windows to fill the space a freshly tiled window left free, like
 * Tiling Assistant's Tiling Popup. The free space is outlined like the snap
 * preview, with the window list centred in it. Arrow keys or Tab move
 * between windows, Enter or a click picks one, Escape or a click elsewhere
 * cancels.
 */
export const TilingPopup = GObject.registerClass(
class TilingPopup extends St.Widget {
    _init({windows, area, light, areaStyle, boxStyle, radius, highlight, onPick, onCancel}) {
        super._init({
            reactive: true,
            x: 0,
            y: 0,
            width: global.stage.width,
            height: global.stage.height,
            opacity: 0,
        });
        if (light)
            this.add_style_class_name('tideline-light');

        this._onPick = onPick;
        this._onCancel = onCancel;
        this._grab = null;
        this._closed = false;

        const outline = new St.Widget({
            style_class: 'tideline-tile-preview',
            style: areaStyle,
            x: area.x,
            y: area.y,
            width: area.width,
            height: area.height,
        });
        this.add_child(outline);

        // Shrink the thumbnails until the row fits the free space.
        const room = area.width - 2 * BOX_PADDING - 24;
        const perItem = Math.floor((room + ITEM_SPACING) / windows.length) -
            ITEM_SPACING - 2 * ITEM_PADDING;
        const thumbnailWidth = Math.min(THUMBNAIL_WIDTH, perItem);
        const shown = thumbnailWidth >= MIN_THUMBNAIL_WIDTH
            ? windows
            : windows.slice(0, Math.max(1, Math.floor((room + ITEM_SPACING) /
                (MIN_THUMBNAIL_WIDTH + 2 * ITEM_PADDING + ITEM_SPACING))));

        this._box = new St.BoxLayout({
            style_class: 'tideline-tiling-popup',
            style: boxStyle,
        });
        this.add_child(this._box);

        this._items = shown.map(window => {
            const item = new TilingPopupItem(window,
                Math.max(thumbnailWidth, MIN_THUMBNAIL_WIDTH), radius, highlight);
            item.connect('clicked', () => this._pick(item.window));
            item.connect('notify::hover', () => {
                if (item.hover)
                    this._select(this._items.indexOf(item));
            });
            this._box.add_child(item);
            return item;
        });

        // Centre the list in the free space once its size is known.
        this._box.connect('notify::size', () => {
            this._box.set_position(
                Math.round(area.x + (area.width - this._box.width) / 2),
                Math.round(area.y + (area.height - this._box.height) / 2));
        });

        this._selected = -1;
        this._select(0);
    }

    open() {
        if (this._items.length === 0)
            return false;

        Main.layoutManager.addTopChrome(this);
        this._grab = Main.pushModal(this);
        if (!this._grab) {
            this.destroy();
            return false;
        }
        this.ease({
            opacity: 255,
            duration: FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
        return true;
    }

    _select(index) {
        if (index === this._selected)
            return;
        this._items[this._selected]?.setSelected(false);
        this._selected = index;
        this._items[index]?.setSelected(true);
    }

    vfunc_key_press_event(event) {
        const n = this._items.length;
        switch (event.get_key_symbol()) {
        case Clutter.KEY_Escape:
            this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_space:
            this._pick(this._items[this._selected].window);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Right:
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            this._select((this._selected + 1) % n);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Left:
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            this._select((this._selected - 1 + n) % n);
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_STOP;
    }

    // Clicks that miss the window list cancel. Presses on a window reach us
    // too (buttons in GNOME 51 let them through), so leave those to the
    // button's own click.
    vfunc_button_press_event(event) {
        const [x, y] = event.get_coords();
        const [boxX, boxY] = this._box.get_transformed_position();
        const [width, height] = this._box.get_transformed_size();
        if (x >= boxX && x < boxX + width && y >= boxY && y < boxY + height)
            return Clutter.EVENT_PROPAGATE;
        this.close();
        return Clutter.EVENT_STOP;
    }

    _pick(window) {
        const onPick = this._onPick;
        this._finish();
        onPick(window);
    }

    close() {
        if (this._closed)
            return;
        const onCancel = this._onCancel;
        this._finish();
        onCancel();
    }

    _finish() {
        if (this._closed)
            return;
        this._closed = true;
        if (this._grab)
            Main.popModal(this._grab);
        this._grab = null;
        this.ease({
            opacity: 0,
            duration: FADE_TIME,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => this.destroy(),
        });
    }
});

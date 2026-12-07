import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

// A client for com.canonical.dbusmenu, the menus app indicators export,
// shown as an ordinary GNOME popup menu. Rather than patching the menu
// item by item, it fetches the whole layout and rebuilds the menu, which is
// plenty for menus of a few dozen items and avoids whole classes of
// ordering bugs.

const INTERFACE = 'com.canonical.dbusmenu';
// Batch the bursts of updates some apps send.
const UPDATE_DELAY_MS = 50;

// Labels mark their access key with an underscore; "__" is a real one.
const plainLabel = label => (label ?? '').replace(/__|_/g, m => (m === '__' ? '_' : ''));

export class DBusMenu {
    /**
     * @param {string} busName - unique name of the app
     * @param {string} objectPath - path of its menu
     * @param {PopupMenu.PopupMenu} menu - the menu to fill
     */
    constructor(busName, objectPath, menu) {
        this._busName = busName;
        this._path = objectPath;
        this._menu = menu;
        this._layout = null;
        this._updateId = 0;
        this._cancellable = new Gio.Cancellable();
        this._connection = Gio.DBus.session;

        this._signalId = this._connection.signal_subscribe(busName, INTERFACE,
            null, objectPath, null, Gio.DBusSignalFlags.NONE,
            (_conn, _sender, _path, _iface, signal, params) => {
                if (signal === 'ItemActivationRequested') {
                    this._menu.open();
                    return;
                }
                // LayoutUpdated or ItemsPropertiesUpdated
                this._queueUpdate();
            });

        this._menu.connectObject('open-state-changed', (_menu, open) => {
            if (open)
                this._onOpened();
            else
                this._event(0, 'closed');
        }, this);

        this._update();
    }

    /** Whether the app has put anything in its menu. */
    get hasItems() {
        return (this._layout?.children ?? []).some(child => child.visible);
    }

    _call(method, params, replyType) {
        return new Promise((resolve, reject) => {
            this._connection.call(this._busName, this._path, INTERFACE, method,
                params, replyType ? new GLib.VariantType(replyType) : null,
                Gio.DBusCallFlags.NONE, -1, this._cancellable, (conn, res) => {
                    try {
                        resolve(conn.call_finish(res));
                    } catch (e) {
                        reject(e);
                    }
                });
        });
    }

    _event(id, eventId) {
        this._call('Event', new GLib.Variant('(isvu)',
            [id, eventId, GLib.Variant.new_int32(0), global.get_current_time()]),
        null).catch(() => {});
    }

    async _onOpened() {
        this._event(0, 'opened');
        // Some apps (Dropbox, for one) only fill their menu once asked.
        try {
            const [needUpdate] = (await this._call('AboutToShow',
                new GLib.Variant('(i)', [0]), '(b)')).deepUnpack();
            if (needUpdate)
                this._queueUpdate();
        } catch {
            // Not every app implements it.
        }
    }

    _queueUpdate() {
        if (this._updateId)
            return;
        this._updateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, UPDATE_DELAY_MS, () => {
            this._updateId = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _update() {
        let reply;
        try {
            reply = await this._call('GetLayout',
                new GLib.Variant('(iias)', [0, -1, []]), '(u(ia{sv}av))');
        } catch (e) {
            if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.debug(`Tideline: no menu at ${this._busName}${this._path}: ${e.message}`);
            return;
        }
        const [, root] = reply.recursiveUnpack();
        this._layout = this._parse(root);
        this._rebuild();
    }

    // [id, {properties}, [children]] -> a plain item tree.
    _parse([id, props, children]) {
        return {
            id,
            type: props['type'] ?? 'standard',
            label: plainLabel(props['label']),
            enabled: props['enabled'] ?? true,
            visible: props['visible'] ?? true,
            iconName: props['icon-name'] ?? '',
            iconData: props['icon-data'] ?? null,
            toggleType: props['toggle-type'] ?? '',
            toggleState: props['toggle-state'] ?? -1,
            submenu: props['children-display'] === 'submenu' || children.length > 0,
            children: children.map(child => this._parse(child)),
        };
    }

    _rebuild() {
        this._menu.removeAll();
        this._addItems(this._menu, this._layout?.children ?? []);
        this.onChanged?.();
    }

    _addItems(menu, items) {
        // With checkmarks or radio buttons around, every item keeps room for
        // one, so the labels line up.
        const aligned = items.some(item => item.visible && item.toggleType);
        for (const item of items)
            this._addItem(menu, item, aligned);
    }

    _addItem(menu, item, aligned) {
        if (!item.visible)
            return;

        if (item.type === 'separator') {
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
            return;
        }

        const icon = this._icon(item);
        let menuItem;
        if (item.submenu && item.children.length > 0) {
            menuItem = new PopupMenu.PopupSubMenuMenuItem(item.label, !!icon);
            if (icon)
                menuItem.icon.gicon = icon;
            this._addItems(menuItem.menu, item.children);
            menuItem.menu.connect('open-state-changed', (_menu, open) => {
                if (open) {
                    this._event(item.id, 'opened');
                    this._call('AboutToShow', new GLib.Variant('(i)', [item.id]),
                        '(b)').catch(() => {});
                } else {
                    this._event(item.id, 'closed');
                }
            });
        } else {
            menuItem = icon
                ? new PopupMenu.PopupImageMenuItem(item.label, icon)
                : new PopupMenu.PopupMenuItem(item.label);
            if (item.toggleType === 'checkmark') {
                menuItem.setOrnament(item.toggleState === 1
                    ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
            } else if (item.toggleType === 'radio') {
                menuItem.setOrnament(item.toggleState === 1
                    ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NO_DOT);
            } else if (aligned) {
                menuItem.setOrnament(PopupMenu.Ornament.NONE);
            }
            menuItem.connect('activate', () => this._event(item.id, 'clicked'));
        }
        menuItem.setSensitive(item.enabled);
        menu.addMenuItem(menuItem);
    }

    _icon(item) {
        if (item.iconName)
            return new Gio.ThemedIcon({name: item.iconName});
        if (item.iconData?.length)
            return Gio.BytesIcon.new(new GLib.Bytes(item.iconData));
        return null;
    }

    destroy() {
        this._cancellable.cancel();
        if (this._updateId)
            GLib.source_remove(this._updateId);
        this._updateId = 0;
        this._connection.signal_unsubscribe(this._signalId);
        this._menu.disconnectObject(this);
        this._menu = null;
    }
}

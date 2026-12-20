import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {APP_INDICATOR_EXTENSIONS} from './constants.js';
import {DBusMenu} from './dbusMenu.js';
import {otherExtensionWanted} from './handoff.js';
import {HoverLabel} from './hoverLabel.js';

// App indicators, modeled on Ubuntu AppIndicators (GPL-2.0-or-later, by
// Jonas Kümmerlin, Marco Trevisan and others): apps such as Discord, Steam
// or Nextcloud put an icon with a menu in the taskbar, next to the system
// menu. Tideline hosts them itself through the StatusNotifierItem protocol.

const WATCHER_NAME = 'org.kde.StatusNotifierWatcher';
const WATCHER_PATH = '/StatusNotifierWatcher';
const ITEM_INTERFACE = 'org.kde.StatusNotifierItem';
const ITEM_NAME_PREFIX = 'org.kde.StatusNotifierItem-';
const DEFAULT_ITEM_PATH = '/StatusNotifierItem';
// Apps announce changes in bursts (icon, then tooltip, then status).
const REFRESH_DELAY_MS = 30;
// Apps that restart quickly keep their place instead of flickering.
const VANISH_DELAY_MS = 500;
// Tray icons are drawn at the panel's symbolic icon size.
const ICON_SIZE = 16;
// Icons the app ships itself are looked up at this size; St scales them.
const ICON_LOOKUP_SIZE = 32;

const WATCHER_XML = `<node>
  <interface name="${WATCHER_NAME}">
    <method name="RegisterStatusNotifierItem">
      <arg name="service" type="s" direction="in"/>
    </method>
    <method name="RegisterStatusNotifierHost">
      <arg name="service" type="s" direction="in"/>
    </method>
    <property name="RegisteredStatusNotifierItems" type="as" access="read"/>
    <property name="IsStatusNotifierHostRegistered" type="b" access="read"/>
    <property name="ProtocolVersion" type="i" access="read"/>
    <signal name="StatusNotifierItemRegistered"><arg type="s"/></signal>
    <signal name="StatusNotifierItemUnregistered"><arg type="s"/></signal>
    <signal name="StatusNotifierHostRegistered"/>
    <signal name="StatusNotifierHostUnregistered"/>
  </interface>
</node>`;

/**
 * Calls a D-Bus method on the session bus.
 *
 * @returns {Promise<GLib.Variant>}
 */
function call(busName, path, iface, method, params, replyType, cancellable) {
    return new Promise((resolve, reject) => {
        Gio.DBus.session.call(busName, path, iface, method, params,
            replyType ? new GLib.VariantType(replyType) : null,
            Gio.DBusCallFlags.NONE, -1, cancellable, (conn, res) => {
                try {
                    resolve(conn.call_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
    });
}

function busCall(method, params, replyType, cancellable = null) {
    return call('org.freedesktop.DBus', '/org/freedesktop/DBus',
        'org.freedesktop.DBus', method, params, replyType, cancellable);
}

const isCancelled = e => e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED);

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"};

/**
 * Tooltip descriptions may carry a little HTML (bold, italics, line
 * breaks, links); the label shows them as plain text.
 *
 * @param {string} markup
 * @returns {string}
 */
function plainText(markup) {
    return markup
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&(#\d+|[a-z]+);/gi, (entity, name) => name.startsWith('#')
            ? String.fromCodePoint(Number(name.slice(1)))
            : ENTITIES[name.toLowerCase()] ?? entity)
        .trim();
}

/**
 * The icon in the taskbar for one app indicator. Left-click activates the
 * app (usually opening its window), like on Windows; right-click opens its
 * menu. Apps whose icon is only a menu open it on either click.
 */
const IndicatorButton = GObject.registerClass(
class IndicatorButton extends PanelMenu.Button {
    _init(item) {
        super._init(0.5, item.title);
        this._item = item;
        this.add_style_class_name('tideline-app-indicator');
        // Clicks are handled below rather than always opening the menu.
        this._clickGesture.set_enabled(false);

        this._box = new St.BoxLayout({style_class: 'panel-status-indicators-box'});
        this.add_child(this._box);
        this._icon = new St.Icon({
            style_class: 'system-status-icon',
            fallback_icon_name: 'image-missing-symbolic',
        });
        this._box.add_child(this._icon);
        this._label = new St.Label({
            style_class: 'tideline-app-indicator-label',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._box.add_child(this._label);

        // Like on Windows, hovering shows what the app has to say, such as
        // how many messages are waiting.
        this._tooltipText = '';
        this._tooltip = new HoverLabel(this, '',
            () => this._tooltipText !== '' && !this.menu.isOpen);
        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._tooltip.hide();
        });
    }

    setTooltip(text) {
        this._tooltipText = text;
        this._tooltip.setText(text);
    }

    setIcon(gicon) {
        this._icon.gicon = gicon;
    }

    setLabel(text) {
        this._label.text = text ?? '';
        this._label.visible = !!text;
    }

    vfunc_button_press_event(event) {
        this._tooltip.hide();
        const button = event.get_button();
        if (button === Clutter.BUTTON_MIDDLE) {
            this._item.secondaryActivate(...event.get_coords());
            return Clutter.EVENT_STOP;
        }
        if (button === Clutter.BUTTON_SECONDARY || !this._item.activates) {
            if (this._item.hasMenu)
                this.menu.toggle();
            else if (button === Clutter.BUTTON_SECONDARY)
                this._item.contextMenu(...event.get_coords());
            else
                this._item.activate(...event.get_coords());
            return Clutter.EVENT_STOP;
        }
        if (button === Clutter.BUTTON_PRIMARY) {
            this.menu.close();
            this._item.activate(...event.get_coords());
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    vfunc_scroll_event(event) {
        if (event.get_scroll_direction() !== Clutter.ScrollDirection.SMOOTH)
            return Clutter.EVENT_PROPAGATE;
        const [dx, dy] = event.get_scroll_delta();
        this._item.scroll(dx, dy);
        return Clutter.EVENT_STOP;
    }

    vfunc_key_press_event(event) {
        const symbol = event.get_key_symbol();
        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter ||
            symbol === Clutter.KEY_space) {
            if (this._item.hasMenu)
                this.menu.toggle();
            else
                this._item.activate(0, 0);
            return Clutter.EVENT_STOP;
        }
        return super.vfunc_key_press_event(event);
    }

    _onDestroy() {
        this._tooltip.destroy();
        super._onDestroy();
    }
});

/**
 * One StatusNotifierItem on the bus: reads its properties, follows its
 * change signals and keeps its button up to date.
 */
class AppIndicator {
    constructor(host, busName, path, service) {
        this._host = host;
        this.busName = busName;
        this.path = path;
        this.service = service;
        this.id = `${busName}${path}`;
        this.activates = true;
        this._props = {};
        this._button = null;
        this._dbusMenu = null;
        this._menuPath = null;
        this._iconTheme = null;
        this._pid = null;
        this._noActivationToken = false;
        this._refreshId = 0;
        this._vanishId = 0;
        this._cancellable = new Gio.Cancellable();

        const conn = Gio.DBus.session;
        const onChange = () => this._queueRefresh();
        this._signalIds = [
            conn.signal_subscribe(busName, ITEM_INTERFACE, null, path, null,
                Gio.DBusSignalFlags.NONE, onChange),
            conn.signal_subscribe(busName, 'org.freedesktop.DBus.Properties',
                'PropertiesChanged', path, null, Gio.DBusSignalFlags.NONE, onChange),
        ];
        this._watchId = Gio.bus_watch_name_on_connection(conn, busName,
            Gio.BusNameWatcherFlags.NONE,
            () => this._onAppeared(),
            () => this._onVanished());

        this._refresh();
    }

    get title() {
        return this._props.Title || this._props.Id || '';
    }

    get hasMenu() {
        return !!this._dbusMenu?.hasItems;
    }

    get button() {
        return this._button;
    }

    _onAppeared() {
        if (this._vanishId)
            GLib.source_remove(this._vanishId);
        this._vanishId = 0;
    }

    _onVanished() {
        if (this._vanishId)
            return;
        this._vanishId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, VANISH_DELAY_MS, () => {
            this._vanishId = 0;
            this._host.removeItem(this);
            return GLib.SOURCE_REMOVE;
        });
    }

    _queueRefresh() {
        if (this._refreshId)
            return;
        this._refreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REFRESH_DELAY_MS, () => {
            this._refreshId = 0;
            this._refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    async _refresh() {
        let reply;
        try {
            reply = await call(this.busName, this.path, 'org.freedesktop.DBus.Properties',
                'GetAll', new GLib.Variant('(s)', [ITEM_INTERFACE]), '(a{sv})',
                this._cancellable);
        } catch (e) {
            if (!isCancelled(e) && !this._button)
                this._host.removeItem(this);
            return;
        }

        const dict = reply.get_child_value(0);
        const props = {};
        for (const key of ['Id', 'Title', 'Status', 'IconName', 'IconThemePath',
            'AttentionIconName', 'Menu', 'ItemIsMenu', 'XAyatanaLabel', 'ToolTip']) {
            const value = dict.lookup_value(key, null);
            if (value)
                props[key] = value.deepUnpack();
        }
        for (const key of ['IconPixmap', 'AttentionIconPixmap'])
            props[key] = dict.lookup_value(key, null);
        if (props.IconThemePath)
            props.IconThemePath = await this._visiblePath(props.IconThemePath);
        if (this._cancellable.is_cancelled())
            return;
        this._props = props;

        if (props.ItemIsMenu)
            this.activates = false;
        this._update();
    }

    // Sandboxed apps (snaps, Flatpaks) name icon folders inside their own
    // private /tmp, which the shell can't see at that path. The same folder
    // is reachable through the app's root in /proc.
    async _visiblePath(path) {
        if (GLib.file_test(path, GLib.FileTest.IS_DIR))
            return path;
        try {
            this._pid ??= (await busCall('GetConnectionUnixProcessID',
                new GLib.Variant('(s)', [this.busName]), '(u)', this._cancellable))
                .deepUnpack()[0];
        } catch {
            return path;
        }
        const inApp = `/proc/${this._pid}/root${path}`;
        return GLib.file_test(inApp, GLib.FileTest.IS_DIR) ? inApp : path;
    }

    _update() {
        if (!this._button) {
            this._button = new IndicatorButton(this);
            this._host.addButton(this);
        }
        const props = this._props;
        const button = this._button;

        // Passive items have nothing to say right now.
        button.container.visible = props.Status !== 'Passive';
        button.accessible_name = this.title;

        const attention = props.Status === 'NeedsAttention';
        const gicon = (attention && this._createIcon(props.AttentionIconName,
            props.AttentionIconPixmap)) ||
            this._createIcon(props.IconName, props.IconPixmap);
        button.setIcon(gicon);
        button.setLabel(props.XAyatanaLabel);
        button.setTooltip(this._tooltipText());

        const menuPath = props.Menu && props.Menu !== '/' ? props.Menu : null;
        if (menuPath !== this._menuPath) {
            this._menuPath = menuPath;
            this._dbusMenu?.destroy();
            this._dbusMenu = null;
            button.menu.removeAll();
            if (menuPath)
                this._dbusMenu = new DBusMenu(this.busName, menuPath, button.menu);
        }
    }

    // The tooltip's title and description, or the app's own title when it
    // sends none.
    _tooltipText() {
        const [, , title = '', text = ''] = this._props.ToolTip ?? [];
        const lines = [title.trim(), plainText(text)].filter(line => line !== '');
        if (lines.length === 2 && lines[0] === lines[1])
            lines.pop();
        return lines.length > 0 ? lines.join('\n') : this.title;
    }

    _createIcon(name, pixmaps) {
        if (name) {
            // A file path; not in the spec, but some apps send one.
            if (name.startsWith('/'))
                return new Gio.FileIcon({file: Gio.File.new_for_path(name)});

            const themePath = this._props.IconThemePath;
            if (themePath) {
                // Icons the app ships itself, outside the icon theme.
                this._iconTheme ??= new St.IconTheme();
                this._iconTheme.set_search_path([themePath]);
                const info = this._iconTheme.lookup_icon(name, ICON_LOOKUP_SIZE,
                    St.IconLookupFlags.GENERIC_FALLBACK);
                const file = info?.get_filename();
                if (file)
                    return new Gio.FileIcon({file: Gio.File.new_for_path(file)});
            }
            return new Gio.ThemedIcon({name});
        }
        return pixmaps ? this._pixmapIcon(pixmaps) : null;
    }

    // Pixmaps come as [width, height, ARGB bytes in network order]. Take the
    // smallest one that is still sharp at the icon's size.
    _pixmapIcon(pixmaps) {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const wanted = ICON_SIZE * scale;
        let best = null;
        for (let i = 0; i < pixmaps.n_children(); i++) {
            const pixmap = pixmaps.get_child_value(i);
            const width = pixmap.get_child_value(0).get_int32();
            const height = pixmap.get_child_value(1).get_int32();
            if (width <= 0 || height <= 0)
                continue;
            const better = !best ||
                (best.width < wanted ? width > best.width : width >= wanted && width < best.width);
            if (better)
                best = {width, height, data: pixmap.get_child_value(2)};
        }
        if (!best)
            return null;

        const argb = best.data.get_data_as_bytes().toArray();
        if (argb.length < best.width * best.height * 4)
            return null;
        const rgba = new Uint8Array(argb.length);
        for (let i = 0; i < argb.length; i += 4) {
            rgba[i] = argb[i + 1];
            rgba[i + 1] = argb[i + 2];
            rgba[i + 2] = argb[i + 3];
            rgba[i + 3] = argb[i];
        }
        const pixbuf = GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(rgba),
            GdkPixbuf.Colorspace.RGB, true, 8, best.width, best.height, best.width * 4);
        const [, png] = pixbuf.save_to_bufferv('png', [], []);
        return Gio.BytesIcon.new(new GLib.Bytes(png));
    }

    _callItem(method, params) {
        return call(this.busName, this.path, ITEM_INTERFACE, method, params, null,
            this._cancellable);
    }

    // Lets the app raise its window on Wayland, where focus stealing is
    // only allowed with a token from the shell.
    async _provideActivationToken() {
        if (this._noActivationToken)
            return;
        const context = global.create_app_launch_context(global.get_current_time(), -1);
        const token = context.get_startup_notify_id(null, []);
        if (!token)
            return;
        try {
            await this._callItem('ProvideXdgActivationToken',
                new GLib.Variant('(s)', [token]));
        } catch {
            this._noActivationToken = true;
            context.launch_failed(token);
        }
    }

    async activate(x, y) {
        try {
            await this._provideActivationToken();
            await this._callItem('Activate', new GLib.Variant('(ii)', [x, y]));
        } catch (e) {
            // Menu-only apps: from now on, a left-click opens the menu.
            if (e.matches?.(Gio.DBusError, Gio.DBusError.UNKNOWN_METHOD)) {
                this.activates = false;
                if (this.hasMenu)
                    this._button.menu.open();
            }
        }
    }

    secondaryActivate(x, y) {
        this._callItem('SecondaryActivate', new GLib.Variant('(ii)', [x, y]))
            .catch(() => {});
    }

    contextMenu(x, y) {
        this._callItem('ContextMenu', new GLib.Variant('(ii)', [x, y]))
            .catch(() => {});
    }

    scroll(dx, dy) {
        for (const [delta, orientation] of [[dy, 'vertical'], [dx, 'horizontal']]) {
            if (!delta)
                continue;
            this._callItem('Scroll',
                new GLib.Variant('(is)', [Math.round(delta), orientation])).catch(() => {});
        }
    }

    destroy() {
        this._cancellable.cancel();
        for (const id of [this._refreshId, this._vanishId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._refreshId = this._vanishId = 0;
        for (const id of this._signalIds)
            Gio.DBus.session.signal_unsubscribe(id);
        Gio.bus_unwatch_name(this._watchId);
        this._dbusMenu?.destroy();
        this._dbusMenu = null;
        this._button?.destroy();
        this._button = null;
    }
}

/**
 * Hosts app indicators: owns org.kde.StatusNotifierWatcher so apps register
 * their icons with Tideline, and shows each one in the right zone, just
 * left of the system menu. Waits while Ubuntu AppIndicators is on, since
 * only one can own the watcher.
 */
export class AppIndicatorHost {
    constructor(settings) {
        this._settings = settings;
        this._active = false;
        this._items = new Map();

        Main.extensionManager.connectObject('extension-state-changed',
            () => this._sync(), this);
        settings.connectObject('changed::app-indicators', () => this._sync(), this);
        if (Main.layoutManager._startingUp) {
            Main.layoutManager.connectObject('startup-complete',
                () => this._sync(), this);
        }
        this._sync();
    }

    _sync() {
        const active = this._settings.get_boolean('app-indicators') &&
            !otherExtensionWanted(APP_INDICATOR_EXTENSIONS);
        if (active === this._active)
            return;
        this._active = active;
        if (active)
            this._activate();
        else
            this._deactivate();
    }

    _activate() {
        this._cancellable = new Gio.Cancellable();
        this._dbusImpl = Gio.DBusExportedObject.wrapJSObject(WATCHER_XML, this);
        try {
            this._dbusImpl.export(Gio.DBus.session, WATCHER_PATH);
        } catch (e) {
            console.warn(`Tideline: cannot host app indicators: ${e.message}`);
            this._dbusImpl = null;
            return;
        }
        // Queued: if another host still holds the name, ours follows on once
        // it lets go.
        this._ownerId = Gio.bus_own_name_on_connection(Gio.DBus.session,
            WATCHER_NAME, Gio.BusNameOwnerFlags.NONE,
            () => this._onNameAcquired(), null);
    }

    _deactivate() {
        this._cancellable?.cancel();
        this._cancellable = null;
        for (const item of this._items.values())
            item.destroy();
        this._items.clear();
        if (this._dbusImpl) {
            this._emit('StatusNotifierHostUnregistered', null);
            this._dbusImpl.unexport();
            this._dbusImpl = null;
        }
        if (this._ownerId)
            Gio.bus_unown_name(this._ownerId);
        this._ownerId = 0;
    }

    _emit(signal, params) {
        try {
            this._dbusImpl?.emit_signal(signal, params);
        } catch (e) {
            console.debug(`Tideline: ${signal}: ${e.message}`);
        }
    }

    async _onNameAcquired() {
        this._emit('StatusNotifierHostRegistered', null);
        // Apps register again when a new watcher appears, but not all of them;
        // pick up the ones with a standard bus name ourselves.
        const cancellable = this._cancellable;
        try {
            const [names] = (await busCall('ListNames', null, '(as)', cancellable))
                .deepUnpack();
            for (const name of names.filter(n => n.startsWith(ITEM_NAME_PREFIX)))
                await this._register(name, DEFAULT_ITEM_PATH, name);
        } catch (e) {
            if (!isCancelled(e))
                console.debug(`Tideline: looking for app indicators: ${e.message}`);
        }
    }

    async _register(name, path, service) {
        const cancellable = this._cancellable;
        let busName = name;
        if (!name.startsWith(':')) {
            [busName] = (await busCall('GetNameOwner', new GLib.Variant('(s)', [name]),
                '(s)', cancellable)).deepUnpack();
        }
        if (cancellable.is_cancelled())
            return;

        const id = `${busName}${path}`;
        if (this._items.has(id))
            return;
        this._items.set(id, new AppIndicator(this, busName, path, service));
    }

    addButton(item) {
        if (!this._items.has(item.id))
            return;
        this._emit('StatusNotifierItemRegistered', new GLib.Variant('(s)', [item.service]));
        this._dbusImpl?.emit_property_changed('RegisteredStatusNotifierItems',
            new GLib.Variant('as', this.RegisteredStatusNotifierItems));

        // Directly left of the system menu, newest closest to it.
        const panel = Main.panel;
        const role = `tideline-app-indicator-${item.id}`;
        panel.addToStatusArea(role, item.button, 0, 'right');
        const quickSettings = panel.statusArea.quickSettings?.container;
        const container = item.button.container;
        if (quickSettings?.get_parent() === container.get_parent())
            container.get_parent().set_child_below_sibling(container, quickSettings);
    }

    removeItem(item) {
        if (this._items.get(item.id) !== item)
            return;
        this._items.delete(item.id);
        const shown = !!item.button;
        item.destroy();
        if (shown) {
            this._emit('StatusNotifierItemUnregistered', new GLib.Variant('(s)', [item.service]));
            this._dbusImpl?.emit_property_changed('RegisteredStatusNotifierItems',
                new GLib.Variant('as', this.RegisteredStatusNotifierItems));
        }
    }

    // org.kde.StatusNotifierWatcher

    async RegisterStatusNotifierItemAsync([service], invocation) {
        // Apps disagree on what to send: an object path (libappindicator),
        // a bus name (KDE, Qt) or a bus name followed by a path (Electron).
        let name = service;
        let path = DEFAULT_ITEM_PATH;
        const slash = service.indexOf('/');
        if (slash === 0) {
            name = invocation.get_sender();
            path = service;
        } else if (slash > 0) {
            name = service.slice(0, slash);
            path = service.slice(slash);
        }

        try {
            await this._register(name, path, service);
            invocation.return_value(null);
        } catch (e) {
            invocation.return_dbus_error('org.freedesktop.DBus.Error.InvalidArgs',
                `Cannot register ${service}: ${e.message}`);
        }
    }

    RegisterStatusNotifierHostAsync(_params, invocation) {
        invocation.return_error_literal(Gio.DBusError, Gio.DBusError.NOT_SUPPORTED,
            'Tideline is the only host');
    }

    get RegisteredStatusNotifierItems() {
        return [...this._items.values()].filter(i => i.button).map(i => i.service);
    }

    get IsStatusNotifierHostRegistered() {
        return true;
    }

    get ProtocolVersion() {
        return 0;
    }

    destroy() {
        Main.extensionManager.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        this._settings.disconnectObject(this);
        if (this._active)
            this._deactivate();
        this._active = false;
    }
}

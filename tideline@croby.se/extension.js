import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import {Extension, InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {AppIndicatorHost} from './appIndicators.js';
import {DynamicBackground} from './background.js';
import {previews} from './previews.js';
import {SecondaryBar} from './secondaryBar.js';
import {settingsMenu} from './settingsMenu.js';
import {Taskbar} from './taskbar.js';
import {TilingManager} from './tiling.js';
import {UserMenuButton} from './userMenu.js';
import {ZoneOverflow} from './zoneOverflow.js';

const CONFLICTING_EXTENSIONS = [
    'ubuntu-dock@ubuntu.com',
    'dash-to-dock@micxgx.gmail.com',
    'dash-to-panel@jderose9.github.com',
];

export default class TidelineExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._injections = new InjectionManager();
        this._skipStartupOverview();
        this._moveNotifications();
        this._setup();
        // Tiling looks after its own settings and keeps its tiles while the
        // bar is rebuilt.
        this._tiling = new TilingManager(this._settings);
        // App indicators stay put too; their buttons live in the panel.
        this._appIndicators = new AppIndicatorHost(this._settings);

        this._settings.connectObject('changed', (_settings, key) => {
            if (key.startsWith('tiling') || key === 'app-indicators')
                return;
            this._teardown();
            this._setup();
        }, this);

        this._warnAboutConflicts();
    }

    disable() {
        this._settings.disconnectObject(this);
        this._appIndicators?.destroy();
        this._appIndicators = null;
        this._tiling?.destroy();
        this._tiling = null;
        if (this._startupOverviewHandle)
            Main.layoutManager.disconnectObject(this._startupOverviewHandle);
        this._startupOverviewHandle = null;
        this._teardown();
        this._restoreNotifications();
        this._injections = null;
        this._settings = null;
    }

    // Notification banners pop up above the clock in the bottom-right
    // corner, where Windows shows them, rather than at the top center.
    // GNOME's slide-in then plays as a short rise and fade in that corner.
    _moveNotifications() {
        const tray = Main.messageTray;
        this._bannerAlignment = [tray.bannerAlignment, tray._bannerBin.y_align];
        tray.bannerAlignment = Clutter.ActorAlign.END;
        tray._bannerBin.y_align = Clutter.ActorAlign.END;
    }

    _restoreNotifications() {
        const tray = Main.messageTray;
        [tray.bannerAlignment, tray._bannerBin.y_align] = this._bannerAlignment;
        this._bannerAlignment = null;
    }

    // GNOME opens the Overview right after login. It reads its own
    // start-in-overview setting once, before extensions are enabled, so
    // change its mind for this login only instead of touching that setting.
    _skipStartupOverview() {
        const layoutManager = Main.layoutManager;
        if (!layoutManager._startingUp || this._settings.get_boolean('overview-at-login'))
            return;

        layoutManager._startInOverview = false;
        // In case the startup animation already got as far as showing it.
        this._startupOverviewHandle = {};
        layoutManager.connectObject('startup-complete', () => {
            layoutManager.disconnectObject(this._startupOverviewHandle);
            this._startupOverviewHandle = null;
            if (Main.overview.visible)
                Main.overview.hide();
        }, this._startupOverviewHandle);
    }

    _setup() {
        const panel = Main.panel;
        const layoutManager = Main.layoutManager;

        this._background = new DynamicBackground(this._settings);
        panel.add_style_class_name('tideline-panel');
        // A classic-mode border is drawn on the panel box around the panel,
        // so shrink the panel to keep the whole bar at the chosen height.
        const classicBorder = this._settings.get_boolean('border') &&
            !this._settings.get_boolean('zones');
        // Not an inline style: the overview resets Main.panel.style.
        const borderWidth = classicBorder ? this._settings.get_int('border-width') : 0;
        panel.set_height(this._settings.get_int('panel-height') - 2 * borderWidth);

        this._movePanelToBottom();
        this._setupActivities();
        this._setupClock();
        this._setupTray();

        this._taskbar = new Taskbar(this._settings);
        panel._centerBox.insert_child_at_index(this._taskbar, 0);
        // Keep the zones apart when the bar fills up.
        this._zoneOverflow = new ZoneOverflow(this._settings, this._taskbar);

        // Panel menus normally drop down; make them pop up instead, including
        // for indicators that other extensions add later.
        for (const indicator of Object.values(panel.statusArea))
            this._setMenuSide(indicator, St.Side.BOTTOM);
        const ext = this;
        this._injections.overrideMethod(panel, 'addToStatusArea', original =>
            function (...args) {
                const indicator = original.apply(this, args);
                ext._setMenuSide(indicator, St.Side.BOTTOM);
                return indicator;
            });

        // After the override above, so its menu pops up like the others.
        this._setupUserMenu();

        this._setupOverviewDash();
        this._setupOverviewSpace();

        // Right-click on empty taskbar space opens a menu with our settings.
        settingsMenu.init(() => this.openPreferences());
        for (const actor of this._settingsMenuTargets())
            settingsMenu.addTo(actor);
        // The panel's window-drag gesture reacts to any button and would
        // swallow the right-click; dragging windows only needs the left one.
        const windowDrag = panel._clickGesture;
        this._windowDragButton = null;
        if (windowDrag) {
            this._windowDragButton = windowDrag.required_button;
            windowDrag.required_button = Clutter.BUTTON_PRIMARY;
        }

        // Zones skip empty boxes, so recheck now that Activities and the
        // clock are where the settings want them.
        this._background.update();

        this._secondaryBars = [];
        this._setupSecondaryBars();

        layoutManager.connectObject(
            'startup-complete', () => this._placePanel(),
            'monitors-changed', () => this._setupSecondaryBars(),
            this);
    }

    _teardown() {
        const panel = Main.panel;
        const layoutManager = Main.layoutManager;

        layoutManager.disconnectObject(this);
        layoutManager.panelBox.disconnectObject(this);
        this._injections.clear();

        for (const indicator of Object.values(panel.statusArea))
            this._setMenuSide(indicator, St.Side.TOP);

        previews.close();
        for (const actor of this._settingsMenuTargets())
            settingsMenu.removeFrom(actor);
        settingsMenu.destroy();
        if (this._windowDragButton !== null && panel._clickGesture)
            panel._clickGesture.required_button = this._windowDragButton;
        this._windowDragButton = null;
        this._destroySecondaryBars();
        this._zoneOverflow?.destroy();
        this._zoneOverflow = null;
        this._taskbar?.destroy();
        this._taskbar = null;

        this._userMenu?.destroy();
        this._userMenu = null;
        this._restoreTray();
        this._restoreClock();
        panel.statusArea.activities?.container.show();
        this._restoreOverviewDash();
        this._restoreOverviewSpace();

        this._background?.destroy();
        this._background = null;
        panel.set_height(-1);
        panel.remove_style_class_name('tideline-panel');

        // Put the panel and its pointer barrier back where the shell wants them.
        layoutManager._updateBoxes();
        layoutManager._updatePanelBarrier();
    }

    _settingsMenuTargets() {
        // The boxes are reactive too, so clicks between their children
        // target them rather than the panel.
        const panel = Main.panel;
        return [panel, panel._leftBox, panel._centerBox, panel._rightBox];
    }

    _setupSecondaryBars() {
        this._destroySecondaryBars();
        if (!this._settings.get_boolean('multi-monitor'))
            return;

        const {monitors, primaryIndex} = Main.layoutManager;
        for (let i = 0; i < monitors.length; i++) {
            if (i === primaryIndex)
                continue;
            const bar = new SecondaryBar(this._settings, i);
            this._background.addTarget(bar, i, [bar.taskbar]);
            this._secondaryBars.push(bar);
        }
    }

    _destroySecondaryBars() {
        for (const bar of this._secondaryBars ?? []) {
            this._background?.removeTarget(bar);
            bar.destroy();
        }
        this._secondaryBars = [];
    }

    _movePanelToBottom() {
        const layoutManager = Main.layoutManager;
        const ext = this;

        this._injections.overrideMethod(layoutManager, '_updateBoxes', original =>
            function (...args) {
                original.apply(this, args);
                ext._placePanel();
            });

        // The stock barrier stops the pointer at the top-right corner of the
        // panel; move it to the bottom edge so it still guards the corner.
        this._injections.overrideMethod(layoutManager, '_updatePanelBarrier', () =>
            function () {
                this._destroyPanelBarrier();

                const primary = this.primaryMonitor;
                if (!primary || !this.panelBox.height)
                    return;

                const bottom = primary.y + primary.height;
                this._rightPanelBarrier = new Meta.Barrier({
                    backend: global.backend,
                    x1: primary.x + primary.width, y1: bottom - this.panelBox.height,
                    x2: primary.x + primary.width, y2: bottom,
                    directions: Meta.BarrierDirection.NEGATIVE_X,
                });
            });

        layoutManager.panelBox.connectObject('notify::height',
            () => this._placePanel(), this);

        layoutManager._updateBoxes();
        layoutManager._updatePanelBarrier();
    }

    _placePanel() {
        const {panelBox, primaryMonitor} = Main.layoutManager;
        if (!primaryMonitor)
            return;

        // The startup animation slides the panel in from above; it would look
        // wrong at the bottom, so skip straight to the final position.
        panelBox.translation_y = 0;
        panelBox.set_position(primaryMonitor.x,
            primaryMonitor.y + primaryMonitor.height - panelBox.height);
    }

    _setupActivities() {
        const activities = Main.panel.statusArea.activities?.container;
        if (activities)
            activities.visible = this._settings.get_boolean('show-activities');
    }

    _setupUserMenu() {
        if (!this._settings.get_boolean('show-user-button'))
            return;

        // At the very start of the left zone, before Activities.
        this._userMenu = new UserMenuButton(this._settings);
        Main.panel.addToStatusArea('tideline-user-menu', this._userMenu, 0, 'left');
    }

    // Icons from apps and other extensions sit close together in the right
    // zone, like tray icons on Windows. The system menu and the clock keep
    // their roomier padding, which also sets them apart.
    _setupTray() {
        const rightBox = Main.panel._rightBox;
        rightBox.connectObject('child-added', (_box, child) => this._styleTrayButton(child), this);
        for (const child of rightBox.get_children())
            this._styleTrayButton(child);
    }

    _styleTrayButton(container) {
        const {quickSettings, dateMenu} = Main.panel.statusArea;
        const button = container.child;
        if (!(button instanceof PanelMenu.Button) ||
            button === quickSettings || button === dateMenu)
            return;
        button.add_style_class_name('tideline-tray-button');
    }

    _restoreTray() {
        const rightBox = Main.panel._rightBox;
        rightBox.disconnectObject(this);
        for (const container of rightBox.get_children())
            container.child?.remove_style_class_name?.('tideline-tray-button');
    }

    _setupClock() {
        // The clock always sits in the right zone, like on Windows.
        const clock = Main.panel.statusArea.dateMenu?.container;
        if (!clock)
            return;

        const parent = clock.get_parent();
        this._clockOrigin = {parent, index: parent.get_children().indexOf(clock)};
        parent.remove_child(clock);
        Main.panel._rightBox.add_child(clock);
    }

    _restoreClock() {
        if (!this._clockOrigin)
            return;

        const clock = Main.panel.statusArea.dateMenu?.container;
        const {parent, index} = this._clockOrigin;
        this._clockOrigin = null;
        if (!clock)
            return;

        clock.get_parent()?.remove_child(clock);
        parent.insert_child_at_index(clock, index);
    }

    _setupOverviewDash() {
        const dash = Main.overview.dash;
        if (!dash || !this._settings.get_boolean('hide-overview-dash'))
            return;

        // The overview's layout asks the dash for its height directly, so pin
        // it to zero. Hiding it instead would stop its icons from being
        // styled, which makes the dash's own icon sizing code throw.
        this._dashHidden = true;
        dash.set_height(0);
        dash.opacity = 0;
        dash.reactive = false;
        dash.set_clip_to_allocation(true);
    }

    _restoreOverviewDash() {
        if (!this._dashHidden)
            return;

        this._dashHidden = false;
        const dash = Main.overview.dash;
        dash.set_height(-1);
        dash.opacity = 255;
        dash.reactive = true;
        dash.set_clip_to_allocation(false);
    }

    _setupOverviewSpace() {
        // The overview lays itself out from the top of the work area down to
        // the bottom of the screen, so it would run in under the taskbar.
        // Padding its controls lifts the search, windows and app grid clear.
        const controls = Main.overview._overview?._controls;
        if (!controls)
            return;

        this._overviewControls = controls;
        controls.set_style(`padding-bottom: ${this._settings.get_int('panel-height')}px;`);
    }

    _restoreOverviewSpace() {
        this._overviewControls?.set_style(null);
        this._overviewControls = null;
    }

    _setMenuSide(indicator, side) {
        const menu = indicator?.menu;
        if (!menu?._boxPointer)
            return;

        menu._arrowSide = side;
        menu._boxPointer.updateArrowSide(side);
    }

    _warnAboutConflicts() {
        const active = CONFLICTING_EXTENSIONS.filter(uuid =>
            Main.extensionManager.lookup(uuid)?.state === ExtensionState.ACTIVE);
        if (active.length > 0) {
            console.warn('Tideline: these extensions also change the dock ' +
                `or panel and may conflict: ${active.join(', ')}`);
        }
    }
}

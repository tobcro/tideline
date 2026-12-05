import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

/**
 * Whether any of these extensions is on or about to be. Tideline steps
 * aside for them rather than turning them off. During startup they may not
 * have loaded yet, so their place in the enabled list counts too.
 *
 * @param {string[]} uuids
 * @returns {boolean}
 */
export function otherExtensionWanted(uuids) {
    const manager = Main.extensionManager;
    const wanted = manager._getEnabledExtensions?.() ?? [];
    return uuids.some(uuid => {
        const extension = manager.lookup(uuid);
        // GNOME announces DEACTIVATING before calling disable(), which then
        // puts back what the extension took over; take over only once that
        // has happened.
        if (extension) {
            return extension.enabled ||
                extension.state === ExtensionState.ACTIVE ||
                extension.state === ExtensionState.DEACTIVATING;
        }
        return Main.layoutManager._startingUp && wanted.includes(uuid);
    });
}

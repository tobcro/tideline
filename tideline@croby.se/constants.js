// Shared by the extension and its preferences, so this file must not import
// anything from GNOME Shell.

// Ubuntu's Tiling Assistant, under its Ubuntu and upstream UUIDs. Tideline's
// tiling waits while either is on.
export const TILING_ASSISTANTS = [
    'tiling-assistant@ubuntu.com',
    'tiling-assistant@leleat-on-github',
];

// Ubuntu AppIndicators, under its Ubuntu and upstream UUIDs. Tideline's app
// indicators wait while either is on.
export const APP_INDICATOR_EXTENSIONS = [
    'ubuntu-appindicators@ubuntu.com',
    'appindicatorsupport@rgcjonas.gmail.com',
];

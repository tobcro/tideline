# Tideline

**A taskbar. At the bottom. Like nature (and Redmond) intended.**

Tideline combines the top panel and the dash in GNOME into a single taskbar at
the bottom of the screen in a no-nonsense style. Suits everyone that comes from
Windows and wants a similar workflow without all the bells and whistles.

> [!NOTE]
> **Made with AI.** Tideline was built in collaboration with
> [Claude Code](https://claude.com/claude-code), Anthropic's AI coding
> assistant. I came up with the ideas, tried every change on my own desktop and
> sent it back when it wasn't right; Claude wrote most of the code. If you'd
> rather keep your desktop free of AI-written code, no hard feelings, this is
> your exit sign. 👋

![Tideline on a GNOME desktop](docs/hero.png)

## Why Tideline?

So you moved from Windows to Linux. Congratulations! Your files are yours, your
updates ask before rebooting, and nobody is trying to sell you a news feed.

But for the first few weeks your mouse keeps drifting to the bottom of the
screen, looking for a taskbar that isn't there. GNOME is lovely, it just
does things *its* way: a bar at the top, a dash that only shows up in the
overview, and a gentle suggestion that you rethink how you use a computer.

Tideline is for when you would rather not rethink anything. It gives you the
one thing your muscle memory actually asks for, a plain taskbar along the
bottom edge, and then stays out of the way.

It is deliberately **lean**:

- No Start menu clone, no widgets panel, no weather you didn't ask for.
- No theme that turns GNOME into Windows 95 (as tempting as that is).
- No forty pages of settings. Four tidy tabs, sensible defaults, done.

## What you get

| Your Windows habit | In Tideline |
|---|---|
| Taskbar at the bottom, apps in the middle | ✔ Pinned and running apps, centered |
| Click an app to switch to it, click again to minimize | ✔ And with several windows, each click moves to the next one |
| See at a glance which apps are open | ✔ A thin line under each one, and a glow in your accent color behind the app you're in |
| Hover an app to peek at its windows | ✔ Live previews, click to switch, × to close |
| Drag pinned apps into your favorite order | ✔ Drop a running app among the pins to pin it too |
| Clock and system icons in the bottom-right corner | ✔ Menus open upward, like they should down here |
| Notifications pop up in the bottom-right corner | ✔ Right above the clock, instead of at the top of the screen |
| Windows shrink into the taskbar when minimized | ✔ Straight into their own app's button |
| A taskbar on every monitor | ✔ Extra monitors get just the apps, no clock clutter |
| Tray icons for apps like Discord, Steam or Nextcloud | ✔ Right next to the system menu, click to open the app, right-click for its menu, hover for its tooltip |
| "Show hidden icons" when the tray fills up | ✔ A crowded bar tucks the system icons behind an arrow next to the clock, and a long row of apps scrolls instead of spilling over |
| Snap windows to halves and corners, then pick what goes next to them | ✔ Drag to an edge or press Super + arrows, and Tideline offers your other windows for the space left |
| A light or dark taskbar to match your theme | ✔ Follows GNOME's Dark Style on its own |
| Your picture, power and sign-out in the Start menu | ✔ A round user button on the far left: edit your profile, suspend, restart, power off or log out |
| The Start button | Sort of. The app grid button starts things. It just doesn't show ads. |

![Close-up of the taskbar: Text Editor glows blue with a white line split in two for its two windows, Calculator has a gray line](docs/taskbar.png)

### A tideline under every open app

Running apps get a thin line under their icon instead of a dot. The app you're
working in also glows in your accent color (the one you picked in GNOME's
Appearance settings), strongest at the bottom and fading out towards the top,
and its line turns white; the others keep a quieter gray. Hover any app and a
soft white glow shows where you're pointing. Open more than one window and the
line breaks into a dash per window, up to four, so you can count them without
hovering.

### Previews on hover

Hover a running app and its windows show up as live thumbnails. Click one to
jump to it, or close it right there.

![Window previews](docs/previews.png)

### Room for everything

Twenty apps open and a tray full of extension icons? Tideline keeps the three
parts of the bar from ever running into each other. When it gets crowded, the
right side folds down to just the clock and an arrow, like "Show hidden icons"
on Windows; click the arrow to bring the icons back. The apps in the middle get
all the room that's left, and when even that isn't enough, the row scrolls:
use the arrows at its ends or your mouse wheel. The app you switch to always
scrolls into view.

![A crowded taskbar folding the tray behind an arrow and scrolling its apps](docs/overflow.gif)

### Tray icons for your apps

Apps that live in the tray on Windows, like Discord, Steam, Nextcloud or
Dropbox, get their icon in the right zone too, just left of the system menu.
Click one to open the app, right-click it for its menu, the way you're used
to. Hover one to see what the app has to say, such as how many messages are
waiting, if it says anything. This replaces the AppIndicators extension that comes with Ubuntu. If that
one is still on, Tideline leaves the icons to it; the Taskbar tab in the
settings tells you and has a button to turn it off.

![A tray icon's menu open above the taskbar, with Notifications checked](docs/tray.png)

### Notifications by the clock

Notifications pop up in the bottom-right corner, right above the clock, where
Windows shows them, instead of at the top of the screen. Click the clock to
see the ones you missed.

### You, and the power button

Your picture sits in the bottom-left corner, roughly where Windows puts its
Start button. Click it to edit your profile, or to suspend, restart, power off
or log out, without digging through the system menu.

![The user menu with Edit Profile, Suspend, Restart, Power Off and Log Out](docs/user-menu.gif)

### Three zones, translucent until it matters

Out of the box the taskbar is split into three rounded, slightly floating
**Zones**: your picture and Activities on the left, apps in the middle, clock
on the right. They're see-through while your desktop is on show. Maximize a
window and they quietly turn back into one solid bar, because nobody wants to
see wallpaper peeking out under their spreadsheet. Windows tiled edge to edge,
covering the whole screen without gaps, count too.

![Translucent zones on top, the solid bar with a maximized window below](docs/opacity.png)

### Dark or light, like the rest of GNOME

Tideline follows GNOME's **Dark Style**. With it on, the taskbar is black with
white text and icons; switch it off and it turns white with black ones, right
away, no restart needed. Prefer another color? Pick one for each style.

![The same desktop with Dark Style on (left) and off (right)](docs/styles.png)

### Prefer a classic bar?

Turn Zones off and Tideline becomes one plain bar along the whole bottom edge,
just like the taskbar you left behind. It's translucent too, turns solid
with a maximized window and follows Dark Style the same way.

![The classic single bar with Dark Style on (top) and off (bottom)](docs/classic.png)

### Snap windows side by side

Drag a window to the left or right edge to give it half the screen, or into a
corner for a quarter. Drag it to the top to maximize it; hold it there a moment
for the top half instead. A preview in Tideline's own colors shows where it
will land. The keyboard works too: Super + Left or Right for the halves, Super
+ Up to maximize, Super + Down to restore, and the numpad with Super for every
half and quarter. Maximizing this way keeps the same gaps around the window as
the layouts below, so it lines up with the taskbar; press Super + Up again to
put it back.

Want thirds, or one big window with two small ones? Drag a window to the top
middle of the screen and a row of layouts drops down, like Snap Layouts on
Windows 11, as tall as your taskbar. Move onto a spot in one of them and let
go; the big one in the middle fills the screen, gaps included.

![The layout picker at the top of the screen, dropped down above a Text Editor window being dragged](docs/layouts.png)

Then, like Snap Assist on Windows, Tideline offers your other windows for the
space that's left, one spot of the layout at a time: click one or pick it with the arrow keys and Enter. The
window you're about to pick is outlined in your border color and thickness, or
your accent color if the border is off. Windows
tiled together come to the front together, and dragging the edge between two
of them resizes both. The gap between them is the same as around the Zones.

This replaces the Tiling Assistant that comes with Ubuntu. If that one is still
on, Tideline's tiling waits; the Tiling tab in the settings tells you and has a
button to turn it off.

![Tideline's tiling popup offering todo.txt and Calculator for the free half next to notes.md](docs/tiling.png)

### Out of the way in the Overview

Press the Super key and GNOME's Overview still works the GNOME way. Tideline
fades to fully transparent so your windows get the spotlight, the Overview
moves up to make room for it, and the dash that used to live there is hidden
since the taskbar already does its job. GNOME also opens the Overview right
after you log in; if you'd rather start on your desktop, like on Windows, turn
that off in the settings.

![The GNOME Overview with Tideline](docs/overview.png)

## Settings

Everything has a sensible default, so you can install it and forget about it.
If you do like to tinker, right-click an empty spot on the taskbar (or the app
grid button) and choose **Tideline Settings**. Options that come with extra
knobs keep them folded away until you open them.

- **Appearance:** taskbar height and icon size; background colors for the dark
  and light style, translucency (solid with maximized windows) and full
  transparency in the Overview; **Zones** (on by default) with adjustable
  roundness, float height, edge gaps and padding; an optional **Border**,
  thin or thick, with its own colors and opacity, which also outlines the
  windows you pick when tiling.
- **Taskbar:** the user, Activities and app grid buttons; pinned apps, window
  previews and windows from the current workspace only;
  app indicators (tray icons) next to the system menu;
  a taskbar on every monitor, optionally with only that monitor's windows;
  hiding the GNOME dash in the Overview, and whether the Overview opens after
  you log in.
- **Tiling:** snapping windows to halves and quarters, layouts while dragging,
  filling the free space
  with another window, raising tiled windows together and the gap between
  them.
- **About:** the version you're running, plus links to this page, the issue
  tracker and the license.

<img src="docs/settings.gif" alt="Tideline Settings: the Appearance tab with the Border turned on, showing its Thickness option, then the Taskbar, Tiling and About tabs" width="420">

## Install

Tideline is tested on GNOME Shell 51.

Grab `tideline@croby.se.shell-extension.zip` from the
[latest release](https://github.com/tobcro/tideline/releases/latest) and install it:

```bash
gnome-extensions install --force tideline@croby.se.shell-extension.zip
```

Or build it from a clone of this repository:

```bash
./build.sh install
```

On Wayland, log out and back in so GNOME Shell sees the new extension. Then turn
off Ubuntu Dock (or Dash to Dock), because two docks at the bottom is one dock
too many:

```bash
gnome-extensions disable ubuntu-dock@ubuntu.com
```

Tideline does its own tiling too, so turn off Ubuntu's Tiling Assistant as
well. Until you do, Tideline's tiling waits and leaves the job to it (the
Tiling tab in the settings has a button for this too):

```bash
gnome-extensions disable tiling-assistant@ubuntu.com
```

The same goes for Ubuntu AppIndicators, since Tideline shows your apps' tray
icons itself (the Taskbar tab in the settings can turn it off for you too):

```bash
gnome-extensions disable ubuntu-appindicators@ubuntu.com
```

Then turn Tideline on:

```bash
gnome-extensions enable tideline@croby.se
```

Preferences: `gnome-extensions prefs tideline@croby.se`

## Develop

The extension itself is in [`tideline@croby.se/`](tideline@croby.se). `./build.sh`
packs it into `tideline@croby.se.shell-extension.zip`; `./build.sh install`
also installs it for your user.

Run a nested shell in a window so a crash doesn't take down your session:

```bash
gnome-shell --devkit --wayland
```

Logs: `journalctl -f -o cat /usr/bin/gnome-shell`

## Not done yet

- The bar does not hide automatically. It is a taskbar, it likes to be seen.
- No keyboard navigation for window previews yet.

## License

GPL-2.0-or-later, the same as GNOME Shell. See [LICENSE](LICENSE).

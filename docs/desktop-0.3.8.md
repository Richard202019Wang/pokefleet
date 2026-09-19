# PokeFleet Desktop 0.3.8 / Core 1.13.7

This desktop-only revision addresses the task and warehouse UI feedback. Every one of the 13 supported task types is listed directly in the plan editor, with no More tasks disclosure. Search remains available; longer lists scroll with the settings page. Existing selected tasks, saved presets and dispatch order are retained.

Each task uses a locally bundled colored SVG illustration: backpack, crossed swords, stamp, crown, Poke Ball, map pin, research clipboard, buddy heart, collector ball, gift, egg, evolution crystal and shadow shield. The same artwork is used in the task selector and ordered task cards, independently of operating-system fonts. Original LPM inventory Pokemon sprites, backgrounds and special markers are untouched.

The standalone warehouse text link has been removed from the sidebar. The warehouse page and console warehouse overview now have an outlined window button in their headings. Repeated opens reuse the existing detached window. A detached warehouse retains a Return to console action.

The [0.3.7 plan editor and stamp polling behavior](desktop-0.3.7.md) is unchanged. No phone entry point, remote-access service, GitHub push or public Release is included. Mac and Windows packages must be built locally.

Validation: the native Electron workspace UI and smoke/restart suites passed with mocked services. Checks include all 13 tasks and their SVG icons, narrow layouts, scheme saving/reloading and start review, the relocated window action, detached-window reuse and shared state. Actual screenshots were inspected for the task list and warehouse heading.

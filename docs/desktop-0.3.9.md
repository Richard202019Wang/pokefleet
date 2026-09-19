# PokeFleet Desktop 0.3.9 / Core 1.13.8

## Configuration pages provide parameters, not a task checklist

Selecting or loading a saved configuration page for a primary, secondary or solo role preserves that role's existing checked tasks and their order. The task controls remain visible. At run preparation, only explicitly selected task types are resolved from the referenced page. An empty selection requires an explicit choice; it never expands to the whole library or silently falls back to common tasks.

Unsupported imported entries such as `routard` remain stored and are identified in the role hint. They are not added to execution and do not invalidate supported, selected tasks. Missing or duplicate presets block only when they concern a selected task. Different roles may reference the same page while using different task subsets and orders. Fully saved role presets still represent their explicitly saved task plans.

Previously saved all-checked selections are retained rather than guessed away. Use Clear task selection to reset them explicitly, then select the intended tasks. Loading a configuration page no longer converts its catalog into a fully checked local plan.

## Actual JSON previews

View preset reads the selected task's actual configuration from the explicitly selected saved page, or the current library when no page is selected. Page metadata contains names and types only; it is no longer used as if it contained configuration. The dialog shows formatted, read-only JSON, the preset name and its source. Empty configuration is shown as `{}` with an explanation; missing/deleted presets show an error. Reading a preview never changes the active preset library or dispatches a task.

## Directly accessible task settings

Tasks and configuration has a visible section navigation bar for preset sources, common tasks, role tasks, symbiosis pages and configuration files. Symbiosis pages and preset source controls are at the top and expanded. Role task controls now live in this step; account selection, formation and role counts remain in Formation and roles, with a direct link to role task settings. Configuration-file tools are expanded and no longer nested inside two Advanced disclosures.

The colored task artwork and all-task list from 0.3.8 are retained. Original LPM inventory sprites and backgrounds are unchanged. The release includes no phone entry point, GitHub push, public Release or prebuilt installers.

## Validation

All 37 core regression files passed. Native Electron workspace UI, capacity/shared-role UI, and smoke/restart suites passed against mocked services. Checks cover imported unsupported entries, empty and selected role task lists, repeated configuration-page loading, clearing selections, role-specific subsets and ordering, duplicate/missing selected presets, symbiosis page persistence, and actual JSON read from a named configuration page. Screenshots were inspected. Real-account acceptance and Mac/Windows installer testing remain local steps.

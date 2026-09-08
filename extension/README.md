# PokeFleet Core and Extension

Shared LPM task orchestration and inventory-management core, currently **v1.13.4**. PokeFleet communicates directly with the LPM REST API. The desktop application reuses this source through its build preparation step.

## Capabilities

- Account rotation, ordered task dispatch, leader/follower formations and protected accounts.
- Symbiosis pages, independent account roles and reusable task configuration.
- Recovery, checkpoints, execution windows and battle/catch completion protection.
- Inventory capture, Pokémon and item storage, Smart Finder, backups and notifications.
- Configurable unhealthy thresholds, standalone preset-based cleanup and Rare Candy operations.

Start with the [project README](../README.md), [current version notes](../docs/desktop-0.3.4.md) and [documentation index](../docs/README.md).

## Maintenance

Edit shared business logic here. The desktop build copies this directory to `desktop/core/`; do not edit that generated copy. Core regressions live in `../tests/` and run through `npm --prefix desktop run test:core` from the repository root.

Keep credentials, account exports, runtime databases and backups outside Git. Existing Pokémon artwork, backgrounds and special markers follow LPM resources.

The [original extension guide and historical changelog](README_LEGACY.zh-CN.md) are preserved in their original language for reference. Their version-specific instructions describe earlier releases.

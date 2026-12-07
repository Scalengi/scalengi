# ADR 0029 — Optional modules per organization

7 November 2026. Decision requested by the owner: adapt the application by enabling or disabling its modules from administration. Modeling is the permanent foundation, with no switch.

## Decision

The organization owns a closed JSON configuration in `organizations.modules`: Telemetry, Inventory, Views, Feedback, Cases. Migration 019 keeps existing usage, with all optional modules enabled by default. No package is uninstalled and no business data is deleted. This is functional availability; membership, process permissions and each domain's rights remain required.

`PUT /api/v1/organization/modules` changes a single key through a validated `{module, enabled}` command, reserved to owner/admin, under the exclusive organization lock and audited after validation. Two separate module settings do not overwrite each other. `GET /workspace` exposes the states only to members of the organizations concerned. No authorization cache: optional operations reread the states under their transaction's organization lock.

The frontend composes navigation, routes and contextual extensions from the same organization state. Direct links show "Module disabled". The API refuses with `403 MODULE_DISABLED`, including on another instance; machine ingestion authenticates its key, takes the shared organization lock, then revalidates the key before writing. A request already in progress finishes before the disabling can commit. Other sessions pick up the settings on reload; a `MODULE_DISABLED` refusal also triggers a workspace refresh.

## Dependencies and retention

Views uses an active source: Inventory for repository reports, Feedback for Verbatims. Disabling one source does not disable the other. With no active source, the screen explains how to enable one; saved recipes are kept. The technical representation of the metamodel stays an Inventory configuration component, even when Views reports are disabled.

With Telemetry disabled: no variables, time tracking, editable associations or ingestion. Hooks and contextual indicators stop calling these APIs. Inventory pages and their reports use their persisted values, with no Telemetry overlay. Integrity checks on the kept associations continue when the structure changes or a Modeling restore runs. Archive maintenance and erasure operations stay independent, to preserve integrity and erasure obligations.

The organization backup includes the switches; the restore scenario compares them. No new domain, service, collaboration protocol or dynamic code loading is introduced. An extension store and licenses are out of scope.

> **6 December 2026**: in 1.0.0, Views and Cases are no longer part of the product; Inventory and Feedback remain the optional modules of the Core.

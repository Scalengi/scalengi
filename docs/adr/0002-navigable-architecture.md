# ADR 0002 — Navigable architecture and explicit contracts

7 October 2026. Accepted for the requested preparation; no business boundary, storage strategy or protocol changed.

Static analysis shows frontend features that are already useful, API services coupled to the Supabase adapters, and long files mixing several responsibilities. A logical structure by domain and use case gives stable search paths without adding microservices.

Decision: a START_HERE entry point, a validated JSON map and navigation bounded by metadata; explicit public contracts and documentation next to the future code. Business logic independent of the framework and adapters, explicit composition, cross-domain imports through public APIs only. No placeholder folders or code. Architecture.md and the feature matrix remain the references for business rules and parity.

The map's graph describes the allowed dependencies. It does not detect TypeScript or Rust imports; syntax analysis must be installed with the first implementation. Planned domains are logical units; their process separation is unchanged and will be decided separately.

Consequences: guided search, less text to load at first, documentation that can be checked and little maintenance. No token saving is quantified before it is measured. Reviewed after the first three increments, or if the contracts hinder a measured change.

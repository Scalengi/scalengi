//! Durable events for extension services: written with the use case, delivered after commit.
pub(crate) use super::repository::{delivery, enqueue, pending, postpone, settle};

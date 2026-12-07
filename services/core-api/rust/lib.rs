pub mod app;
pub(crate) mod application;
pub mod composition;
mod config;
pub(crate) mod context;
pub(crate) mod domain;
pub(crate) mod editions;
pub mod error;
pub mod extension;
pub(crate) mod extension_wire;
pub mod http;
pub(crate) mod infrastructure;
pub(crate) mod modules;
pub(crate) mod protocol;
pub mod sdk;
#[cfg(test)]
mod tests;

#[cfg(test)]
mod architecture_tests;

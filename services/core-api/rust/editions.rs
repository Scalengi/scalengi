//! Optional modules compiled into this binary (ADR 0030).
//!
//! The open source core is built with `--no-default-features`. Inventory is always
//! compiled (ADR 0034); Feedback is a Cargo feature. Views was removed: a
//! `views` switch still stored by an organization is ignored.
//! Organization switches (ADR 0029) can only narrow this set: a module that is
//! not compiled is reported and enforced as disabled, whatever the stored
//! configuration says.
use serde_json::{Value, json};
use std::sync::OnceLock;

/// Optional modules of the Core; separately distributed extensions register themselves.
const OPTIONAL: [&str; 2] = ["inventory", "feedback"];

const COMPILED: &[&str] = &[
    "inventory",
    #[cfg(feature = "feedback")]
    "feedback",
];

static INSTALLED: OnceLock<Vec<String>> = OnceLock::new();

/// Records once the extensions composed into this binary.
pub(crate) fn install(ids: Vec<String>) {
    if !ids.is_empty() {
        let _ = INSTALLED.set(ids);
    }
}

pub(crate) fn compiled(module: &str) -> bool {
    COMPILED.contains(&module)
        || INSTALLED
            .get()
            .is_some_and(|ids| ids.iter().any(|id| id == module))
}

/// Stored switches restricted to what this binary contains. An absent switch means enabled.
pub(crate) fn effective(stored: &Value) -> Value {
    let mut modules = serde_json::Map::new();
    let extensions = INSTALLED.get().into_iter().flatten().map(String::as_str);
    for key in OPTIONAL.into_iter().chain(extensions) {
        modules.insert(key.into(), json!(compiled(key) && stored[key] != false));
    }
    Value::Object(modules)
}

#[cfg(test)]
mod tests {
    use super::{OPTIONAL, compiled, effective};
    use serde_json::json;
    #[test]
    fn uncompiled_modules_are_disabled_and_absent_switches_enabled() {
        let stored = json!({"inventory":true,"views":false,"feedback":true});
        let value = effective(&stored);
        for key in OPTIONAL {
            assert_eq!(value[key], json!(compiled(key) && stored[key] != false));
        }
        assert!(!compiled("modeling"));
        assert_eq!(
            effective(&json!({}))["feedback"],
            json!(compiled("feedback"))
        );
    }
}

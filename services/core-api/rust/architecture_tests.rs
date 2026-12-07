//! Executable layering policy, including imports, aliases, macros and qualified paths.
use std::path::Path;
use syn::visit::Visit;

fn check(file: &str, source: &str) -> Result<(), String> {
    struct Policy<'a> {
        file: &'a str,
        errors: Vec<String>,
    }
    impl Policy<'_> {
        fn path(&mut self, parts: &[String]) {
            let contains = |name: &str| parts.iter().any(|p| p == name);
            let error = if self.file.starts_with("http/")
                && (contains("modules")
                    || contains("domain")
                    || contains("database")
                    || contains("infrastructure")
                    || parts.first().is_some_and(|p| p.starts_with("sqlx")))
            {
                Some("HTTP bypasses application")
            } else if (self.file.starts_with("application/") || self.file.starts_with("modules/"))
                && (contains("http") || contains("composition") || contains("axum"))
            {
                Some("Business layer depends on HTTP/composition")
            } else if self.file.starts_with("infrastructure/")
                && (contains("modules")
                    || contains("application")
                    || contains("composition")
                    || contains("axum"))
            {
                Some("Infrastructure depends on orchestration/HTTP")
            } else if let Some(index) = parts.iter().position(|p| p == "modules") {
                if parts.len() > index + 2 && parts[index + 2] != "public" {
                    Some("Private cross-module import")
                } else {
                    None
                }
            } else {
                None
            };
            // Relative imports may only address the implementation's own parent public facade.
            let error = error.or_else(|| {
                if contains("repository")
                    && !self.file.ends_with("/public.rs")
                    && parts.first().is_some_and(|p| p != "self")
                {
                    Some("Private repository import")
                } else {
                    None
                }
            });
            if let Some(error) = error {
                self.errors
                    .push(format!("{}: {error}: {}", self.file, parts.join("::")));
            }
        }
        fn uses(&mut self, tree: &syn::UseTree, prefix: Vec<String>) {
            match tree {
                syn::UseTree::Path(p) => {
                    let mut prefix = prefix;
                    prefix.push(p.ident.to_string());
                    self.uses(&p.tree, prefix);
                }
                syn::UseTree::Group(g) => {
                    for item in &g.items {
                        self.uses(item, prefix.clone());
                    }
                }
                syn::UseTree::Name(n) => {
                    let mut prefix = prefix;
                    prefix.push(n.ident.to_string());
                    self.path(&prefix);
                }
                syn::UseTree::Rename(n) => {
                    let mut prefix = prefix;
                    prefix.push(n.ident.to_string());
                    self.path(&prefix);
                }
                syn::UseTree::Glob(_) => {
                    self.errors
                        .push("Wildcard imports are not an explicit public surface".into());
                }
            }
        }
    }
    impl<'ast> Visit<'ast> for Policy<'_> {
        fn visit_path(&mut self, path: &'ast syn::Path) {
            self.path(
                &path
                    .segments
                    .iter()
                    .map(|s| s.ident.to_string())
                    .collect::<Vec<_>>(),
            );
            syn::visit::visit_path(self, path);
        }
        fn visit_item_use(&mut self, item: &'ast syn::ItemUse) {
            self.uses(&item.tree, vec![]);
        }
        fn visit_macro(&mut self, item: &'ast syn::Macro) {
            // Inspect paths in macro token streams too, rather than hiding imports in macros.
            fn tokens(policy: &mut Policy<'_>, stream: proc_macro2::TokenStream) {
                let text = stream.to_string();
                if let Ok(expr) = syn::parse_str::<syn::Expr>(&text) {
                    policy.visit_expr(&expr);
                }
                for token in stream {
                    if let proc_macro2::TokenTree::Group(group) = token {
                        tokens(policy, group.stream());
                    }
                }
            }
            self.visit_path(&item.path);
            tokens(self, item.tokens.clone());
        }
    }
    let parsed = syn::parse_file(source).map_err(|e| e.to_string())?;
    let mut policy = Policy {
        file,
        errors: vec![],
    };
    policy.visit_file(&parsed);
    if policy.errors.is_empty() {
        Ok(())
    } else {
        Err(policy.errors.join("\n"))
    }
}

#[test]
fn rust_boundaries_reject_bypasses() {
    for (file, source) in [
        (
            "http/workspace.rs",
            "use crate::infrastructure::database as db;",
        ),
        (
            "http/workspace.rs",
            "fn run() { crate::modules::catalog::public::save(); }",
        ),
        (
            "application/workspace.rs",
            "use axum::{http::HeaderMap as Headers};",
        ),
        (
            "modules/catalog/repository.rs",
            "use crate::modules::documents::repository as other;",
        ),
        (
            "modules/catalog/repository.rs",
            "use super::super::documents::repository::persist;",
        ),
        (
            "infrastructure/database.rs",
            "use crate::application::workspace::Workspace;",
        ),
        ("http/workspace.rs", "fn run() { sqlx_core::query!(); }"),
        (
            "http/streaming.rs",
            "use crate::infrastructure::collaboration::Temporary;",
        ),
        (
            "http/workspace.rs",
            "fn run() { wrap!(crate::infrastructure::database::begin()); }",
        ),
    ] {
        assert!(check(file, source).is_err(), "Bypass accepted: {source}");
    }
    assert!(
        check(
            "modules/catalog/repository.rs",
            "use crate::modules::organization::public::{labels, catalog_roles};"
        )
        .is_ok()
    );
    assert!(
        check(
            "modules/catalog/public.rs",
            "pub(crate) use super::repository::save;"
        )
        .is_ok()
    );
}

#[test]
fn rust_boundaries_cover_current_sources() -> Result<(), Box<dyn std::error::Error>> {
    fn walk(root: &Path, folder: &Path) -> Result<(), Box<dyn std::error::Error>> {
        for entry in std::fs::read_dir(folder)? {
            let path = entry?.path();
            if path.is_dir() {
                walk(root, &path)?;
            } else if path.extension().is_some_and(|s| s == "rs") {
                let file = path.strip_prefix(root)?.to_string_lossy();
                if file == "tests.rs" || file == "architecture_tests.rs" {
                    continue;
                }
                check(&file, &std::fs::read_to_string(&path)?)?;
            }
        }
        Ok(())
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("rust");
    walk(&root, &root)
}

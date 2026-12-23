//! Transport admission: coarse peer envelopes, verified-actor budgets, immutable build assets.
use crate::{application::request::Operation, extension::Budget};
pub(super) fn timeout(path: &str, method: &str) -> std::time::Duration {
    // Discovery and the code/JWKS exchange have bounded network steps. Keep
    // their envelope consistent with the identity adapter, without relaxing CRUD.
    let seconds = match (method, path) {
        ("PATCH", "/api/admin/settings/oidc")
        | ("GET", "/api/auth/oidc/start" | "/api/auth/oidc/callback") => 40,
        // Reading an OData service, 15 s per remote request.
        ("POST", _)
            if path.starts_with("/api/v1/inventories/")
                && (path.ends_with("/source/discover") || path.ends_with("/source/preview")) =>
        {
            40
        }
        // Creating an organization may install the demonstration, which
        // publishes every diagram in the same transaction.
        ("POST", "/api/v1/organizations") => 40,
        _ => 10,
    };
    std::time::Duration::from_secs(seconds)
}
pub(super) fn network(path: &str, method: &str) -> Budget {
    // A company signs in from one address; each account keeps its
    // own delay (State::login_blocked) and the identity service locks it after failures.
    if path == "/api/auth/login" {
        return Budget {
            key: "login",
            maximum: 60,
        };
    }
    // OData feed: each token has its own budget (http::odata).
    // A gateway or a cloud refresh sends a whole organization from one address,
    // so the address envelope is ten tokens wide.
    if path == "/odata/v1" || path.starts_with("/odata/v1/") {
        return Budget {
            key: "odata",
            maximum: 3000,
        };
    }
    // Issuing a feed token is rare: a tight envelope keeps it from being sprayed.
    if path == "/api/v1/odata/tokens" && method == "POST" {
        return Budget {
            key: "token",
            maximum: 10,
        };
    }
    if path.starts_with("/api/auth/") {
        return Budget {
            key: "auth",
            maximum: 300,
        };
    }
    if ["/assets/", "/host/", "/extensions/"]
        .iter()
        .any(|prefix| path.starts_with(prefix))
        && matches!(method, "GET" | "HEAD")
    {
        return Budget {
            key: "assets",
            maximum: 1200,
        };
    }
    // A company often reaches the server from one address: 50 people editing live there
    // send about 1,500 heartbeats a minute at rest, and moving cursors add more. Each
    // member keeps their own budget below (owner decision, backlog #12).
    if path.starts_with("/api/v1/processes/") && path.contains("/document/live/") {
        return Budget {
            key: "live",
            maximum: 15000,
        };
    }
    let read = matches!(method, "GET" | "HEAD")
        || (method == "POST"
            && (matches!(path, "/api/v1/feedback-reports/preview")
                || (path.starts_with("/api/v1/inventory/relations/") && path.ends_with("/check"))
                || (path.starts_with("/api/v1/inventories/")
                    && (path.ends_with("/objects/query")
                        || path.ends_with("/source/discover")
                        || path.ends_with("/source/preview")
                        || path.ends_with("/conversion-check")))));
    if read {
        Budget {
            key: "read",
            maximum: 600,
        }
    } else {
        Budget {
            key: "write",
            maximum: 300,
        }
    }
}
pub(super) fn actor(operation: Operation) -> Budget {
    match operation {
        // Leaving frees a session: it shares the presence budget instead of
        // holding back the next join (owner decision).
        Operation::UpdatePresence | Operation::Leave => Budget {
            key: "live",
            maximum: 1500,
        },
        // Joining is the costly step (transaction, room subscription). 120 a minute
        // lets a presentation move between linked diagrams; per-document session
        // caps (8 per user, 100 in all) and the network envelope stay unchanged.
        Operation::Join | Operation::LiveFrame => Budget {
            key: "join",
            maximum: 120,
        },
        Operation::CreateOdataToken => Budget {
            key: "token",
            maximum: 10,
        },
        _ if operation.writes() => Budget {
            key: "write",
            maximum: 120,
        },
        _ => Budget {
            key: "read",
            maximum: 360,
        },
    }
}
pub(super) fn immutable_asset(path: &str, method: &str) -> bool {
    if !path.starts_with("/assets/") || !matches!(method, "GET" | "HEAD") {
        return false;
    }
    let Some(file) = path.rsplit('/').next() else {
        return false;
    };
    let Some((stem, extension)) = file.rsplit_once('.') else {
        return false;
    };
    if ![
        "js", "mjs", "css", "png", "webp", "avif", "jpg", "jpeg", "svg", "woff", "woff2",
    ]
    .contains(&extension)
    {
        return false;
    }
    let bytes = stem.as_bytes();
    bytes.len() >= 9
        && bytes[bytes.len() - 9] == b'-'
        && bytes[bytes.len() - 8..]
            .iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'-' || *c == b'_')
}
#[cfg(test)]
mod tests {
    #[test]
    fn oidc_network_timeout_is_limited_to_the_three_network_operations() {
        for (method, path) in [
            ("PATCH", "/api/admin/settings/oidc"),
            ("GET", "/api/auth/oidc/start"),
            ("GET", "/api/auth/oidc/callback"),
        ] {
            assert_eq!(super::timeout(path, method).as_secs(), 40);
        }
        for (method, path) in [
            ("POST", "/api/auth/oidc/callback"),
            ("GET", "/api/admin/settings/oidc"),
            ("POST", "/api/auth/login"),
            ("GET", "/api/v1/workspace"),
            ("GET", "/api/auth/oidc/callback/unknown"),
        ] {
            assert_eq!(super::timeout(path, method).as_secs(), 10);
        }
    }
    use super::{Budget, actor, immutable_asset, network};
    use crate::application::request::Operation;
    #[test]
    fn live_envelope_covers_the_verified_actor_without_relaxing_writes_or_login() {
        assert!(
            network("/api/v1/processes/id/document/live/editor", "POST").maximum
                >= actor(Operation::UpdatePresence).maximum
        );
        assert_eq!(
            network("/api/auth/login", "POST"),
            Budget {
                key: "login",
                maximum: 60
            }
        );
        assert_eq!(
            actor(Operation::SaveInventoryObject),
            Budget {
                key: "write",
                maximum: 120
            }
        );
        assert_eq!(
            actor(Operation::Join),
            Budget {
                key: "join",
                maximum: 120
            }
        );
        // Fifty people behind one address, each at their own presence budget, mostly fit.
        assert!(
            network("/api/v1/processes/id/document/live/editor", "POST").maximum
                >= 10 * actor(Operation::UpdatePresence).maximum
        );
        // Leaving never consumes the join budget.
        assert_eq!(actor(Operation::Leave).key, "live");
        // The network envelope still covers every join a verified actor may make.
        assert!(
            network("/api/v1/processes/id/document/live/sessions", "POST").maximum
                >= actor(Operation::Join).maximum
        );
    }
    #[test]
    fn every_workspace_route_has_a_transport_budget_consistent_with_its_operation()
    -> crate::error::Result<()> {
        for route in super::super::routes::routes()? {
            if route.kind != "workspace" {
                continue;
            }
            let actor = actor(route.operation);
            let network = network(&route.path, &route.method.to_uppercase());
            if actor.key == "join" {
                assert_eq!(network.key, "live");
            } else {
                assert_eq!(actor.key, network.key, "{}", route.path);
            }
        }
        Ok(())
    }
    #[test]
    fn only_successful_fingerprinted_build_paths_are_cache_candidates() {
        for path in [
            "/assets/index-abcDEF12.js",
            "/assets/style-12ab-_CD.css",
            "/assets/logo-gkqWVURo.png",
        ] {
            assert!(immutable_asset(path, "GET"));
        }
        for path in [
            "/assets/runtime-config.json",
            "/assets/index.js",
            "/api/v1/variables",
            "/assets/file-abcdefgh.html",
            "/assets/private.js",
            "/assets/föö.js",
            "/",
        ] {
            assert!(!immutable_asset(path, "GET"));
        }
        assert!(!immutable_asset("/assets/index-abcDEF12.js", "POST"));
    }
    #[tokio::test]
    async fn read_exhaustion_does_not_spend_the_write_allowance() -> crate::error::Result<()> {
        let state = crate::composition::State::from_environment().await?;
        let read = actor(Operation::InventoryObjects);
        let write = actor(Operation::SaveInventoryObject);
        for _ in 0..read.maximum {
            state
                .limit(format!("actor:test:{}", read.key), read.maximum)
                .await?;
        }
        assert!(
            state
                .limit(format!("actor:test:{}", read.key), read.maximum)
                .await
                .is_err()
        );
        for _ in 0..write.maximum {
            state
                .limit(format!("actor:test:{}", write.key), write.maximum)
                .await?;
        }
        assert!(
            state
                .limit(format!("actor:test:{}", write.key), write.maximum)
                .await
                .is_err()
        );
        state.close().await;
        Ok(())
    }
}

//! Read-only OData feed: feed token → member scope → readable rows → OData answer.
//! The transport hands over the path below `/odata/v1/`, the query and the credential.
use crate::{
    error::{Error, Kind, Result},
    modules::{
        authorization::public as auth,
        odata::public::{self as odata, Failure, Options, Set},
    },
};
use serde_json::{Value, json};
use uuid::Uuid;

/// Member and organization a feed token stands for.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Principal {
    pub org: Uuid,
    pub user: Uuid,
    pub token: Uuid,
}

#[derive(Debug)]
pub(crate) enum Reply {
    Json(Value),
    Xml(String),
    Count(usize),
    NoContent,
    Failure {
        status: u16,
        code: &'static str,
        message: String,
    },
}
impl From<Failure> for Reply {
    fn from(f: Failure) -> Self {
        Self::Failure {
            status: f.status,
            code: f.code,
            message: f.message,
        }
    }
}
impl From<Error> for Reply {
    fn from(e: Error) -> Self {
        let status = match e.kind {
            Kind::Invalid => 400,
            Kind::Unauthorized => 401,
            Kind::Forbidden => 403,
            Kind::NotFound => 404,
            Kind::Conflict => 409,
            Kind::Expired => 410,
            Kind::TooLarge => 413,
            Kind::UnsupportedMedia => 415,
            Kind::Limited => 429,
            Kind::Unavailable => 503,
            Kind::ExternalRejection(s) => s,
            Kind::Internal => 500,
        };
        Self::Failure {
            status,
            code: e.code,
            message: e.code.to_owned(),
        }
    }
}

/// What a request addresses below the service root.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Resource {
    Service,
    Metadata,
    Collection {
        set: Set,
        count: bool,
    },
    Entity {
        set: Set,
        key: String,
    },
    Navigation {
        set: Set,
        key: String,
        navigation: &'static str,
        count: bool,
    },
}

/// One feed request as the transport received it.
pub(crate) struct Request<'a> {
    /// Path below `/odata/v1/`, still percent-encoded.
    pub path: &'a str,
    /// Raw query string, kept to build the next page's link.
    pub query: &'a str,
    /// Absolute origin of the installation, `https://scalengi.example.com`.
    pub origin: &'a str,
    /// `Prefer: odata.maxpagesize`, already bounded.
    pub maxpagesize: Option<usize>,
}

pub(crate) use odata::preferred_page_size;

fn failure(status: u16, code: &'static str, message: &str) -> Failure {
    Failure::new(status, code, message)
}

/// `catalog/{id}/` narrows the service to one catalog; the rest names a resource.
pub(crate) fn route(path: &str) -> std::result::Result<(Option<Uuid>, Resource), Failure> {
    let decoded = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .map_err(|_| failure(400, "ODATA_INVALID_PATH", "Invalid path"))?;
    let mut rest: &str = &decoded;
    let mut scope = None;
    if let Some(after) = rest.strip_prefix("catalog/") {
        let (id, tail) = after.split_once('/').unwrap_or((after, ""));
        scope = Some(
            Uuid::parse_str(id)
                .ok()
                .filter(|_| id.len() == 36)
                .ok_or_else(|| failure(404, "NOT_FOUND", "Unknown catalog"))?,
        );
        rest = tail;
    }
    let segments: Vec<&str> = rest.split('/').filter(|s| !s.is_empty()).collect();
    let not_found = || failure(404, "NOT_FOUND", "Unknown resource");
    let resource = match segments.as_slice() {
        [] => Resource::Service,
        ["$metadata"] => Resource::Metadata,
        [first, tail @ ..] => {
            let (name, key) = match first.split_once('(') {
                Some((name, key)) => (
                    name,
                    Some(
                        key.strip_suffix(')')
                            .ok_or_else(|| failure(400, "ODATA_INVALID_KEY", "Invalid key"))?,
                    ),
                ),
                None => (*first, None),
            };
            let set = Set::parse(name).ok_or_else(not_found)?;
            match (key, tail) {
                (None, []) => Resource::Collection { set, count: false },
                (None, ["$count"]) => Resource::Collection { set, count: true },
                (Some(key), []) => Resource::Entity {
                    set,
                    key: odata::require_key(key.trim_start_matches("id="))?,
                },
                (Some(key), [nav, more @ ..]) => {
                    let navigation = set
                        .entity()
                        .navigation
                        .iter()
                        .find(|n| n.name == *nav)
                        .ok_or_else(|| {
                            if set.entity().properties.iter().any(|p| p.name == *nav) {
                                failure(
                                    501,
                                    "ODATA_NOT_IMPLEMENTED",
                                    "Property paths are not supported; use $select",
                                )
                            } else {
                                not_found()
                            }
                        })?;
                    let count = match more {
                        [] => false,
                        ["$count"] if navigation.many => true,
                        _ => return Err(not_found()),
                    };
                    Resource::Navigation {
                        set,
                        key: odata::require_key(key.trim_start_matches("id="))?,
                        navigation: navigation.name,
                        count,
                    }
                }
                _ => return Err(not_found()),
            }
        }
    };
    Ok((scope, resource))
}

/// Query pairs, decoded the way a form is (`+` is a space).
fn pairs(query: &str) -> Vec<(String, String)> {
    query
        .split('&')
        .filter(|p| !p.is_empty())
        .map(|p| {
            let (k, v) = p.split_once('=').unwrap_or((p, ""));
            let decode = |s: &str| {
                percent_encoding::percent_decode_str(&s.replace('+', " "))
                    .decode_utf8_lossy()
                    .into_owned()
            };
            (decode(k), decode(v))
        })
        .collect()
}

/// Feed token to member; `None` refuses without telling why.
pub(crate) async fn authenticate(
    pool: &sqlx_postgres::PgPool,
    secret: &str,
) -> Result<Option<Principal>> {
    Ok(odata::resolve(pool, secret)
        .await?
        .map(|(org, user, token)| Principal { org, user, token }))
}

pub(crate) async fn serve(
    pool: &sqlx_postgres::PgPool,
    principal: Principal,
    request: Request<'_>,
) -> Reply {
    match answer(pool, principal, request).await {
        Ok(reply) | Err(reply) => reply,
    }
}

async fn answer(
    pool: &sqlx_postgres::PgPool,
    principal: Principal,
    request: Request<'_>,
) -> std::result::Result<Reply, Reply> {
    let (scope, resource) = route(request.path)?;
    let root = match scope {
        Some(id) => format!("{}/odata/v1/catalog/{id}/", request.origin),
        None => format!("{}/odata/v1/", request.origin),
    };
    let target = match &resource {
        Resource::Collection { set, .. } | Resource::Entity { set, .. } => Some(*set),
        Resource::Navigation {
            set, navigation, ..
        } => set
            .entity()
            .navigation
            .iter()
            .find(|n| n.name == *navigation)
            .map(|n| n.target),
        Resource::Service | Resource::Metadata => None,
    };
    let query = pairs(request.query);
    let mut options = odata::parse(&query, target.map(Set::entity))?;
    options.maxpagesize = request.maxpagesize;
    // A member who left, was deactivated or lost every right is refused here.
    let (mut tx, actor) = auth::scoped_user(pool, principal.user, principal.org, false)
        .await
        .map_err(|e| {
            if e.kind == Kind::Forbidden {
                Reply::from(Error::new(401, "UNAUTHORIZED"))
            } else {
                Reply::from(e)
            }
        })?;
    // A member whose access role no longer reads processes gets the
    // same 401 as a revoked token, on every resource including $metadata.
    if !actor.can("process.read") {
        return Err(Reply::from(Error::new(401, "UNAUTHORIZED")));
    }
    odata::touch(&mut tx, &actor, principal.token).await?;
    if resource == Resource::Metadata {
        // An unknown or unreadable catalogue is refused on $metadata too.
        if scope.is_some() {
            odata::load(&mut tx, &actor, scope).await?;
        }
        tx.commit().await.map_err(Error::from)?;
        return Ok(Reply::Xml(odata::metadata()));
    }
    let feed = odata::load(&mut tx, &actor, scope).await?;
    tx.commit().await.map_err(Error::from)?;
    let context = |fragment: String| format!("{root}$metadata#{fragment}");
    Ok(match resource {
        Resource::Metadata => Reply::Xml(odata::metadata()),
        Resource::Service => Reply::Json(json!({
            "@odata.context": format!("{root}$metadata"),
            "value": Set::ALL.iter().map(|s| json!({"name": s.name(), "kind": "EntitySet", "url": s.name()})).collect::<Vec<_>>(),
        })),
        Resource::Collection { set, count } => {
            let rows = feed.rows(set).iter().collect();
            collection(&feed, set, rows, &options, count, &context, &request)
        }
        Resource::Entity { set, key } => {
            let row = feed
                .find(set, &key)
                .ok_or_else(|| Reply::from(Error::new(404, "NOT_FOUND")))?;
            let mut value = odata::shape(&feed, set.entity(), row, &options);
            value["@odata.context"] = json!(context(odata::context(set, &options, true)));
            Reply::Json(value)
        }
        Resource::Navigation {
            set,
            key,
            navigation,
            count,
        } => {
            let source = feed
                .find(set, &key)
                .ok_or_else(|| Reply::from(Error::new(404, "NOT_FOUND")))?;
            let navigation = set
                .entity()
                .navigation
                .iter()
                .find(|n| n.name == navigation)
                .ok_or_else(|| Reply::from(Error::internal()))?;
            let targets = feed.follow(source, navigation);
            if navigation.many {
                collection(
                    &feed,
                    navigation.target,
                    targets,
                    &options,
                    count,
                    &context,
                    &request,
                )
            } else {
                match targets.first() {
                    None => Reply::NoContent,
                    Some(row) => {
                        let mut value =
                            odata::shape(&feed, navigation.target.entity(), row, &options);
                        value["@odata.context"] =
                            json!(context(odata::context(navigation.target, &options, true)));
                        Reply::Json(value)
                    }
                }
            }
        }
    })
}

#[allow(clippy::too_many_arguments)]
fn collection(
    feed: &odata::Feed,
    set: Set,
    rows: Vec<&serde_json::Map<String, Value>>,
    options: &Options,
    count_only: bool,
    context: &dyn Fn(String) -> String,
    request: &Request<'_>,
) -> Reply {
    let page = odata::page(rows, options);
    if count_only {
        return Reply::Count(page.count);
    }
    let mut body = serde_json::Map::new();
    body.insert(
        "@odata.context".into(),
        json!(context(odata::context(set, options, false))),
    );
    if options.count {
        body.insert("@odata.count".into(), json!(page.count));
    }
    body.insert(
        "value".into(),
        Value::Array(
            page.rows
                .iter()
                .map(|r| odata::shape(feed, set.entity(), r, options))
                .collect(),
        ),
    );
    if let Some(next) = page.next {
        let mut query: Vec<&str> = request
            .query
            .split('&')
            .filter(|p| {
                !p.is_empty() && !p.starts_with("$skiptoken=") && !p.starts_with("%24skiptoken=")
            })
            .collect();
        let token = format!("$skiptoken={next}");
        query.push(&token);
        body.insert(
            "@odata.nextLink".into(),
            json!(format!(
                "{}/odata/v1/{}?{}",
                request.origin,
                request.path,
                query.join("&")
            )),
        );
    }
    Reply::Json(Value::Object(body))
}

#[cfg(test)]
mod tests {
    use super::{Resource, Set, pairs, route};

    #[test]
    fn routes_cover_service_sets_keys_and_navigation() {
        let id = "00000000-0000-4000-8000-000000000012";
        let ok = |p: &str| route(p).unwrap_or_else(|e| panic!("{p}: {e:?}"));
        assert_eq!(ok(""), (None, Resource::Service));
        assert_eq!(ok("$metadata").1, Resource::Metadata);
        assert_eq!(
            ok("Diagrams").1,
            Resource::Collection {
                set: Set::Diagrams,
                count: false
            }
        );
        assert_eq!(
            ok("Diagrams/$count").1,
            Resource::Collection {
                set: Set::Diagrams,
                count: true
            }
        );
        assert_eq!(
            ok(&format!("Catalogs({id})")).1,
            Resource::Entity {
                set: Set::Catalogs,
                key: id.into()
            }
        );
        assert_eq!(
            ok(&format!("Catalogs('{id}')/Diagrams")).1,
            Resource::Navigation {
                set: Set::Catalogs,
                key: id.into(),
                navigation: "Diagrams",
                count: false
            }
        );
        let (scope, resource) = ok(&format!("catalog/{id}/Diagrams%28{id}%29/Children/$count"));
        assert_eq!(scope.map(|s| s.to_string()), Some(id.to_owned()));
        assert_eq!(
            resource,
            Resource::Navigation {
                set: Set::Diagrams,
                key: id.into(),
                navigation: "Children",
                count: true
            }
        );
        for (path, status) in [
            ("Processes", 404),
            ("Diagrams(12)", 400),
            (&format!("Diagrams({id})/Owner") as &str, 404),
            (&format!("Diagrams({id})/name"), 501),
            (&format!("Diagrams({id})/Parent/$count"), 404),
            ("catalog/nope/Diagrams", 404),
        ] {
            assert_eq!(route(path).err().map(|e| e.status), Some(status), "{path}");
        }
    }

    #[test]
    fn query_pairs_decode_like_a_form() {
        assert_eq!(
            pairs("%24filter=status%20eq%20%27active%27&$top=5&a+b=c+d"),
            vec![
                ("$filter".into(), "status eq 'active'".into()),
                ("$top".into(), "5".into()),
                ("a b".into(), "c d".into())
            ]
        );
    }
}

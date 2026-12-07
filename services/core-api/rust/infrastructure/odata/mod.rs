//! OData v4/v2 JSON client for inventory sources. HTTPS to public addresses only,
//! no redirect, no proxy, bounded time and size; errors are stable codes that never
//! carry a remote body or a credential.
mod guard;
mod xml;
use reqwest::{StatusCode, Url};
use serde_json::{Map, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};
use xml::Event;

pub(crate) use guard::permitted;

pub(crate) const PAGE_BYTES: usize = 5 * 1024 * 1024;
pub(crate) const MAX_PAGES: usize = 1000;

/// A stable error code, plus a short safe detail (an HTTP status, a property name).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Failure {
    pub code: &'static str,
    pub detail: Option<String>,
}
impl Failure {
    pub fn new(code: &'static str) -> Self {
        Self { code, detail: None }
    }
    pub fn with(code: &'static str, detail: impl Into<String>) -> Self {
        let mut detail: String = detail.into();
        detail.truncate(
            (0..=200.min(detail.len()))
                .rev()
                .find(|i| detail.is_char_boundary(*i))
                .unwrap_or(0),
        );
        Self {
            code,
            detail: Some(detail),
        }
    }
}

pub(crate) enum Credentials {
    None,
    Basic { username: String, password: String },
    Bearer(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Property {
    pub name: String,
    pub kind: String,
    pub nullable: bool,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct EntitySet {
    pub name: String,
    pub entity_type: String,
    pub key: Vec<String>,
    pub properties: Vec<Property>,
}

pub(crate) struct Page {
    pub rows: Vec<Map<String, Value>>,
    pub next: Option<Url>,
}

#[derive(Clone)]
pub(crate) struct Client {
    http: reqwest::Client,
    local: bool,
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str() == b.host_str()
        && a.port_or_known_default() == b.port_or_known_default()
}

impl Client {
    /// `local`: http and loopback for local recipes only; refused in production by the config.
    pub fn new(local: bool) -> crate::error::Result<Self> {
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .dns_resolver(Arc::new(guard::Guard { local }))
            .https_only(!local)
            .user_agent("Scalengi-OData/1")
            .build()
            .map_err(|_| crate::error::Error::internal())?;
        Ok(Self { http, local })
    }
    /// The service root, normalized with a trailing slash.
    pub fn service(&self, value: &str) -> Result<Url, Failure> {
        let mut url = Url::parse(value.trim()).map_err(|_| Failure::new("ODATA_URL_INVALID"))?;
        if url.scheme() != "https" && !(self.local && url.scheme() == "http") {
            return Err(Failure::new("ODATA_HTTPS_REQUIRED"));
        }
        if !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || url.query().is_some()
            || value.len() > 2000
        {
            return Err(Failure::new("ODATA_URL_INVALID"));
        }
        let host = url
            .host_str()
            .ok_or_else(|| Failure::new("ODATA_URL_INVALID"))?;
        if let Ok(ip) = host
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            && !permitted(ip, self.local)
        {
            return Err(Failure::new("ODATA_ADDRESS_REFUSED"));
        }
        if !url.path().ends_with('/') {
            let path = format!("{}/", url.path());
            url.set_path(&path);
        }
        Ok(url)
    }
    async fn get(
        &self,
        url: &Url,
        credentials: &Credentials,
        accept: &str,
        timeout: Duration,
    ) -> Result<Vec<u8>, Failure> {
        let mut request = self.http.get(url.clone()).header("accept", accept);
        request = match credentials {
            Credentials::None => request,
            Credentials::Basic { username, password } => {
                request.basic_auth(username, Some(password))
            }
            Credentials::Bearer(token) => request.bearer_auth(token),
        };
        let exchange = async {
            let mut response = request.send().await.map_err(|error| {
                let mut source: Option<&dyn std::error::Error> = Some(&error);
                while let Some(current) = source {
                    if current.is::<guard::Refused>() {
                        return Failure::new("ODATA_ADDRESS_REFUSED");
                    }
                    source = current.source();
                }
                if error.is_timeout() {
                    Failure::new("ODATA_TIMEOUT")
                } else {
                    Failure::new("ODATA_UNREACHABLE")
                }
            })?;
            let status = response.status();
            if status.is_redirection() {
                return Err(Failure::new("ODATA_REDIRECT_REFUSED"));
            }
            if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
                return Err(Failure::with(
                    "ODATA_AUTH_FAILED",
                    status.as_u16().to_string(),
                ));
            }
            if !status.is_success() {
                return Err(Failure::with(
                    "ODATA_HTTP_ERROR",
                    status.as_u16().to_string(),
                ));
            }
            if response
                .content_length()
                .is_some_and(|length| length > PAGE_BYTES as u64)
            {
                return Err(Failure::new("ODATA_PAGE_TOO_LARGE"));
            }
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| Failure::new("ODATA_UNREACHABLE"))?
            {
                if body.len() + chunk.len() > PAGE_BYTES {
                    return Err(Failure::new("ODATA_PAGE_TOO_LARGE"));
                }
                body.extend_from_slice(&chunk);
            }
            Ok(body)
        };
        tokio::time::timeout(timeout, exchange)
            .await
            .map_err(|_| Failure::new("ODATA_TIMEOUT"))?
    }
    pub async fn metadata(
        &self,
        service: &Url,
        credentials: &Credentials,
        timeout: Duration,
    ) -> Result<Vec<EntitySet>, Failure> {
        let url = service
            .join("$metadata")
            .map_err(|_| Failure::new("ODATA_URL_INVALID"))?;
        let body = self
            .get(&url, credentials, "application/xml", timeout)
            .await?;
        let text =
            std::str::from_utf8(&body).map_err(|_| Failure::new("ODATA_METADATA_INVALID"))?;
        parse_metadata(text)
    }
    /// First page of an entity set, `$select` limited to the given properties.
    pub fn entity_url(
        service: &Url,
        entity_set: &str,
        select: &[String],
        top: Option<u32>,
    ) -> Result<Url, Failure> {
        let mut url = service
            .join(entity_set)
            .map_err(|_| Failure::new("ODATA_URL_INVALID"))?;
        // Names are checked by the contract: letters, digits, `_` and `.` only.
        let mut query = format!("$select={}", select.join(","));
        if let Some(top) = top {
            query.push_str(&format!("&$top={top}"));
        }
        url.set_query(Some(&query));
        Ok(url)
    }
    pub async fn page(
        &self,
        service: &Url,
        url: &Url,
        credentials: &Credentials,
        timeout: Duration,
    ) -> Result<Page, Failure> {
        let body = self
            .get(url, credentials, "application/json", timeout)
            .await?;
        let page = parse_page(&body, url)?;
        if let Some(next) = &page.next
            && !same_origin(next, service)
        {
            return Err(Failure::new("ODATA_NEXT_LINK_REFUSED"));
        }
        Ok(page)
    }
}

fn parse_page(body: &[u8], current: &Url) -> Result<Page, Failure> {
    let invalid = || Failure::new("ODATA_INVALID_RESPONSE");
    let value: Value = serde_json::from_slice(body).map_err(|_| invalid())?;
    let (rows, next) = if let Some(rows) = value.get("value") {
        (
            rows,
            value.get("@odata.nextLink").or(value.get("odata.nextLink")),
        )
    } else if let Some(d) = value.get("d") {
        match d.get("results") {
            Some(rows) => (rows, d.get("__next")),
            None => (d, None),
        }
    } else {
        return Err(invalid());
    };
    let rows = rows
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .map(|row| row.as_object().cloned().ok_or_else(invalid))
        .collect::<Result<Vec<_>, _>>()?;
    let next = match next {
        None | Some(Value::Null) => None,
        Some(Value::String(link)) => Some(current.join(link).map_err(|_| invalid())?),
        Some(_) => return Err(invalid()),
    };
    Ok(Page { rows, next })
}

#[derive(Default)]
struct EntityType {
    base: Option<String>,
    key: Vec<String>,
    properties: Vec<Property>,
}

pub(crate) fn parse_metadata(text: &str) -> Result<Vec<EntitySet>, Failure> {
    let invalid = || Failure::new("ODATA_METADATA_INVALID");
    let events = xml::events(text)?;
    // Stack of open element names; schemas declare namespace and alias.
    let mut stack: Vec<String> = Vec::new();
    let mut prefixes: Vec<String> = Vec::new();
    let mut types: HashMap<String, EntityType> = HashMap::new();
    let mut current: Option<String> = None;
    let mut sets: Vec<(String, String)> = Vec::new();
    for event in events {
        match event {
            Event::Start {
                name,
                attributes,
                empty,
            } => {
                let parent = stack.last().map(String::as_str);
                let attr = |key: &str| attributes.get(key).cloned();
                match name.as_str() {
                    "Schema" => {
                        prefixes.push(attr("Namespace").ok_or_else(invalid)?);
                    }
                    "EntityType" => {
                        let namespace = prefixes.last().ok_or_else(invalid)?;
                        let qualified =
                            format!("{namespace}.{}", attr("Name").ok_or_else(invalid)?);
                        types.insert(
                            qualified.clone(),
                            EntityType {
                                base: attr("BaseType"),
                                ..EntityType::default()
                            },
                        );
                        current = Some(qualified);
                    }
                    "PropertyRef" if parent == Some("Key") => {
                        if let Some(t) = current.as_ref().and_then(|c| types.get_mut(c)) {
                            t.key.push(attr("Name").ok_or_else(invalid)?);
                        }
                    }
                    "Property" if parent == Some("EntityType") => {
                        if let Some(t) = current.as_ref().and_then(|c| types.get_mut(c)) {
                            t.properties.push(Property {
                                name: attr("Name").ok_or_else(invalid)?,
                                kind: attr("Type").ok_or_else(invalid)?,
                                nullable: attr("Nullable").is_none_or(|v| v != "false"),
                            });
                        }
                    }
                    "EntitySet" if parent == Some("EntityContainer") => {
                        sets.push((
                            attr("Name").ok_or_else(invalid)?,
                            attr("EntityType").ok_or_else(invalid)?,
                        ));
                    }
                    _ => {}
                }
                if !empty {
                    stack.push(name);
                }
            }
            Event::End => {
                if let Some(name) = stack.pop() {
                    if name == "EntityType" {
                        current = None;
                    }
                    if name == "Schema" {
                        prefixes.pop();
                    }
                }
            }
        }
    }
    let resolve = |reference: &str| -> Option<&EntityType> {
        types.get(reference).or_else(|| {
            let (_, local) = reference.rsplit_once('.')?;
            let mut found = types
                .iter()
                .filter(|(name, _)| name.rsplit_once('.').map(|(_, l)| l) == Some(local));
            let first = found.next()?;
            // An ambiguous local name across schemas is not guessed.
            found.next().is_none().then_some(first.1)
        })
    };
    let mut result = Vec::new();
    for (name, reference) in sets.into_iter().take(500) {
        let Some(mut entity) = resolve(&reference) else {
            continue;
        };
        let mut key = entity.key.clone();
        let mut properties = entity.properties.clone();
        for _ in 0..10 {
            let Some(base) = entity.base.as_deref().and_then(resolve) else {
                break;
            };
            if key.is_empty() {
                key = base.key.clone();
            }
            let mut inherited = base.properties.clone();
            inherited.extend(properties);
            properties = inherited;
            entity = base;
        }
        properties.truncate(500);
        result.push(EntitySet {
            name,
            entity_type: reference,
            key,
            properties,
        });
    }
    result.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::{Client, parse_metadata, parse_page};
    use reqwest::Url;

    const V4: &str = r#"<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Demo.Model" Alias="Self" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Base"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32" Nullable="false"/></EntityType>
      <EntityType Name="Application" BaseType="Self.Base">
        <Property Name="Name" Type="Edm.String"/>
        <Property Name="Cost" Type="Edm.Decimal"/>
        <Property Name="Active" Type="Edm.Boolean"/>
        <Property Name="Address" Type="Demo.Model.Address"/>
        <NavigationProperty Name="Owner" Type="Demo.Model.Person"/>
      </EntityType>
      <ComplexType Name="Address"><Property Name="City" Type="Edm.String"/></ComplexType>
      <EntityContainer Name="Container">
        <EntitySet Name="Applications" EntityType="Self.Application"/>
        <EntitySet Name="Unknown" EntityType="Other.Thing"/>
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>"#;

    #[test]
    fn reads_entity_sets_keys_and_inherited_properties() {
        let sets = parse_metadata(V4).unwrap_or_default();
        assert_eq!(sets.len(), 1);
        let set = &sets[0];
        assert_eq!(set.name, "Applications");
        assert_eq!(set.key, vec!["ID"]);
        let names: Vec<_> = set.properties.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["ID", "Name", "Cost", "Active", "Address"]);
        assert!(!set.properties[0].nullable);
        assert!(parse_metadata("<!DOCTYPE x><Edmx/>").is_err());
    }

    #[test]
    fn reads_v4_and_v2_pages_with_their_next_links() {
        let current = Url::parse("https://example.org/svc/Applications?$select=ID")
            .unwrap_or_else(|_| panic!());
        let page = parse_page(
            br#"{"@odata.context":"x","value":[{"ID":1}],"@odata.nextLink":"Applications?$skiptoken=1"}"#,
            &current,
        )
        .unwrap_or_else(|_| panic!("v4"));
        assert_eq!(page.rows.len(), 1);
        assert_eq!(
            page.next.map(|u| u.to_string()).as_deref(),
            Some("https://example.org/svc/Applications?$skiptoken=1")
        );
        let page = parse_page(
            br#"{"d":{"results":[{"ID":1},{"ID":2}],"__next":null}}"#,
            &current,
        )
        .unwrap_or_else(|_| panic!("v2"));
        assert_eq!(page.rows.len(), 2);
        assert!(page.next.is_none());
        assert!(parse_page(br#"{"value":[1]}"#, &current).is_err());
        assert!(parse_page(b"<html/>", &current).is_err());
    }

    #[test]
    fn validates_service_urls() {
        let strict = Client::new(false).unwrap_or_else(|_| panic!());
        let local = Client::new(true).unwrap_or_else(|_| panic!());
        assert_eq!(
            strict
                .service("http://example.org/svc")
                .err()
                .map(|f| f.code),
            Some("ODATA_HTTPS_REQUIRED")
        );
        assert_eq!(
            strict
                .service("https://u:p@example.org/svc")
                .err()
                .map(|f| f.code),
            Some("ODATA_URL_INVALID")
        );
        assert_eq!(
            strict
                .service("https://127.0.0.1/svc")
                .err()
                .map(|f| f.code),
            Some("ODATA_ADDRESS_REFUSED")
        );
        assert_eq!(
            strict.service("https://[::1]/svc").err().map(|f| f.code),
            Some("ODATA_ADDRESS_REFUSED")
        );
        assert_eq!(
            local.service("http://10.0.0.1/svc").err().map(|f| f.code),
            Some("ODATA_ADDRESS_REFUSED")
        );
        assert_eq!(
            strict
                .service("https://example.org/svc")
                .map(|u| u.to_string())
                .ok()
                .as_deref(),
            Some("https://example.org/svc/")
        );
        assert!(local.service("http://127.0.0.1:9/svc/").is_ok());
        let url = Client::entity_url(
            &Url::parse("https://example.org/svc/").unwrap_or_else(|_| panic!()),
            "Applications",
            &["ID".into(), "Name".into()],
            Some(20),
        )
        .map(|u| u.to_string())
        .unwrap_or_default();
        assert_eq!(
            url,
            "https://example.org/svc/Applications?$select=ID,Name&$top=20"
        );
    }
}

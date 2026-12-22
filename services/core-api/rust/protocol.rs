//! Immutable validation metadata generated from public, versioned package exports.
use crate::error::{Error, Result};
use crate::extension::{Budget, Extension, ExtensionManifest, ExtensionRoute, Hooks};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
struct Installed {
    extension: Arc<dyn Extension>,
    manifest: &'static ExtensionManifest,
}
pub struct Protocol {
    pub metadata: Value,
    validators: HashMap<String, jsonschema::Validator>,
    shapes: HashMap<String, usize>,
    responses: HashMap<String, String>,
    installed: Vec<Installed>,
    route_owners: HashMap<&'static str, usize>,
    endpoints: std::collections::HashSet<(String, String)>,
    /// Extension points of the services behind the gateway, attached once at startup.
    remote_hooks: std::sync::OnceLock<Arc<dyn Hooks>>,
}
impl Protocol {
    pub fn load() -> Result<Self> {
        Self::compose(Vec::new())
    }
    /// Fails closed on a duplicate identifier, schema or operation and on a missing dependency.
    pub fn compose(extensions: Vec<Arc<dyn Extension>>) -> Result<Self> {
        Self::compose_with(extensions, &[])
    }
    /// `remote`: identifiers of the extension services configured behind the gateway.
    /// They count as installed for the organization switches, and may not be composed twice.
    pub(crate) fn compose_with(
        extensions: Vec<Arc<dyn Extension>>,
        remote: &[String],
    ) -> Result<Self> {
        let mut metadata: Value = serde_json::from_str(include_str!("../protocol/modeling.json"))?;
        let mut installed = Vec::new();
        for extension in extensions {
            // Composition happens once per process: routes live as long as the router.
            let manifest: &'static ExtensionManifest =
                Box::leak(Box::new(serde_json::from_str(extension.manifest())?));
            let schemas: serde_json::Map<String, Value> =
                serde_json::from_str(extension.schemas())?;
            let target = metadata["schemas"]
                .as_object_mut()
                .ok_or_else(Error::internal)?;
            for (name, schema) in schemas {
                if target.insert(name, schema).is_some() {
                    return Err(Error::internal());
                }
            }
            installed.push(Installed {
                extension,
                manifest,
            });
        }
        let ids: Vec<String> = installed
            .iter()
            .map(|i| i.manifest.id.clone())
            .chain(remote.iter().cloned())
            .collect();
        let unique: std::collections::HashSet<_> = ids.iter().collect();
        if unique.len() != ids.len() {
            return Err(Error::internal());
        }
        crate::editions::install(ids.clone());
        for item in &installed {
            if item
                .manifest
                .depends_on
                .iter()
                .any(|dependency| !crate::editions::compiled(dependency))
            {
                return Err(Error::internal());
            }
        }
        let mut validators = HashMap::new();
        for (name, schema) in metadata["schemas"]
            .as_object()
            .ok_or_else(Error::internal)?
        {
            validators.insert(
                name.clone(),
                jsonschema::options()
                    .should_validate_formats(true)
                    .build(schema)
                    .map_err(|_| Error::internal())?,
            );
        }
        let shapes = metadata["shapes"]
            .as_array()
            .ok_or_else(Error::internal)?
            .iter()
            .enumerate()
            .map(|(index, shape)| {
                Ok((
                    shape["id"].as_str().ok_or_else(Error::internal)?.to_owned(),
                    index,
                ))
            })
            .collect::<Result<HashMap<_, _>>>()?;
        let routes: Value = serde_json::from_str(include_str!("../protocol/routes.json"))?;
        let mut responses = HashMap::new();
        let mut endpoints = std::collections::HashSet::new();
        for route in routes.as_array().ok_or_else(Error::internal)? {
            endpoints.insert((
                string(route, "path")?.to_owned(),
                string(route, "method")?.to_owned(),
            ));
            let operation = string(route, "operation")?;
            let schema = string(route, "response")?;
            if !validators.contains_key(schema)
                || responses
                    .insert(operation.to_owned(), schema.to_owned())
                    .is_some()
            {
                return Err(Error::internal());
            }
        }
        let mut route_owners = HashMap::new();
        for (index, item) in installed.iter().enumerate() {
            for route in &item.manifest.routes {
                if !validators.contains_key(&route.response)
                    || route
                        .input
                        .as_ref()
                        .is_some_and(|input| !validators.contains_key(input))
                    || responses
                        .insert(route.operation.clone(), route.response.clone())
                        .is_some()
                {
                    return Err(Error::internal());
                }
                route_owners.insert(route.operation.as_str(), index);
                endpoints.insert((route.path.clone(), route.method.clone()));
            }
        }
        Ok(Self {
            responses,
            metadata,
            validators,
            shapes,
            installed,
            route_owners,
            endpoints,
            remote_hooks: std::sync::OnceLock::new(),
        })
    }
    /// Path patterns and lowercase methods served by this process.
    pub(crate) fn endpoints(&self) -> &std::collections::HashSet<(String, String)> {
        &self.endpoints
    }
    pub(crate) fn attach(&self, hooks: Arc<dyn Hooks>) {
        let _ = self.remote_hooks.set(hooks);
    }
    /// Extensions composed in process first, then the services behind the gateway.
    pub(crate) fn hooks(&self) -> Vec<Arc<dyn Hooks>> {
        self.installed
            .iter()
            .map(|item| -> Arc<dyn Hooks> { item.extension.clone() })
            .chain(self.remote_hooks.get().cloned())
            .collect()
    }
    pub(crate) fn extensions(&self) -> impl Iterator<Item = &Arc<dyn Extension>> {
        self.installed.iter().map(|item| &item.extension)
    }
    pub(crate) fn manifests(&self) -> impl Iterator<Item = &'static ExtensionManifest> + '_ {
        self.installed.iter().map(|item| item.manifest)
    }
    /// Permissions an access role may grant (ADR 0032): the Core's, then each extension's.
    pub(crate) fn permissions(&self) -> Vec<String> {
        let mut known: Vec<String> = crate::modules::authorization::public::CORE_PERMISSIONS
            .iter()
            .map(|key| (*key).to_owned())
            .collect();
        for key in self
            .manifests()
            .flat_map(|manifest| manifest.permissions.iter())
        {
            if !known.contains(key) {
                known.push(key.clone());
            }
        }
        known
    }
    /// Each extension composed in process, with the directory of its built interface.
    pub(crate) fn installed_web(
        &self,
    ) -> impl Iterator<Item = (&'static ExtensionManifest, Option<std::path::PathBuf>)> + '_ {
        self.installed
            .iter()
            .map(|item| (item.manifest, item.extension.web_root()))
    }
    pub(crate) fn extension_routes(&self) -> impl Iterator<Item = &'static ExtensionRoute> + '_ {
        self.manifests().flat_map(|manifest| manifest.routes.iter())
    }
    pub(crate) fn extension_tables(&self) -> Vec<String> {
        self.manifests()
            .flat_map(|manifest| manifest.tables.iter().cloned())
            .collect()
    }
    pub(crate) fn extension_versions(&self) -> Vec<(String, String)> {
        self.manifests()
            .flat_map(|manifest| {
                manifest
                    .migrations
                    .iter()
                    .map(|entry| (manifest.id.clone(), entry.version.clone()))
            })
            .collect()
    }
    pub(crate) fn extension(&self, route: &ExtensionRoute) -> Result<&Arc<dyn Extension>> {
        let index = self
            .route_owners
            .get(route.operation.as_str())
            .ok_or_else(Error::internal)?;
        Ok(&self.installed[*index].extension)
    }
    pub(crate) fn network_budget(&self, path: &str, method: &str) -> Option<Budget> {
        self.extensions()
            .find_map(|extension| extension.network_budget(path, method))
    }
    /// Fail a malformed server projection before COMMIT, with no data in the error.
    pub fn response(&self, operation: &str, value: &mut Value) -> Result<()> {
        let schema = self.responses.get(operation).ok_or_else(Error::internal)?;
        defaults(value, &self.metadata["schemas"][schema]);
        self.validate(schema, value).map_err(|_| Error::internal())
    }
    pub fn validate(&self, name: &str, value: &Value) -> Result<()> {
        if !self
            .validators
            .get(name)
            .ok_or_else(Error::internal)?
            .is_valid(value)
        {
            return Err(Error::invalid());
        }
        Ok(())
    }
    /// No semver range: only producers whose native corpus has been verified.
    pub fn accepts_document_package(&self, version: &Value) -> bool {
        self.metadata["documentPackageVersions"]
            .as_array()
            .is_some_and(|versions| versions.contains(version))
    }
    /// Checks an input against its contract schema, then reads it as a typed value.
    /// A value that passes the schema but not the type is an internal mismatch
    /// between the contract and the Core, not the caller's error.
    pub(crate) fn typed<T: serde::de::DeserializeOwned>(
        &self,
        name: &str,
        value: Value,
    ) -> Result<T> {
        Self::read(self.input(name, value)?)
    }
    /// The second half of `typed`, for a write that also hashes the value it received.
    pub(crate) fn read<T: serde::de::DeserializeOwned>(value: Value) -> Result<T> {
        serde_json::from_value(value).map_err(|_| Error::internal())
    }
    pub fn input(&self, name: &str, mut value: Value) -> Result<Value> {
        let schema = &self.metadata["schemas"][name];
        if let Some(props) = schema["properties"].as_object()
            && let Some(obj) = value.as_object_mut()
        {
            for (k, p) in props {
                if !obj.contains_key(k)
                    && let Some(v) = p.get("default")
                {
                    obj.insert(k.clone(), v.clone());
                }
                if (["name", "description", "search", "displayName"].contains(&k.as_str())
                    || (matches!(name, "caseStart" | "caseCommand")
                        && ["reference", "comment"].contains(&k.as_str())))
                    && let Some(s) = obj.get(k).and_then(Value::as_str)
                {
                    obj.insert(k.clone(), Value::String(s.trim().to_owned()));
                }
            }
        }
        self.validate(name, &value)?;
        // Zod refinements are not expressible by its JSON Schema exporter.
        if ["catalogInput", "catalogUpdate"].contains(&name) {
            unique(
                value["libraryKeys"].as_array().ok_or_else(Error::invalid)?,
                self.metadata["catalogLibraryFamilies"]
                    .as_object()
                    .ok_or_else(Error::invalid)?
                    .len(),
            )?;
        }
        if ["permissionInput", "processPermissionInput"].contains(&name)
            && value["userId"].is_null() == value["roleId"].is_null()
        {
            return Err(Error::invalid());
        }
        if name == "collaborationUpdateInput" {
            unique(
                value["presence"]["selectedElementIds"]
                    .as_array()
                    .ok_or_else(Error::invalid)?,
                1000,
            )?;
            if let Some(v) = value.get("lockIds") {
                unique(v.as_array().ok_or_else(Error::invalid)?, 1000)?;
            }
        }
        Ok(value)
    }
    /// A document declares a non-empty, unique subset of supported exact pack versions.
    pub fn accepts_libraries(&self, value: &Value) -> bool {
        let Some(libraries) = value.as_array() else {
            return false;
        };
        let Some(known) = self.metadata["libraries"].as_array() else {
            return false;
        };
        let mut seen = std::collections::HashSet::new();
        !libraries.is_empty()
            && libraries.len() <= known.len()
            && libraries.iter().all(|library| {
                library["id"].as_str().is_some_and(|id| seen.insert(id)) && known.contains(library)
            })
    }
    pub fn declares_shapes(&self, libraries: &Value, document: &Value) -> bool {
        self.accepts_libraries(libraries)
            && document["nodes"].as_array().is_some_and(|nodes| {
                nodes.iter().all(|node| {
                    node["shapeId"]
                        .as_str()
                        .and_then(|id| id.split_once(':'))
                        .is_some_and(|(family, _)| {
                            libraries
                                .as_array()
                                .is_some_and(|items| items.iter().any(|item| item["id"] == family))
                        })
                })
            })
    }
    pub fn required_libraries(&self, previous: &Value, document: &Value) -> Result<Value> {
        let mut libraries = previous.as_array().ok_or_else(Error::invalid)?.clone();
        let known = self.metadata["libraries"]
            .as_array()
            .ok_or_else(Error::internal)?;
        for node in document["nodes"].as_array().ok_or_else(Error::invalid)? {
            let family = string(node, "shapeId")?
                .split_once(':')
                .ok_or_else(Error::invalid)?
                .0;
            if !libraries.iter().any(|item| item["id"] == family) {
                libraries.push(
                    known
                        .iter()
                        .find(|item| item["id"] == family)
                        .ok_or_else(Error::invalid)?
                        .clone(),
                );
            }
        }
        Ok(Value::Array(libraries))
    }
    pub fn shape(&self, id: &str) -> Option<&Value> {
        self.metadata["shapes"]
            .as_array()?
            .get(*self.shapes.get(id)?)
    }
}
pub fn unique(items: &[Value], limit: usize) -> Result<()> {
    let mut seen = std::collections::HashSet::new();
    if items.len() > limit || items.iter().any(|v| !seen.insert(v.to_string())) {
        return Err(Error::invalid());
    }
    Ok(())
}

pub fn normalize(value: &Value) -> Result<Value> {
    Ok(serde_json::from_slice(&serde_json_canonicalizer::to_vec(
        value,
    )?)?)
}

impl crate::domain::ShapeRegistry for Protocol {
    fn shape(&self, id: &str) -> Option<&Value> {
        self.shape(id)
    }
}

pub fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key].as_str().ok_or_else(Error::invalid)
}

// Public Zod contracts apply defaults while parsing output (e.g. legacy themeColor).
// Apply the same declared defaults recursively; unknown fields are still rejected.
fn defaults(value: &mut Value, schema: &Value) {
    // A nullable object (`anyOf: [object, null]`) takes the defaults of its object branch.
    if let Some(branches) = schema["anyOf"].as_array() {
        let kind = match value {
            Value::Object(_) => "object",
            Value::Array(_) => "array",
            _ => return,
        };
        if let Some(branch) = branches.iter().find(|branch| branch["type"] == kind) {
            defaults(value, branch);
        }
        return;
    }
    if let (Some(object), Some(properties)) =
        (value.as_object_mut(), schema["properties"].as_object())
    {
        for (key, field) in properties {
            if !object.contains_key(key)
                && let Some(default) = field.get("default")
            {
                object.insert(key.clone(), default.clone());
            }
            if let Some(value) = object.get_mut(key) {
                defaults(value, field);
            }
        }
    } else if let Some(items) = value.as_array_mut() {
        for value in items {
            defaults(value, &schema["items"]);
        }
    }
}

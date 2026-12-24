//! Application boundary: rights, use-case orchestration, transaction and durable commit.
use super::request::{Command, Operation};
use crate::context::{EditorContext, Session};
use crate::domain::modeling;
pub(crate) use crate::modules::organization::public::{BrandingImage, DEFAULT_TOOL_NAME};
use crate::{
    error::{Error, Result},
    infrastructure::database as db,
    modules::{
        authorization::public as auth, collaboration::public as collaboration,
        documents::public as documents, organization::public as org,
    },
    protocol::{Protocol, string},
};
use serde_json::{Value, json};
use std::sync::Arc;
use uuid::Uuid;
#[derive(Clone)]
pub(crate) struct Workspace {
    pool: sqlx_postgres::PgPool,
    temporary: crate::infrastructure::collaboration::Temporary,
    protocol: Arc<Protocol>,
    /// Wakes the delivery of extension events right after the commit that wrote one.
    events: Arc<tokio::sync::Notify>,
    /// OData client, secret key and runner wake-up; absent without configuration.
    connectors: Option<Arc<super::inventory_sources::Connectors>>,
    /// Organization branding the pages served before sign-in.
    branding_organization: Option<Uuid>,
    /// Installed version and last known release.
    releases: Arc<super::releases::Releases>,
    /// Storage quota per organization; none until configured.
    storage: Arc<super::storage::Quota>,
    /// Language of a new organization whose creator names none.
    default_locale: &'static str,
}
impl Workspace {
    pub fn new(
        pool: sqlx_postgres::PgPool,
        protocol: Arc<Protocol>,
        temporary: crate::infrastructure::collaboration::Temporary,
        releases: Arc<super::releases::Releases>,
    ) -> Self {
        Self {
            pool,
            protocol,
            temporary,
            events: Arc::default(),
            connectors: None,
            branding_organization: None,
            releases,
            storage: Arc::new(super::storage::Quota::new(None)),
            default_locale: "en",
        }
    }
    pub fn with_default_locale(mut self, locale: &'static str) -> Self {
        self.default_locale = locale;
        self
    }
    pub fn with_storage_limit(mut self, limit: Option<u64>) -> Self {
        self.storage = Arc::new(super::storage::Quota::new(limit));
        self
    }
    pub(crate) fn with_connectors(
        mut self,
        connectors: Arc<super::inventory_sources::Connectors>,
    ) -> Self {
        self.connectors = Some(connectors);
        self
    }
    /// One round of inventory source runs.
    pub(crate) async fn run_sources(&self) -> Result<()> {
        match &self.connectors {
            Some(connectors) => super::inventory_sources::run_due(&self.pool, connectors).await,
            None => Ok(()),
        }
    }

    /// A password change revokes the account's feed tokens in every
    /// organization. Called once the identity service accepted it.
    pub async fn revoke_own_feed_tokens(&self, user: Uuid) -> Result<i64> {
        let mut tx = db::begin(&self.pool, user, None).await?;
        let row = db::one(
            &mut tx,
            "SELECT scalengi_revoke_feed_tokens($1) AS revoked",
            &[db::id(user)],
        )
        .await?;
        tx.commit().await?;
        Ok(row["revoked"].as_i64().unwrap_or(0))
    }
    /// The organization the operator designated (SCALENGI_BRANDING_ORGANIZATION).
    pub fn designated_organization(&self) -> Option<Uuid> {
        self.branding_organization
    }
    pub fn with_branding_organization(mut self, organization: Option<Uuid>) -> Self {
        self.branding_organization = organization;
        self
    }
    /// Name and image addresses of the pages served before sign-in.
    pub async fn public_branding(&self) -> Result<Value> {
        let mut tx = db::begin(&self.pool, Uuid::nil(), None).await?;
        let mut value = org::public_branding(&mut tx, self.branding_organization).await?;
        self.protocol.response("PublicBranding", &mut value)?;
        tx.commit().await?;
        Ok(value)
    }
    /// One image of the public branding; 404 while Scalengi's own applies.
    pub async fn public_branding_image(
        &self,
        image: org::BrandingImage,
    ) -> Result<(&'static str, Vec<u8>)> {
        let mut tx = db::begin(&self.pool, Uuid::nil(), None).await?;
        let found = org::public_branding_image(&mut tx, self.branding_organization, image).await;
        tx.commit().await?;
        found
    }
    /// The periodic release check, when it is turned on.
    pub(crate) fn watch_releases(
        &self,
        stop: tokio::sync::watch::Receiver<bool>,
    ) -> Option<tokio::task::JoinHandle<()>> {
        self.releases.clone().watch(self.pool.clone(), stop)
    }
    /// Applies the audit retention of every organization at start, then every hour
    ///. A failure is logged and retried at the next round.
    pub(crate) fn watch_audit_retention(
        &self,
        mut stop: tokio::sync::watch::Receiver<bool>,
    ) -> tokio::task::JoinHandle<()> {
        let pool = self.pool.clone();
        tokio::spawn(async move {
            loop {
                match auth::purge_audit_events(&pool).await {
                    Ok(0) => {}
                    Ok(removed) => tracing::info!(removed, "Audit events past retention removed"),
                    Err(_) => tracing::warn!("Audit retention not applied; retried in an hour"),
                }
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_secs(3600)) => {}
                    _ = stop.changed() => return,
                }
            }
        })
    }
    /// Seals new audit events every ten seconds (ADR 0053), and writes the head of each chain
    /// that moved to the output, at start then every hour: a copy kept by a central log tool
    /// is what a server administrator cannot rewrite.
    pub(crate) fn watch_audit_chain(
        &self,
        mut stop: tokio::sync::watch::Receiver<bool>,
    ) -> tokio::task::JoinHandle<()> {
        const HEADS_EVERY: std::time::Duration = std::time::Duration::from_secs(3600);
        let pool = self.pool.clone();
        tokio::spawn(async move {
            let mut written = std::collections::HashMap::new();
            let mut due = tokio::time::Instant::now();
            loop {
                let sealed = auth::seal_audit_events(&pool).await;
                match &sealed {
                    // More events than one round takes: go on at once.
                    Ok(sealed) if *sealed >= 2000 => {
                        if *stop.borrow() {
                            return;
                        }
                        continue;
                    }
                    Ok(_) => {}
                    Err(_) => tracing::warn!("Audit events not sealed; retried in ten seconds"),
                }
                if sealed.is_ok()
                    && tokio::time::Instant::now() >= due
                    && let Ok(heads) = auth::audit_chain_heads(&pool).await
                {
                    for (organization, (seal, hash)) in &heads {
                        if written.get(organization) != Some(&(*seal, hash.clone())) {
                            tracing::info!(
                                target: "scalengi_security",
                                event = "audit.chain",
                                format = 1,
                                organization = organization.as_str(),
                                seal,
                                hash = hash.as_str()
                            );
                        }
                    }
                    written = heads;
                    due += HEADS_EVERY;
                }
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_secs(10)) => {}
                    _ = stop.changed() => return,
                }
            }
        })
    }
    /// Delivers pending events to the services behind the gateway, oldest first.
    /// An unreachable extension keeps its events, in order, for the next round.
    pub(crate) async fn deliver_events(
        &self,
        remote: &crate::infrastructure::extensions::Remote,
    ) -> Result<()> {
        use crate::modules::extension_events::public as events;
        let mut tx = events::delivery(&self.pool).await?;
        let pending = events::pending(&mut tx, 50).await?;
        tx.commit().await?;
        let mut waiting = std::collections::HashSet::new();
        for event in pending {
            let extension = string(&event, "extension")?.to_owned();
            // No extension to receive it, or an earlier event of the same one still waits.
            let Some(index) = remote.index_of(&extension) else {
                continue;
            };
            if waiting.contains(&extension) {
                continue;
            }
            let id = auth::uuid(&event["id"])?;
            let mut input = event["payload"].clone();
            input["event"] = event["id"].clone();
            let delivered = remote
                .hook(
                    index,
                    string(&event, "kind")?,
                    auth::uuid(&event["actor"])?,
                    auth::uuid(&event["organization"])?,
                    input,
                    std::time::Duration::from_secs(9),
                )
                .await;
            let mut tx = events::delivery(&self.pool).await?;
            match delivered {
                Ok(_) => events::settle(&mut tx, id, "delivered").await?,
                Err(error) if error.code == crate::extension_wire::UNAVAILABLE => {
                    events::postpone(&mut tx, id).await?;
                    waiting.insert(extension);
                }
                Err(error) => {
                    // Refused for good: kept as evidence, never retried, never blocking the rest.
                    tracing::error!(extension = %extension, code = error.code, "Extension event rejected");
                    events::settle(&mut tx, id, "rejected").await?;
                }
            }
            tx.commit().await?;
        }
        Ok(())
    }
    pub(crate) fn events(&self) -> Arc<tokio::sync::Notify> {
        self.events.clone()
    }
    pub(crate) fn temporary(&self) -> &crate::infrastructure::collaboration::Temporary {
        &self.temporary
    }
    pub async fn ready(&self) -> Result<()> {
        db::ready(
            &self.pool,
            &self.protocol.extension_tables(),
            &self.protocol.extension_versions(),
        )
        .await
    }
    pub async fn close(&self) {
        self.pool.close().await;
    }
    /// A machine route authenticates its own credential: no human session or organization.
    pub async fn machine(
        &self,
        route: &'static crate::extension::ExtensionRoute,
        secret: &str,
        input: Value,
    ) -> Result<Value> {
        super::extension_host::machine(&self.pool, &self.protocol, route, secret, input).await
    }
    /// Before a call leaves for an extension service: membership and enabled modules.
    /// The service repeats both in its own transaction; this refusal only comes earlier.
    pub async fn admit(&self, session: &Session, org: Uuid, modules: &[String]) -> Result<()> {
        let (mut tx, actor) = auth::scoped(&self.pool, session, org, false).await?;
        let enabled = org::modules(&mut tx, &actor).await?;
        if modules.iter().any(|key| enabled[key.as_str()] != true) {
            return Err(Error::new(403, "MODULE_DISABLED"));
        }
        tx.commit().await?;
        Ok(())
    }
    /// Before a large request body is read, the caller must be an active
    /// member of the organization, with its modules and the role ceiling of the route.
    /// The use case repeats every check in its own transaction; this refusal only comes
    /// before the memory is spent.
    pub async fn admit_body(
        &self,
        session: &Session,
        org: Uuid,
        operation: Operation,
        resource: Option<Uuid>,
    ) -> Result<()> {
        let (mut tx, actor) = auth::scoped(&self.pool, session, org, false).await?;
        let required = operation.required_modules();
        if !required.is_empty() {
            let modules = org::modules(&mut tx, &actor).await?;
            if required.iter().any(|key| modules[*key] != true) {
                return Err(Error::new(403, "MODULE_DISABLED"));
            }
        }
        if let Some(permission) = super::handlers::ceiling(&operation) {
            actor.require(permission)?;
            if permission == "inventory.browse" {
                actor.require("inventory.read")?;
            }
        }
        // A diagram's record and live frames have no role ceiling; the
        // body waits for the right on that very diagram (edit for a record).
        if let Some(resource) = resource {
            use crate::modules::catalog::public as catalog;
            match operation {
                Operation::Commit | Operation::ImportDiagram => {
                    catalog::process_access(&mut tx, &actor, resource, true).await?;
                }
                Operation::UpdatePresence => {
                    catalog::process_access(&mut tx, &actor, resource, false).await?;
                }
                // An import (up to 25 MB) had only the role ceiling, which
                // every member holds. The catalogue must at least be one the caller sees;
                // the use case then checks the right to create in it.
                Operation::ImportProcess | Operation::ImportHierarchy => {
                    catalog::access(&mut tx, &actor, resource, catalog::Level::View).await?;
                }
                _ => {}
            }
        }
        tx.commit().await?;
        Ok(())
    }
    /// Feed token of the OData feed; `None` refuses without a reason.
    pub(crate) async fn odata_principal(
        &self,
        secret: &str,
    ) -> Result<Option<super::odata::Principal>> {
        super::odata::authenticate(&self.pool, secret).await
    }
    pub(crate) async fn odata(
        &self,
        principal: super::odata::Principal,
        request: super::odata::Request<'_>,
    ) -> super::odata::Reply {
        super::odata::serve(&self.pool, principal, request).await
    }
    pub async fn public_process(&self, token: &str) -> Result<Value> {
        let mut tx = db::begin(&self.pool, Uuid::nil(), None).await?;
        let mut value = documents::public_read(&mut tx, token, &self.protocol).await?;
        self.protocol.response("PublicProcess", &mut value)?;
        tx.commit().await?;
        Ok(value)
    }
    /// The accounts a members flow may ask the identity service about, after the rights
    /// of the use case it prepares (backlog #14): never the whole installation.
    pub(crate) async fn account_candidates(
        &self,
        session: &Session,
        org: Option<Uuid>,
        operation: Operation,
    ) -> Result<Vec<Uuid>> {
        let org = org.ok_or_else(Error::invalid)?;
        let (mut tx, actor) =
            auth::scoped(&self.pool, session, org, operation.exclusive_organization()).await?;
        let ids = match operation {
            Operation::MemberAuthentications => org::member_account_ids(&mut tx, &actor).await?,
            Operation::InstanceAdmins => org::instance_admin_candidate_ids(&mut tx, &actor).await?,
            _ => return Err(Error::internal()),
        };
        tx.commit().await?;
        Ok(ids)
    }
    /// A use case run for one HTTP request: its origin goes on the audit events it writes.
    pub async fn execute_from(
        &self,
        origin: crate::context::Origin,
        session: &Session,
        org: Option<Uuid>,
        command: Command,
    ) -> Result<Value> {
        db::ORIGIN
            .scope(origin, self.execute(session, org, command))
            .await
    }
    pub async fn execute(
        &self,
        session: &Session,
        org: Option<Uuid>,
        command: Command,
    ) -> Result<Value> {
        let Command {
            operation,
            target,
            input,
            query,
        } = command;
        let changed_document = if matches!(
            operation,
            Operation::Join
                | Operation::Leave
                | Operation::UpdatePresence
                | Operation::RestoreProcessVersion
                | Operation::Commit
                | Operation::GrantProcessPermission
                | Operation::DeleteProcessPermission
        ) {
            Some(target.id()?)
        } else {
            None
        };
        let alive = if operation == Operation::UpdatePresence {
            Some(target.child()?)
        } else {
            None
        };
        let leaving = if operation == Operation::Leave {
            Some(target.child()?)
        } else {
            None
        };
        if super::inventory_sources::handles(operation) {
            let connectors = self
                .connectors
                .as_ref()
                .ok_or_else(|| Error::new(503, "UNAVAILABLE"))?;
            return super::inventory_sources::execute(
                &self.pool,
                &self.protocol,
                connectors,
                session,
                org,
                Command {
                    operation,
                    target,
                    input,
                    query,
                },
            )
            .await;
        }
        let name = operation.name()?;
        let response = name.as_str();
        let value = match operation {
            Operation::Workspace => {
                let mut tx = db::begin(&self.pool, session.user.id, None).await?;
                let mut value = org::workspace(
                    &mut tx,
                    session,
                    &self.protocol.permissions(),
                    self.branding_organization,
                )
                .await?;
                // Checked before the commit: an answer out of contract keeps nothing.
                self.protocol.response(response, &mut value)?;
                tx.commit().await?;
                if crate::context::viewing_as().is_some() {
                    self.viewed_organization(session, org, &mut value).await?;
                    self.protocol.response(response, &mut value)?;
                }
                value
            }
            Operation::CreateOrganization => {
                let input = self.protocol.input("organizationCreateInput", input)?;
                let id = Uuid::new_v4();
                let mut tx = db::begin(&self.pool, session.user.id, Some(id)).await?;
                let locale = input["locale"].as_str().unwrap_or(self.default_locale);
                let mut value =
                    org::create(&mut tx, session, id, string(&input, "name")?, locale).await?;
                // The organization starts empty unless asked otherwise. Demo data
                // fills the enterprise types, so `demo: true` coerces the metamodel to
                // enterprise even when the request says `empty`.
                let demo = input["demo"] == true;
                if input["metamodel"] == "enterprise" || demo {
                    let actor = auth::current_actor(&mut tx, session, id).await?;
                    crate::modules::inventory::public::install_preset(
                        &mut tx,
                        &actor,
                        &self.protocol,
                    )
                    .await?;
                    if demo {
                        super::demo::install(&mut tx, session, &actor, &self.protocol).await?;
                    }
                }
                self.protocol.response(response, &mut value)?;
                tx.commit().await?;
                value
            }
            Operation::Preferences => {
                // Read defaults must not overwrite choices omitted by older clients.
                let retained: Vec<_> = [
                    "showMinimap",
                    "motion",
                    "locale",
                    "alignmentGuides",
                    "favoriteShapeIds",
                    "catalogView",
                ]
                .into_iter()
                .filter(|key| input.get(*key).is_none())
                .collect();
                let mut input = self.protocol.input("preferences", input)?;
                for key in retained {
                    input
                        .as_object_mut()
                        .ok_or_else(Error::invalid)?
                        .remove(key);
                }
                let mut tx = db::begin(&self.pool, session.user.id, None).await?;
                let mut value = org::preferences(&mut tx, session, &input).await?;
                self.protocol.response(response, &mut value)?;
                tx.commit().await?;
                value
            }
            _ => {
                let org = org.ok_or_else(Error::invalid)?;
                let (mut tx, actor) =
                    auth::scoped(&self.pool, session, org, operation.exclusive_organization())
                        .await?;
                let required = operation.required_modules();
                if !required.is_empty() {
                    let modules = org::modules(&mut tx, &actor).await?;
                    if required.iter().any(|key| modules[*key] != true) {
                        return Err(Error::new(403, "MODULE_DISABLED"));
                    }
                }
                self.storage.admit(&mut tx, org, operation, &input).await?;
                let resource = target.id().ok();
                let result = super::handlers::dispatch(
                    &self.protocol,
                    &self.temporary,
                    &self.releases,
                    &mut tx,
                    &actor,
                    session,
                    Command {
                        operation,
                        target,
                        input,
                        query,
                    },
                )
                .await;
                let mut value = match result {
                    Ok(value) => {
                        // Every write leaves an event (ADR 0047). Checked in debug builds,
                        // so the tests name an operation that forgets it.
                        if cfg!(debug_assertions)
                            && operation.writes()
                            && !operation.unaudited()
                            && auth::unaudited(&mut tx).await?
                        {
                            tracing::error!(operation = %name, "Write without an audit event");
                            return Err(Error::new(500, "AUDIT_MISSING"));
                        }
                        value
                    }
                    Err(error) => {
                        drop(tx);
                        // A preview writes nothing, and its refusals are the expected ones.
                        if crate::context::viewing_as().is_none()
                            && super::handlers::sensitive_refusal(&operation, &error)
                            && self
                                .refusal(session, org, &name, resource, &error)
                                .await
                                .is_err()
                        {
                            tracing::warn!("Refusal not recorded in the audit trail");
                        }
                        return Err(error);
                    }
                };
                self.protocol.response(response, &mut value)?;
                tx.commit().await?;
                value
            }
        };
        if operation == Operation::RestoreProcessVersion {
            self.events.notify_one();
        }
        if let (Some(organization), Some(document)) = (org, changed_document) {
            if let Some(editor) = leaving
                && self
                    .temporary
                    .remove(EditorContext {
                        organization,
                        document,
                        editor,
                    })
                    .await
                    .is_err()
            {
                tracing::warn!("Temporary session cleanup deferred to expiry");
            }
            // A successful SQL commit stays successful if a notification is lost. Journal reconciliation repairs it.
            let notified = match alive {
                Some(editor) => {
                    self.temporary
                        .notify_presence(EditorContext {
                            organization,
                            document,
                            editor,
                        })
                        .await
                }
                None => self.temporary.notify(organization, document).await,
            };
            if notified.is_err() {
                tracing::warn!("Collaboration notification unavailable; durable journal retained");
            }
        }
        Ok(value)
    }
    /// The workspace of an administrator who views as someone else: the open organization
    /// carries the simulated rights, everything else stays theirs (ADR 0054).
    async fn viewed_organization(
        &self,
        session: &Session,
        org: Option<Uuid>,
        value: &mut Value,
    ) -> Result<()> {
        let org = org.ok_or_else(Error::invalid)?;
        let (mut tx, actor) = auth::scoped(&self.pool, session, org, false).await?;
        let viewed = org::organizations(&mut tx, actor.user, &self.protocol.permissions()).await?;
        tx.commit().await?;
        let viewed = Error::found(viewed.into_iter().next())?;
        let entry = value["organizations"]
            .as_array_mut()
            .into_iter()
            .flatten()
            .find(|entry| entry["id"] == viewed["id"]);
        *Error::found(entry)? = viewed;
        Ok(())
    }
    /// The refused change rolled back; the refusal is written on its
    /// own, with the code that was answered and the operation that was asked.
    async fn refusal(
        &self,
        session: &Session,
        org: Uuid,
        operation: &str,
        resource: Option<Uuid>,
        error: &Error,
    ) -> Result<()> {
        let (mut tx, actor) = auth::scoped(&self.pool, session, org, false).await?;
        auth::audit_detail(
            &mut tx,
            &actor,
            "access.denied",
            resource.unwrap_or(org),
            None,
            json!({"code":error.code,"operation":operation}),
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }
    pub async fn subscribe(
        &self,
        room: EditorContext,
    ) -> Result<crate::infrastructure::collaboration::Subscription> {
        self.temporary.subscribe(room).await
    }
    /// One live frame. `published_reading`: the page shows the published version, so a
    /// writer follows no work in progress either.
    pub async fn frame(
        &self,
        session: &Session,
        room: EditorContext,
        after: u64,
        published_reading: bool,
    ) -> Result<Value> {
        let origin = crate::context::Origin {
            published_reading,
            ..Default::default()
        };
        db::ORIGIN
            .scope(origin, self.frame_scoped(session, room, after))
            .await
    }
    async fn frame_scoped(
        &self,
        session: &Session,
        room: EditorContext,
        after: u64,
    ) -> Result<Value> {
        let (mut tx, actor) = auth::scoped(&self.pool, session, room.organization, false).await?;
        let mut value = collaboration::frame(
            &mut tx,
            &actor,
            room.document,
            room.editor,
            after,
            &self.temporary,
        )
        .await?;
        self.protocol.response("LiveFrame", &mut value)?;
        tx.commit().await?;
        Ok(value)
    }
    /// After revocation, only remove this user's own session. Never grant membership to clean up.
    pub async fn release_owned_session(
        &self,
        session: &Session,
        room: EditorContext,
    ) -> Result<()> {
        let mut tx = db::begin(&self.pool, session.user.id, Some(room.organization)).await?;
        let actor = auth::Actor {
            user: session.user.id,
            org: room.organization,
            role: auth::Role::Member,
            permissions: auth::Permissions::default(),
            content: None,
        };
        collaboration::leave(&mut tx, &actor, room.document, room.editor).await?;
        tx.commit().await?;
        if self.temporary.remove(room).await.is_err() {
            tracing::warn!("Temporary session cleanup deferred to expiry");
        }
        if self
            .temporary
            .notify(room.organization, room.document)
            .await
            .is_err()
        {
            tracing::warn!("Session cleanup notification unavailable");
        }
        Ok(())
    }
}
pub(super) fn search_query(mut q: Value) -> Result<Value> {
    let obj = q.as_object_mut().ok_or_else(Error::invalid)?;
    let keys = [
        "catalogId",
        "categoryId",
        "status",
        "search",
        "favorites",
        "mine",
        "modified",
        "pending",
        "page",
        "limit",
    ];
    if obj.keys().any(|k| !keys.contains(&k.as_str())) {
        return Err(Error::invalid());
    }
    for (k, v) in [
        ("search", json!("")),
        ("favorites", json!("false")),
        ("mine", json!("false")),
        ("modified", json!("false")),
        ("pending", json!("false")),
        ("page", json!(1)),
        ("limit", json!(24)),
    ] {
        obj.entry(k).or_insert(v);
    }
    for key in ["catalogId", "categoryId"] {
        if let Some(v) = obj.get(key) {
            auth::uuid(v)?;
        }
    }
    if !["favorites", "mine", "modified", "pending"]
        .iter()
        .all(|k| {
            obj[*k]
                .as_str()
                .is_some_and(|s| ["true", "false"].contains(&s))
        })
        || obj.get("status").is_some_and(|v| {
            !v.as_str()
                .is_some_and(|s| ["draft", "review", "active", "archived"].contains(&s))
        })
    {
        return Err(Error::invalid());
    }
    let search = obj["search"]
        .as_str()
        .ok_or_else(Error::invalid)?
        .trim()
        .to_owned();
    if search.chars().count() > 120 {
        return Err(Error::invalid());
    }
    obj.insert("search".into(), json!(search));
    if !obj["page"]
        .as_u64()
        .is_some_and(|n| (1..=10000).contains(&n))
        || !obj["limit"].as_u64().is_some_and(|n| (1..=50).contains(&n))
    {
        return Err(Error::invalid());
    }
    Ok(q)
}
pub(crate) fn after(q: &Value) -> Result<u64> {
    if q.as_object()
        .ok_or_else(Error::invalid)?
        .keys()
        .any(|k| k != "after")
    {
        return Err(Error::invalid());
    }
    let n = match q.get("after") {
        None => 0,
        Some(Value::String(v)) => v.parse().map_err(|_| Error::invalid())?,
        Some(v) => v.as_u64().ok_or_else(Error::invalid)?,
    };
    if n > modeling::MAX_REVISION {
        return Err(Error::invalid());
    }
    Ok(n)
}

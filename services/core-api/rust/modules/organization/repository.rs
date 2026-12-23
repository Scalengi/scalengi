//! Organisation owns accounts, memberships and the public permission directory.
use super::inputs::{
    AccessRoleInput, MemberActive, MemberInput, MemberUpdate, SecurityRole, SsoProvisioningInput,
};
use crate::protocol::string;
use crate::{
    config::LOCALES,
    context::Session,
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json, optional_id, text},
    modules::authorization::public::{self as auth, Actor, uuid},
};
use serde_json::{Value, json};
use uuid::Uuid;
pub(crate) async fn workspace(
    tx: &mut Tx,
    s: &Session,
    known: &[String],
    designated: Option<Uuid>,
) -> Result<Value> {
    // Written only when new or changed: an unchanged account is not locked, so reading
    // the workspace never waits on an organization being created by the same person.
    db::execute(
        tx,
        "INSERT INTO accounts(id,email,name) \
         SELECT $1,$2,$3 \
         WHERE NOT EXISTS(SELECT 1 FROM accounts a \
         WHERE a.id=$1 AND a.email IS NOT DISTINCT FROM $2 \
         AND a.name IS NOT DISTINCT FROM $3) \
         ON CONFLICT(id) \
         DO UPDATE SET email=excluded.email,name=excluded.name",
        &[
            id(s.user.id),
            text(&s.user.email),
            text(&s.user.display_name),
        ],
    )
    .await?;
    // An account created by its first single sign-on joins the
    // organization chosen for it, with the default access role, once.
    if s.user.auth_provider != "local" {
        db::one(
            tx,
            "SELECT scalengi_sso_attach($1) AS org",
            &[Param::Id(designated)],
        )
        .await?;
    }
    let orgs = organizations(tx, s.user.id, known).await?;
    let prefs = db::one(
        tx,
        "SELECT preferences FROM accounts WHERE id=$1",
        &[id(s.user.id)],
    )
    .await?;
    Ok(
        json!({"user":s.user,"csrfToken":s.csrf_token,"organizations":orgs,"preferences":prefs["preferences"]}),
    )
}
/// The organizations of the transaction's own account, with what its access role allows.
pub(crate) async fn organizations(tx: &mut Tx, user: Uuid, known: &[String]) -> Result<Vec<Value>> {
    let mut orgs = db::rows(
        tx,
        "SELECT o.id,o.name,m.role,o.modules,\
         jsonb_build_object('available',to_jsonb(o.available_locales),'default',\
         o.default_locale) AS languages,\
         jsonb_build_object('enabled',o.content_translations_enabled,'reference',\
         o.content_reference_locale,'languages',to_jsonb(o.content_locales)) \
         AS \"contentLanguages\",x.access_role_id AS \"accessRoleId\",\
         CASE WHEN x.access_role_id IS NULL THEN NULL ELSE jsonb_build_object('name',\
         x.access_role_name,'systemKey',x.access_role_system_key,'renamed',\
         x.access_role_renamed) END AS \"accessRole\",x.permissions \
         FROM organizations o \
         JOIN memberships m ON m.org_id=o.id AND m.deactivated_at IS NULL \
         LEFT JOIN scalengi_account_access() x ON x.org_id=o.id \
         WHERE m.user_id=$1 \
         ORDER BY o.name \
         LIMIT 100",
        &[id(user)],
    )
    .await?;
    for org in &mut orgs {
        org["modules"] = crate::editions::effective(&org["modules"]);
        // Display only: the administrator holds every permission this installation knows.
        if org["role"] != "member" {
            org["permissions"] = json!(known);
        }
    }
    Ok(orgs)
}
pub(crate) async fn create(
    tx: &mut Tx,
    s: &Session,
    target: Uuid,
    name: &str,
    locale: &str,
) -> Result<Value> {
    db::execute(
        tx,
        "INSERT INTO accounts(id,email,name) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING",
        &[
            id(s.user.id),
            text(&s.user.email),
            text(&s.user.display_name),
        ],
    )
    .await?;
    db::one(
        tx,
        "SELECT id FROM accounts WHERE id=$1 FOR UPDATE",
        &[id(s.user.id)],
    )
    .await?;
    let count = db::one(
        tx,
        "SELECT count(*)::int AS count FROM memberships WHERE user_id=$1",
        &[id(s.user.id)],
    )
    .await?;
    if count["count"].as_i64().unwrap_or(100) >= 100 {
        return Err(Error::new(409, "ORGANIZATION_LIMIT"));
    }
    // Every shipped language, not the column default: that one is frozen with its migration.
    let available = LOCALES.iter().map(|&locale| locale.to_owned()).collect();
    db::execute(
        tx,
        "INSERT INTO organizations(id,name,creator_id,available_locales,default_locale,\
         content_reference_locale) \
         VALUES($1,$2,$3,$4,$5,$5)",
        &[
            id(target),
            text(name),
            id(s.user.id),
            Param::Texts(available),
            text(locale),
        ],
    )
    .await?;
    db::execute(
        tx,
        "INSERT INTO memberships(org_id,user_id,role) VALUES($1,$2,'owner')",
        &[id(target), id(s.user.id)],
    )
    .await?;
    auth::audit(
        tx,
        &Actor {
            user: s.user.id,
            org: target,
            role: auth::Role::Owner,
            permissions: auth::Permissions::default(),
            content: None,
        },
        "organization.created",
        target,
    )
    .await?;
    Ok(json!({"id":target}))
}
pub(crate) async fn preferences(tx: &mut Tx, s: &Session, input: &Value) -> Result<Value> {
    let saved = db::one(
        tx,
        "UPDATE accounts \
         SET preferences=preferences || $1 \
         WHERE id=$2 \
         RETURNING preferences",
        &[json(input), id(s.user.id)],
    )
    .await?;
    Ok(saved["preferences"].clone())
}
pub(crate) async fn rename(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require("org.settings")?;
    let name = string(input, "name")?;
    let old = db::one(
        tx,
        "SELECT name FROM organizations WHERE id=$1",
        &[id(a.org)],
    )
    .await?;
    db::execute(
        tx,
        "UPDATE organizations SET name=$1 WHERE id=$2",
        &[text(name), id(a.org)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "organization.updated",
        a.org,
        None,
        json!({"before":old["name"],"after":name}),
    )
    .await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn members(tx: &mut Tx, a: &Actor) -> Result<Value> {
    a.require("members.manage")?;
    Ok(
        json!({"members":db::rows(tx,"SELECT a.id,a.email,a.name,m.role,m.access_role_id AS \"accessRoleId\",\
                                      m.deactivated_at IS NULL AS active,\
                                      coalesce((SELECT jsonb_agg(r.role_id) FROM role_members r \
                                      WHERE r.org_id=m.org_id AND r.user_id=m.user_id),'[]'::jsonb) AS \"roleIds\" \
                                      FROM memberships m \
                                      JOIN accounts a ON a.id=m.user_id \
                                      WHERE m.org_id=$1 \
                                      AND m.user_id IS DISTINCT FROM nullif(current_setting('app.view_as',true),'')::uuid \
                                      ORDER BY a.name \
                                      LIMIT 1000",&[id(a.org)]).await?}),
    )
}
/// The whole tree of functions is for people who write diagrams,
/// configure catalogues or administer; a reader only meets the functions named in what
/// they read (RACI labels, validators).
pub(crate) fn reads_directory(a: &Actor) -> bool {
    [
        "process.edit",
        "catalog.configure",
        "functions.manage",
        "members.manage",
        "roles.manage",
    ]
    .iter()
    .any(|permission| a.can(permission))
}
pub(crate) async fn roles(tx: &mut Tx, a: &Actor) -> Result<Value> {
    if !reads_directory(a) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    Ok(
        json!({"roles":db::rows(tx,"SELECT id,name,parent_id AS \"parentId\",aliases \
                                    FROM business_roles \
                                    WHERE org_id=$1 \
                                    ORDER BY name \
                                    LIMIT 500",&[id(a.org)]).await?}),
    )
}
pub(crate) async fn member_page(tx: &mut Tx, a: &Actor, q: &Value) -> Result<Value> {
    a.require("members.manage")?;
    let mut params = vec![id(a.org), text(string(q, "search")?)];
    let condition = "m.org_id=$1 \
         AND m.user_id IS DISTINCT FROM nullif(current_setting('app.view_as',true),'')::uuid \
         AND ($2::text='' OR strpos(lower(a.name||' '||a.email),lower($2))>0)";
    let count = db::one(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push(
                "SELECT count(*)::int AS total \
                 FROM memberships m \
                 JOIN accounts a ON a.id=m.user_id \
                 WHERE ",
            )
            .push(condition),
        &params,
    )
    .await?;
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    params.extend([Param::Int(limit), Param::Int((page - 1) * limit)]);
    let members = db::rows(
        tx,
        crate::infrastructure::database::Statement::new("")
            .push(
                "SELECT a.id,a.email,a.name,m.role,m.access_role_id AS \"accessRoleId\",\
                 m.deactivated_at IS NULL AS active,\
                 coalesce((SELECT jsonb_agg(r.role_id ORDER BY r.role_id) FROM role_members r \
                 WHERE r.org_id=m.org_id AND r.user_id=m.user_id),'[]'::jsonb) AS \"roleIds\" \
                 FROM memberships m \
                 JOIN accounts a ON a.id=m.user_id \
                 WHERE ",
            )
            .push(condition)
            .push(" ORDER BY a.name,a.id LIMIT $3 OFFSET $4"),
        &params,
    )
    .await?;
    Ok(json!({"members":members,"total":count["total"],"page":page,"limit":limit}))
}
pub(crate) async fn role_page(tx: &mut Tx, a: &Actor, q: &Value) -> Result<Value> {
    if !reads_directory(a) {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let mut params = vec![id(a.org), text(string(q, "search")?)];
    // A function is found by its name or one of its aliases.
    let condition = "org_id=$1 AND ($2::text='' OR strpos(lower(name||' '||\
                     array_to_string(aliases,' ')),lower($2))>0)";
    let count = db::one(
        tx,
        db::Statement::new("")
            .push("SELECT count(*)::int AS total FROM business_roles WHERE ")
            .push(condition),
        &params,
    )
    .await?;
    let page = q["page"].as_i64().ok_or_else(Error::invalid)?;
    let limit = q["limit"].as_i64().ok_or_else(Error::invalid)?;
    params.extend([Param::Int(limit), Param::Int((page - 1) * limit)]);
    let roles = db::rows(
        tx,
        db::Statement::new("")
            .push("SELECT id,name,parent_id AS \"parentId\",aliases FROM business_roles WHERE ")
            .push(condition)
            .push(" ORDER BY name,id LIMIT $3 OFFSET $4"),
        &params,
    )
    .await?;
    Ok(json!({"roles":roles,"total":count["total"],"page":page,"limit":limit}))
}
/// Grants carried by functions (catalogue, category, entry and inventory rights) that the
/// actor does not hold at the same level or above, directly or through their own
/// functions. Putting a person in a function hands out its rights, so
/// a delegated manager only hands out what they hold, as for access roles (ADR 0039).
/// A function named validator in a circuit or an open review round counts
/// as a right on its catalogue, which only Gérer hands out.
const FUNCTION_GRANTS_BEYOND_ACTOR: &str = "WITH mine AS (SELECT role_id FROM role_members \
                                            WHERE org_id=$1 AND user_id=$2),
 managed AS (SELECT c.id FROM catalogs c \
                                            WHERE c.org_id=$1 AND (c.owner_id=$2 OR EXISTS(SELECT 1 \
                                            FROM catalog_permissions h \
                                            WHERE h.org_id=c.org_id AND h.catalog_id=c.id AND h.permission='manage' \
                                            AND (h.user_id=$2 OR h.role_id IN (SELECT role_id FROM mine)))))
 \
                                            SELECT (SELECT count(*) FROM catalog_permissions g \
                                            WHERE g.org_id=$1 AND g.role_id=ANY($3::uuid[]) \
                                            AND g.catalog_id NOT IN (SELECT id FROM managed) \
                                            AND NOT EXISTS(SELECT 1 FROM catalog_permissions h \
                                            WHERE h.org_id=g.org_id AND h.catalog_id=g.catalog_id AND (h.user_id=$2 \
                                            OR h.role_id IN (SELECT role_id \
                                            FROM mine)) AND array_position(ARRAY['view','create_process','manage'],\
                                            h.permission)>=array_position(ARRAY['view','create_process','manage'],\
                                            g.permission)))
 +(SELECT count(*) FROM category_permissions g \
                                            JOIN categories k ON k.org_id=g.org_id AND k.id=g.category_id \
                                            WHERE g.org_id=$1 AND g.role_id=ANY($3::uuid[]) \
                                            AND k.catalog_id NOT IN (SELECT id FROM managed) \
                                            AND NOT EXISTS(SELECT 1 FROM category_permissions h \
                                            WHERE h.org_id=g.org_id AND h.category_id=g.category_id AND (h.user_id=$2 \
                                            OR h.role_id IN (SELECT role_id \
                                            FROM mine)) AND (h.permission='edit' \
                                            OR g.permission='view')))
 +(SELECT count(*) FROM process_permissions g \
                                            JOIN processes p ON p.org_id=g.org_id AND p.id=g.process_id \
                                            WHERE g.org_id=$1 AND g.role_id=ANY($3::uuid[]) \
                                            AND p.catalog_id NOT IN (SELECT id FROM managed) \
                                            AND NOT EXISTS(SELECT 1 FROM process_permissions h \
                                            WHERE h.org_id=g.org_id AND h.process_id=g.process_id AND (h.user_id=$2 \
                                            OR h.role_id IN (SELECT role_id \
                                            FROM mine)) AND (h.permission='edit' \
                                            OR g.permission='view')))
 +(SELECT count(*) FROM inventory_permissions g \
                                            WHERE g.org_id=$1 AND g.role_id=ANY($3::uuid[]) \
                                            AND NOT $4 AND NOT EXISTS(SELECT 1 FROM inventory_permissions h \
                                            WHERE h.org_id=g.org_id AND h.inventory_id=g.inventory_id AND (h.user_id=$2 \
                                            OR h.role_id IN (SELECT role_id \
                                            FROM mine)) AND (h.permission='edit' \
                                            OR g.permission='view')))
 +(SELECT count(*) \
                                            FROM (SELECT w.catalog_id, w.steps FROM validation_workflows w WHERE w.org_id=$1 \
                                            UNION ALL SELECT p.catalog_id, r.steps FROM process_reviews r \
                                            JOIN processes p ON p.org_id=r.org_id AND p.id=r.process_id \
                                            JOIN process_versions x ON x.org_id=r.org_id AND x.id=r.version_id \
                                            AND x.status='review' \
                                            WHERE r.org_id=$1) c, jsonb_array_elements(c.steps) step, \
                                            jsonb_array_elements(coalesce(step->'validators',\
                                            '[]')||coalesce(step->'backups','[]')) subject \
                                            WHERE c.catalog_id NOT IN (SELECT id FROM managed) \
                                            AND subject->>'subjectType'='role' \
                                            AND (subject->>'subjectId')::uuid=ANY($3::uuid[])) AS beyond";
async fn assign(tx: &mut Tx, a: &Actor, user: Uuid, role_ids: &[Uuid]) -> Result<()> {
    let unique: std::collections::HashSet<Uuid> = role_ids.iter().copied().collect();
    if a.role == auth::Role::Member {
        let held: std::collections::HashSet<Uuid> = db::rows(
            tx,
            "SELECT role_id AS id FROM role_members WHERE org_id=$1 AND user_id=$2",
            &[id(a.org), id(user)],
        )
        .await?
        .iter()
        .map(|row| uuid(&row["id"]))
        .collect::<Result<_>>()?;
        let added: Vec<Uuid> = unique.difference(&held).copied().collect();
        if !added.is_empty() {
            let row = db::one(
                tx,
                FUNCTION_GRANTS_BEYOND_ACTOR,
                // inventory.configure already grants inventory rights directly.
                &[
                    id(a.org),
                    id(a.user),
                    Param::Ids(added),
                    Param::Bool(a.can("inventory.configure")),
                ],
            )
            .await?;
            if row["beyond"].as_i64().unwrap_or(1) > 0 {
                return Err(Error::new(403, "FUNCTION_RIGHTS_NOT_HELD"));
            }
        }
    }
    db::execute(
        tx,
        "DELETE FROM role_members WHERE org_id=$1 AND user_id=$2",
        &[id(a.org), id(user)],
    )
    .await?;
    for role in unique {
        db::execute(
            tx,
            "INSERT INTO role_members(org_id,user_id,role_id) VALUES($1,$2,$3)",
            &[id(a.org), id(user), id(role)],
        )
        .await?;
    }
    Ok(())
}
/// The administration permissions. A manager of the members never
/// hands out, nor takes away from someone who holds them, those they lack themselves.
pub(crate) const ADMINISTRATION_PERMISSIONS: [&str; 5] = [
    "members.manage",
    "roles.manage",
    "audit.read",
    "auth.manage",
    "org.settings",
];
fn administration_beyond(a: &Actor, permissions: &Value) -> Result<bool> {
    Ok(permissions
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .filter_map(Value::as_str)
        .any(|key| ADMINISTRATION_PERMISSIONS.contains(&key) && !a.can(key)))
}
/// Changing, removing or deactivating a member needs, for a delegated manager, that
/// the member's access role holds no administration permission the manager lacks.
async fn require_manageable(tx: &mut Tx, a: &Actor, user: Uuid) -> Result<()> {
    if a.role != auth::Role::Member {
        return Ok(());
    }
    let rows = db::rows(
        tx,
        "SELECT coalesce((SELECT array_agg(p.permission) FROM access_role_permissions p \
         WHERE p.org_id=m.org_id \
         AND p.role_id=m.access_role_id),'{}'::text[]) AS permissions \
         FROM memberships m \
         WHERE m.org_id=$1 AND m.user_id=$2",
        &[id(a.org), id(user)],
    )
    .await?;
    let Some(row) = rows.first() else {
        return Err(Error::new(404, "NOT_FOUND"));
    };
    if administration_beyond(a, &row["permissions"])? {
        return Err(Error::new(403, "MEMBER_NOT_MANAGEABLE"));
    }
    Ok(())
}
/// `accessRoleId` chooses Membre, Lecteur or a custom role; only with the "member"
/// governance level, and never the system administrator role (ADR 0032).
async fn member_access_role(
    tx: &mut Tx,
    a: &Actor,
    role: SecurityRole,
    chosen: Option<Uuid>,
) -> Result<Param> {
    let chosen = Param::Id(chosen);
    if role != SecurityRole::Member {
        // Administrators always get the system administrator role; owner() is checked by callers.
        // Naming that role explicitly is accepted, any other is explained.
        return match chosen {
            Param::Id(None) => Ok(chosen),
            Param::Id(Some(access)) => {
                let rows = db::rows(
                    tx,
                    "SELECT system_key AS \"systemKey\" FROM access_roles WHERE org_id=$1 AND id=$2",
                    &[id(a.org), id(access)],
                )
                .await?;
                if rows.first().is_some_and(|row| row["systemKey"] == "admin") {
                    Ok(Param::Id(None))
                } else {
                    Err(Error::new(400, "ADMIN_ROLE_REQUIRED"))
                }
            }
            _ => Err(Error::invalid()),
        };
    }
    // No explicit role means the system Membre role: it is checked like any other.
    if let Param::Id(access) = &chosen {
        let row = db::one(
            tx,
            "SELECT system_key AS \"systemKey\",\
             coalesce((SELECT array_agg(p.permission) FROM access_role_permissions p \
             WHERE p.org_id=r.org_id AND p.role_id=r.id),'{}'::text[]) AS permissions \
             FROM access_roles r \
             WHERE org_id=$1 AND (id=$2 OR ($2 IS NULL AND system_key='member'))",
            &[id(a.org), Param::Id(*access)],
        )
        .await?;
        if row["systemKey"] == "admin" {
            return Err(Error::new(400, "ADMIN_GOVERNANCE_REQUIRED"));
        }
        // A manager of the members hands out any role without an
        // administration permission they lack; business permissions are no escalation.
        if administration_beyond(a, &row["permissions"])? {
            return Err(Error::new(403, "ROLE_NOT_ASSIGNABLE"));
        }
    }
    Ok(chosen)
}
/// Adds a member by address. An address without a workspace account is refused, unless
/// the HTTP layer found or created its sign-in account in the identity service for an
/// instance administrator: `identity` then carries that account.
pub(crate) async fn add_member(
    tx: &mut Tx,
    a: &Actor,
    input: &MemberInput,
    identity: Option<&Value>,
) -> Result<Value> {
    a.require("members.manage")?;
    let role = input.role;
    if role != SecurityRole::Member {
        a.owner()?;
    }
    let access = member_access_role(tx, a, role, input.access_role_id).await?;
    let email = input.email.as_str();
    // An account of another organization is attached by an instance administrator
    // only. For anyone else it answers like an unknown address, so that addresses of the
    // instance cannot be listed by trying them.
    let instance_admin = identity.is_some_and(|facts| facts["instanceAdmin"] == true);
    let row = if instance_admin {
        db::one(tx, "SELECT account_id_for_email($1) AS id", &[text(email)]).await?
    } else {
        db::one(
            tx,
            "SELECT scalengi_attachable_account($1,$2) AS id",
            &[text(email), id(a.org)],
        )
        .await?
    };
    let provisioned = identity.filter(|account| {
        instance_admin
            && account["email"]
                .as_str()
                .is_some_and(|value| value.eq_ignore_ascii_case(email.trim()))
    });
    let user = if !row["id"].is_null() {
        uuid(&row["id"])?
    } else if let Some(account) = provisioned {
        // The identity account never signed in here yet: its workspace account starts
        // now, and its first session refreshes the name and address.
        let row = db::one(
            tx,
            "SELECT scalengi_provision_account($1,$2,$3) AS id",
            &[
                id(uuid(&account["id"])?),
                text(string(account, "email")?),
                text(string(account, "displayName")?),
            ],
        )
        .await?;
        uuid(&row["id"])?
    } else {
        return Err(Error::new(404, "ACCOUNT_NOT_REGISTERED"));
    };
    auth::capacity(tx, a, "memberships", 1000, None).await?;
    db::execute(
        tx,
        "INSERT INTO memberships(org_id,user_id,role,access_role_id) VALUES($1,$2,$3,$4)",
        &[id(a.org), id(user), text(role.as_str()), access],
    )
    .await?;
    assign(tx, a, user, &input.role_ids).await?;
    let mut details = json!({"email":email,"role":role.as_str()});
    if let Some(account) = provisioned {
        details["accountCreated"] = account["created"].clone();
        details["authProvider"] = account["authProvider"].clone();
    }
    auth::audit_detail(tx, a, "member.added", user, None, details).await?;
    Ok(json!({"ok":true}))
}
const AUTH_PROVIDERS: [&str; 3] = ["local", "oidc", "both"];
/// Sign-in modes of this organization's members, from the identity accounts the HTTP
/// layer could read for an instance administrator who also holds auth.manage in
/// this organization. Other accounts of the
/// installation are never returned; without that list the caller cannot manage them.
pub(crate) async fn member_authentications(
    tx: &mut Tx,
    a: &Actor,
    identity: Option<&Value>,
) -> Result<Value> {
    a.require("members.manage")?;
    // ADR 0039: sign-in modes need auth.manage too; without it the Users page
    // still opens and simply offers no change.
    let accounts = identity
        .filter(|_| a.can("auth.manage"))
        .and_then(|value| value["accounts"].as_array());
    let Some(accounts) = accounts else {
        return Ok(json!({"canManage":false,"accounts":[]}));
    };
    let mut known = std::collections::HashMap::new();
    for account in accounts {
        let provider = account["authProvider"].as_str().unwrap_or("");
        if let (Ok(user), true) = (uuid(&account["id"]), AUTH_PROVIDERS.contains(&provider)) {
            known.insert(user, provider.to_owned());
        }
    }
    let rows = db::rows(
        tx,
        "SELECT user_id AS id \
         FROM memberships \
         WHERE org_id=$1 AND user_id=ANY($2::uuid[]) \
         ORDER BY user_id \
         LIMIT 1000",
        &[id(a.org), Param::Ids(known.keys().copied().collect())],
    )
    .await?;
    let mut members = Vec::with_capacity(rows.len());
    for row in rows {
        let user = uuid(&row["id"])?;
        if let Some(provider) = known.get(&user) {
            members.push(json!({"id":user,"authProvider":provider}));
        }
    }
    Ok(json!({"canManage":true,"accounts":members}))
}
/// The accounts whose sign-in mode `member_authentications` may show: the members of
/// this organization, for a holder of members.manage and auth.manage. The HTTP layer asks
/// the identity service for these accounts only (backlog #14).
pub(crate) async fn member_account_ids(tx: &mut Tx, a: &Actor) -> Result<Vec<Uuid>> {
    a.require("members.manage")?;
    if !a.can("auth.manage") {
        return Ok(Vec::new());
    }
    let rows = db::rows(
        tx,
        "SELECT user_id AS id FROM memberships WHERE org_id=$1 ORDER BY user_id LIMIT 1000",
        &[id(a.org)],
    )
    .await?;
    rows.iter().map(|row| uuid(&row["id"])).collect()
}
/// The active members `instance_admins` may propose, whose accounts the HTTP layer reads.
pub(crate) async fn instance_admin_candidate_ids(tx: &mut Tx, a: &Actor) -> Result<Vec<Uuid>> {
    let rows = db::rows(
        tx,
        "SELECT a.id FROM memberships m JOIN accounts a ON a.id=m.user_id \
         WHERE m.org_id=$1 AND m.deactivated_at IS NULL \
         ORDER BY a.name,a.id \
         LIMIT 1000",
        &[id(a.org)],
    )
    .await?;
    rows.iter().map(|row| uuid(&row["id"])).collect()
}
/// Checks, then records, a change of a member's sign-in mode. The HTTP layer
/// calls it before the identity service applies the change (`applied: false`) and once
/// it did (`applied: true`, audited). Never for the actor themselves; an owner or an
/// administrator only by an owner, as for their access role.
pub(crate) async fn set_member_authentication(
    tx: &mut Tx,
    a: &Actor,
    user: Uuid,
    identity: Option<&Value>,
) -> Result<Value> {
    a.require("members.manage")?;
    a.require("auth.manage")?;
    if user == a.user {
        return Err(Error::new(403, "SELF_AUTHENTICATION"));
    }
    let facts = identity.ok_or_else(Error::invalid)?;
    let after = facts["authProvider"]
        .as_str()
        .filter(|value| AUTH_PROVIDERS.contains(value))
        .ok_or_else(Error::invalid)?;
    let rows = db::rows(
        tx,
        "SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2 FOR UPDATE",
        &[id(a.org), id(user)],
    )
    .await?;
    let Some(row) = rows.first() else {
        return Err(Error::new(404, "NOT_FOUND"));
    };
    if row["role"] != "member" {
        a.owner()?;
    }
    if facts["applied"] == true {
        // A new password or a new sign-in mode revokes the member's
        // feed tokens, in every organization.
        let revoked = db::one(
            tx,
            "SELECT scalengi_revoke_feed_tokens($1) AS revoked",
            &[id(user)],
        )
        .await?;
        let revoked = revoked["revoked"].clone();
        // The same mode again only sets a password chosen by the administrator.
        let (action, details) = if facts["previous"] == after {
            (
                "member.password_set",
                json!({"authProvider":after,"odataTokensRevoked":revoked}),
            )
        } else {
            (
                "member.authentication_changed",
                json!({"before":facts["previous"],"after":after,"odataTokensRevoked":revoked}),
            )
        };
        auth::audit_detail(tx, a, action, user, None, details).await?;
    } else {
        auth::audit_unchanged(tx).await?;
    }
    Ok(json!({"authProvider":after}))
}
/// Access role and function names of a member, for the details of an event.
async fn member_snapshot(tx: &mut Tx, a: &Actor, user: Uuid) -> Result<(Value, Vec<String>)> {
    let row = db::one(
        tx,
        "SELECT (SELECT r.name FROM memberships m \
         JOIN access_roles r ON r.org_id=m.org_id AND r.id=m.access_role_id \
         WHERE m.org_id=$1 AND m.user_id=$2) AS \"accessRole\",\
         coalesce((SELECT array_agg(b.name ORDER BY b.name) FROM role_members rm \
         JOIN business_roles b ON b.org_id=rm.org_id AND b.id=rm.role_id \
         WHERE rm.org_id=$1 AND rm.user_id=$2),'{}') AS functions",
        &[id(a.org), id(user)],
    )
    .await?;
    let functions = row["functions"]
        .as_array()
        .map(|names| {
            names
                .iter()
                .filter_map(|n| n.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    Ok((row["accessRole"].clone(), functions))
}
pub(crate) async fn change_member(
    tx: &mut Tx,
    a: &Actor,
    user: Uuid,
    input: Option<&MemberUpdate>,
) -> Result<Value> {
    a.require("members.manage")?;
    let (access_before, functions_before) = member_snapshot(tx, a, user).await?;
    let row = db::one(
        tx,
        "SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2",
        &[id(a.org), id(user)],
    )
    .await?;
    let role = input.map(|v| v.role.as_str());
    // Owners and administrators are changed or removed by an owner only; a member is
    // removed by any manager of the members, within the rule below.
    if row["role"] != "member" || (input.is_some() && role != Some("member")) {
        a.owner()?;
    }
    require_manageable(tx, a, user).await?;
    if row["role"] == "owner" && role != Some("owner") {
        let count = db::one(
            tx,
            "SELECT count(*)::int AS count FROM memberships WHERE org_id=$1 AND role='owner'",
            &[id(a.org)],
        )
        .await?;
        if count["count"].as_i64().unwrap_or(1) <= 1 {
            return Err(Error::new(409, "LAST_OWNER"));
        }
    }
    if let Some(v) = input {
        let access = member_access_role(tx, a, v.role, v.access_role_id).await?;
        // A delegated manager keeps their own access role: only someone else changes it.
        if user == a.user && a.role == auth::Role::Member {
            let current = db::one(
                tx,
                "SELECT m.access_role_id AS id,r.system_key AS \"systemKey\" \
                 FROM memberships m \
                 JOIN access_roles r ON r.org_id=m.org_id AND r.id=m.access_role_id \
                 WHERE m.org_id=$1 AND m.user_id=$2",
                &[id(a.org), id(user)],
            )
            .await?;
            let unchanged = match &access {
                Param::Id(Some(chosen)) => current["id"] == json!(chosen),
                _ => current["systemKey"] == "member",
            };
            if !unchanged {
                return Err(Error::new(409, "SELF_ROLE_CHANGE"));
            }
        }
        // A null access role lets the database pick the system role of the governance level.
        db::execute(
            tx,
            "UPDATE memberships SET role=$3,access_role_id=$4 WHERE org_id=$1 AND user_id=$2",
            &[id(a.org), id(user), text(v.role.as_str()), access],
        )
        .await?;
        assign(tx, a, user, &v.role_ids).await?;
    } else {
        db::execute(
            tx,
            "DELETE FROM memberships WHERE org_id=$1 AND user_id=$2",
            &[id(a.org), id(user)],
        )
        .await?;
    }
    let (action, details) = match role {
        Some(role) if input.is_some() => {
            // The access role and the functions are what decide the rights.
            let (access_after, functions_after) = member_snapshot(tx, a, user).await?;
            let mut details = json!({"before":row["role"],"after":role});
            if access_after != access_before {
                details["accessRoleBefore"] = access_before;
                details["accessRoleAfter"] = access_after;
            }
            auth::audit_list_changes(
                &mut details,
                "functions",
                &functions_before,
                &functions_after,
            );
            ("member.updated", details)
        }
        _ => (
            "member.removed",
            json!({"role":row["role"],"accessRole":access_before,"functions":functions_before.join(", ")}),
        ),
    };
    auth::audit_detail(tx, a, action, user, None, details).await?;
    Ok(json!({"ok":true}))
}
/// Deactivates or reactivates a member. The membership, its access role and its
/// functions stay; scalengi_actor_access() refuses a deactivated member from their next
/// request. Never the actor themselves nor an owner; an administrator only by an owner.
pub(crate) async fn set_member_active(
    tx: &mut Tx,
    a: &Actor,
    user: Uuid,
    input: &MemberActive,
) -> Result<Value> {
    a.require("members.manage")?;
    let active = input.active;
    if user == a.user {
        return Err(Error::new(409, "SELF_DEACTIVATION"));
    }
    let rows = db::rows(
        tx,
        "SELECT role FROM memberships WHERE org_id=$1 AND user_id=$2 FOR UPDATE",
        &[id(a.org), id(user)],
    )
    .await?;
    let Some(row) = rows.first() else {
        return Err(Error::new(404, "NOT_FOUND"));
    };
    if row["role"] == "owner" {
        return Err(Error::new(409, "OWNER_ALWAYS_ACTIVE"));
    }
    if row["role"] != "member" {
        a.owner()?;
    }
    require_manageable(tx, a, user).await?;
    db::execute(
        tx,
        "UPDATE memberships \
         SET deactivated_at=CASE WHEN $3 THEN NULL ELSE coalesce(deactivated_at,\
         now()) END \
         WHERE org_id=$1 AND user_id=$2",
        &[id(a.org), id(user), Param::Bool(active)],
    )
    .await?;
    // Deactivation revokes the member's feed tokens; reactivating
    // does not bring them back (row policy of the feed tokens).
    let revoked = if active {
        0
    } else {
        db::execute(
            tx,
            "UPDATE odata_feed_tokens \
             SET revoked_at=now() \
             WHERE org_id=$1 AND user_id=$2 AND revoked_at IS NULL",
            &[id(a.org), id(user)],
        )
        .await?
    };
    auth::audit_detail(
        tx,
        a,
        if active {
            "member.reactivated"
        } else {
            "member.deactivated"
        },
        user,
        None,
        if active {
            json!({"role":row["role"]})
        } else {
            json!({"role":row["role"],"odataTokensRevoked":revoked})
        },
    )
    .await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn save_role(
    tx: &mut Tx,
    a: &Actor,
    target: Option<Uuid>,
    input: &Value,
) -> Result<Value> {
    a.require("functions.manage")?;
    let parent = optional_id(&input["parentId"])?;
    if let Param::Id(Some(parent)) = parent {
        db::one(
            tx,
            "SELECT id FROM business_roles WHERE org_id=$1 AND id=$2",
            &[id(a.org), id(parent)],
        )
        .await?;
        if let Some(target) = target {
            let ancestors = db::rows(
                tx,
                "WITH RECURSIVE tree AS (SELECT id,parent_id FROM business_roles \
                 WHERE org_id=$1 AND id=$2 UNION SELECT r.id,r.parent_id FROM business_roles r \
                 JOIN tree t ON t.parent_id=r.id WHERE r.org_id=$1) \
                 SELECT id \
                 FROM tree",
                &[id(a.org), id(parent)],
            )
            .await?;
            if ancestors.iter().any(|v| v["id"] == target.to_string()) {
                return Err(Error::new(409, "ROLE_CYCLE"));
            }
        }
    }
    let dest = target.unwrap_or_else(Uuid::new_v4);
    let aliases = aliases_to_save(tx, a, dest, input).await?;
    // Name, aliases and place in the tree, before and after.
    const PLACE: &str = "SELECT r.name,array_to_string(r.aliases,', ') AS aliases,p.name AS parent \
                         FROM business_roles r \
                         LEFT JOIN business_roles p ON p.org_id=r.org_id AND p.id=r.parent_id \
                         WHERE r.org_id=$1 AND r.id=$2";
    let before = match target {
        Some(target) => db::rows(tx, PLACE, &[id(a.org), id(target)])
            .await?
            .into_iter()
            .next()
            .unwrap_or(Value::Null),
        None => Value::Null,
    };
    if target.is_some() {
        db::one(
            tx,
            "UPDATE business_roles \
             SET name=$3,parent_id=$4,aliases=CASE WHEN $6 THEN $5::text[] ELSE aliases END \
             WHERE org_id=$1 AND id=$2 \
             RETURNING id",
            &[
                id(a.org),
                id(dest),
                text(string(input, "name")?),
                optional_id(&input["parentId"])?,
                Param::Texts(aliases.clone().unwrap_or_default()),
                Param::Bool(aliases.is_some()),
            ],
        )
        .await?;
    } else {
        auth::capacity(tx, a, "business_roles", 500, None).await?;
        db::execute(
            tx,
            "INSERT INTO business_roles(org_id,id,name,parent_id,aliases) \
             VALUES($1,$2,$3,$4,$5::text[])",
            &[
                id(a.org),
                id(dest),
                text(string(input, "name")?),
                optional_id(&input["parentId"])?,
                Param::Texts(aliases.clone().unwrap_or_default()),
            ],
        )
        .await?;
    }
    let after = db::one(tx, PLACE, &[id(a.org), id(dest)]).await?;
    let mut details = json!({"name":after["name"],"parent":after["parent"]});
    if before.is_null() {
        details["creation"] = json!(true);
        if after["aliases"] != "" {
            details["aliases"] = after["aliases"].clone();
        }
    } else {
        auth::audit_field_changes(
            &mut details,
            &["name", "aliases", "parent"],
            &before,
            &after,
        );
    }
    auth::audit_detail(tx, a, "role.saved", dest, None, details).await?;
    Ok(json!({"id":dest}))
}
/// The aliases a save sets: absent keeps them (None), a list replaces them. Up to five,
/// 1 to 60 characters each, distinct, and neither the name nor an alias of another
/// function of the organization.
async fn aliases_to_save(
    tx: &mut Tx,
    a: &Actor,
    role: Uuid,
    input: &Value,
) -> Result<Option<Vec<String>>> {
    let Some(list) = input.get("aliases").filter(|v| !v.is_null()) else {
        return Ok(None);
    };
    let name = string(input, "name")?.trim().to_lowercase();
    let mut aliases: Vec<String> = Vec::new();
    for value in list.as_array().ok_or_else(Error::invalid)? {
        let alias = value.as_str().ok_or_else(Error::invalid)?.trim().to_owned();
        let count = alias.chars().count();
        if count == 0 || count > 60 {
            return Err(Error::invalid());
        }
        let lower = alias.to_lowercase();
        if lower == name || aliases.iter().any(|a| a.to_lowercase() == lower) {
            continue;
        }
        aliases.push(alias);
    }
    if aliases.len() > 5 {
        return Err(Error::invalid());
    }
    let taken = db::one(
        tx,
        "SELECT EXISTS(SELECT 1 FROM business_roles r \
         WHERE r.org_id=$1 AND r.id<>$2 AND EXISTS(SELECT 1 \
         FROM unnest($3::text[]) w \
         WHERE lower(w)=lower(r.name) OR lower(w)=ANY(SELECT lower(x) FROM unnest(r.aliases) x))) \
         AS taken",
        &[id(a.org), id(role), Param::Texts(aliases.clone())],
    )
    .await?;
    if taken["taken"] == true {
        return Err(Error::new(409, "ROLE_ALIAS_TAKEN"));
    }
    Ok(Some(aliases))
}
/// Deletes a business function. Its members lose it and the access granted through it
/// goes (cascade); a function with sub-functions or named in a process's
/// responsibilities is refused with a code that says why.
pub(crate) async fn delete_role(tx: &mut Tx, a: &Actor, target: Uuid) -> Result<Value> {
    a.require("functions.manage")?;
    let uses = db::one(
        tx,
        "SELECT (SELECT count(*)::int FROM business_roles \
         WHERE org_id=$1 AND parent_id=$2) AS children,\
         (SELECT count(*)::int FROM modeling_responsibilities \
         WHERE org_id=$1 AND role_id=$2) AS responsibilities,\
         (SELECT count(*)::int \
         FROM (SELECT steps FROM validation_workflows \
         WHERE org_id=$1) c, jsonb_array_elements(c.steps) step, \
         jsonb_array_elements(coalesce(step->'validators',\
         '[]')||coalesce(step->'backups','[]')) subject \
         WHERE subject->>'subjectType'='role' \
         AND subject->>'subjectId'=$2::text) AS validation",
        &[id(a.org), id(target)],
    )
    .await?;
    if uses["children"].as_i64().unwrap_or(0) > 0 {
        return Err(Error::new(409, "ROLE_HAS_CHILDREN"));
    }
    if uses["responsibilities"].as_i64().unwrap_or(0) > 0 {
        return Err(Error::new(409, "ROLE_HAS_RESPONSIBILITIES"));
    }
    // A function named in a validation circuit stays.
    if uses["validation"].as_i64().unwrap_or(0) > 0 {
        return Err(Error::new(409, "ROLE_IN_VALIDATION"));
    }
    // What the cascade takes away with the function.
    let cascade = db::one(
        tx,
        "SELECT (SELECT count(*)::int FROM role_members \
         WHERE org_id=$1 AND role_id=$2) AS members,\
         (SELECT count(*)::int FROM catalog_permissions \
         WHERE org_id=$1 AND role_id=$2)+(SELECT count(*)::int FROM category_permissions \
         WHERE org_id=$1 AND role_id=$2)+(SELECT count(*)::int FROM process_permissions \
         WHERE org_id=$1 AND role_id=$2)+(SELECT count(*)::int \
         FROM inventory_permissions WHERE org_id=$1 AND role_id=$2) AS grants",
        &[id(a.org), id(target)],
    )
    .await?;
    let gone = db::one(
        tx,
        "DELETE FROM business_roles WHERE org_id=$1 AND id=$2 RETURNING name",
        &[id(a.org), id(target)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "role.deleted",
        target,
        gone["name"].as_str(),
        json!({"name":gone["name"],"members":cascade["members"],"grants":cascade["grants"]}),
    )
    .await?;
    Ok(json!({"ok":true}))
}
pub(crate) async fn catalog_roles(tx: &mut Tx, a: &Actor) -> Result<Vec<Uuid>> {
    db::rows(
        tx,
        "SELECT role_id AS id FROM role_members WHERE org_id=$1 AND user_id=$2",
        &[id(a.org), id(a.user)],
    )
    .await?
    .iter()
    .map(|v| uuid(&v["id"]))
    .collect()
}
/// The functions to choose from with their aliases, found by either.
pub(crate) async fn roles_with_aliases(tx: &mut Tx, a: &Actor) -> Result<Vec<Value>> {
    db::rows(
        tx,
        "SELECT id,name,aliases FROM business_roles WHERE org_id=$1 ORDER BY name LIMIT 500",
        &[id(a.org)],
    )
    .await
}
/// The first alias of each function that has one, the short name the RACI matrix shows.
pub(crate) async fn role_aliases(
    tx: &mut Tx,
    a: &Actor,
    roles: Vec<Uuid>,
) -> Result<std::collections::HashMap<String, Value>> {
    if roles.is_empty() {
        return Ok(Default::default());
    }
    Ok(db::rows(
        tx,
        "SELECT id,aliases[1] AS alias FROM business_roles \
         WHERE org_id=$1 AND id=ANY($2::uuid[]) AND cardinality(aliases)>0",
        &[id(a.org), Param::Ids(roles)],
    )
    .await?
    .into_iter()
    .map(|v| {
        (
            v["id"].as_str().unwrap_or("").to_owned(),
            v["alias"].clone(),
        )
    })
    .collect())
}
pub(crate) async fn directory(tx: &mut Tx, a: &Actor) -> Result<Value> {
    Ok(json!({"members":db::rows(tx,"SELECT a.id,a.name \
                                     FROM accounts a \
                                     JOIN memberships m ON m.user_id=a.id AND m.org_id=$1 \
                                     WHERE m.user_id IS DISTINCT FROM nullif(current_setting('app.view_as',true),'')::uuid \
                                     ORDER BY a.name \
                                     LIMIT 1000",&[id(a.org)]).await?,"roles":db::rows(tx,"SELECT id,name FROM business_roles WHERE org_id=$1 ORDER BY name LIMIT 500",&[id(a.org)]).await?}))
}
/// The catalogue permissions each member's access role allows, so
/// the screen can say when a grant stays capped by the role. Administrators hold them all.
pub(crate) async fn member_ceilings(tx: &mut Tx, a: &Actor) -> Result<Value> {
    db::one(
        tx,
        "SELECT coalesce(jsonb_object_agg(m.user_id::text,\
         CASE WHEN m.role<>'member' THEN to_jsonb(ARRAY['process.read','process.edit',\
         'catalog.create_process',\
         'catalog.configure']) ELSE coalesce((SELECT jsonb_agg(p.permission \
         ORDER BY p.permission) FROM access_role_permissions p \
         WHERE p.org_id=m.org_id AND p.role_id=m.access_role_id \
         AND p.permission IN ('process.read','process.edit','catalog.create_process',\
         'catalog.configure')),'[]'::jsonb) END),'{}'::jsonb) AS ceilings \
         FROM memberships m \
         WHERE m.org_id=$1 \
         AND m.user_id IS DISTINCT FROM nullif(current_setting('app.view_as',true),'')::uuid",
        &[id(a.org)],
    )
    .await
    .map(|v| v["ceilings"].clone())
}
pub(crate) async fn labels(
    tx: &mut Tx,
    a: &Actor,
    users: Vec<Uuid>,
    roles: Vec<Uuid>,
) -> Result<std::collections::HashMap<String, Value>> {
    let mut list = db::rows(
        tx,
        "SELECT a.id,a.name \
         FROM accounts a \
         JOIN memberships m ON m.user_id=a.id AND m.org_id=$1 \
         WHERE a.id=ANY($2::uuid[])",
        &[id(a.org), Param::Ids(users)],
    )
    .await?;
    list.extend(
        db::rows(
            tx,
            "SELECT id,name FROM business_roles WHERE org_id=$1 AND id=ANY($2::uuid[])",
            &[id(a.org), Param::Ids(roles)],
        )
        .await?,
    );
    Ok(list
        .into_iter()
        .map(|v| (v["id"].as_str().unwrap_or("").to_owned(), v["name"].clone()))
        .collect())
}

/// Call within the organization transaction, after membership and the parent lock.
/// Modules absent from this binary are reported disabled (ADR 0030).
pub async fn modules(tx: &mut Tx, a: &Actor) -> Result<Value> {
    Ok(crate::editions::effective(
        &db::one(
            tx,
            "SELECT modules FROM organizations WHERE id=$1",
            &[id(a.org)],
        )
        .await?["modules"],
    ))
}
pub(crate) async fn set_module(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require("org.settings")?;
    let key = string(input, "module")?;
    // Modeling is the permanent base of the platform.
    if key == "modeling" {
        return Err(Error::invalid());
    }
    if !crate::editions::compiled(key) {
        return Err(Error::new(409, "MODULE_NOT_INSTALLED"));
    }
    let enabled = input["enabled"].as_bool().ok_or_else(Error::invalid)?;
    let was = modules(tx, a).await?[key].clone();
    db::execute(
        tx,
        "UPDATE organizations \
         SET modules=jsonb_set(modules,ARRAY[$1::text],$2::jsonb) \
         WHERE id=$3",
        &[text(key), json(&json!(enabled)), id(a.org)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        &format!(
            "module.{key}.{}",
            if enabled { "enabled" } else { "disabled" }
        ),
        a.org,
        None,
        json!({"module":key,"before":was,"after":enabled}),
    )
    .await?;
    modules(tx, a).await
}

/// Modeling guidance per library: when a library's guidance is on, links that break
/// its notation are refused with advice; when off, links are free.
pub(crate) async fn modeling_guidance(tx: &mut Tx, a: &Actor) -> Result<Value> {
    db::one(
        tx,
        "SELECT bpmn_guidance_enabled AS bpmn,archimate_guidance_enabled AS archimate,\
         grafcet_guidance_enabled AS grafcet,uml_guidance_enabled AS uml \
         FROM organizations \
         WHERE id=$1",
        &[id(a.org)],
    )
    .await
}
pub(crate) async fn save_modeling_guidance(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require("org.settings")?;
    let old = modeling_guidance(tx, a).await?;
    let flag = |k: &str| input[k].as_bool().ok_or_else(Error::invalid);
    let (bpmn, archimate, grafcet, uml) = (
        flag("bpmn")?,
        flag("archimate")?,
        flag("grafcet")?,
        flag("uml")?,
    );
    db::execute(
        tx,
        "UPDATE organizations \
         SET bpmn_guidance_enabled=$2,archimate_guidance_enabled=$3,\
         grafcet_guidance_enabled=$4,uml_guidance_enabled=$5 \
         WHERE id=$1",
        &[
            id(a.org),
            Param::Bool(bpmn),
            Param::Bool(archimate),
            Param::Bool(grafcet),
            Param::Bool(uml),
        ],
    )
    .await?;
    // Only the libraries whose guidance changed, as "before → after" would read.
    let mut details = serde_json::Map::new();
    for (library, now) in [
        ("bpmn", bpmn),
        ("archimate", archimate),
        ("grafcet", grafcet),
        ("uml", uml),
    ] {
        if old[library] != now {
            details.insert(library.into(), json!(now));
        }
    }
    auth::audit_detail(
        tx,
        a,
        "organization.modeling-guidance.updated",
        a.org,
        None,
        Value::Object(details),
    )
    .await?;
    modeling_guidance(tx, a).await
}
/// Responsibility mode: which subjects may be named responsible on diagram
/// elements. `functions`, `users` or `both` (the default, existing organizations included).
pub(crate) async fn responsibility_mode(tx: &mut Tx, a: &Actor) -> Result<Value> {
    db::one(
        tx,
        "SELECT responsibility_mode AS mode FROM organizations WHERE id=$1",
        &[id(a.org)],
    )
    .await
}
/// Whether users and business functions (`role`) may receive a new responsibility in `mode`.
/// An unknown value falls back to both, the historical behavior.
pub(crate) fn subject_types_of(mode: Option<&str>) -> (bool, bool) {
    match mode {
        Some("functions") => (false, true),
        Some("users") => (true, false),
        _ => (true, true),
    }
}
/// Subject types (`user`, `role`) that may receive a new responsibility.
pub(crate) async fn responsibility_subject_types(tx: &mut Tx, a: &Actor) -> Result<(bool, bool)> {
    let mode = responsibility_mode(tx, a).await?;
    Ok(subject_types_of(mode["mode"].as_str()))
}
pub(crate) async fn save_responsibility_mode(
    tx: &mut Tx,
    a: &Actor,
    input: &Value,
) -> Result<Value> {
    a.require("org.settings")?;
    let mode = match input["mode"].as_str() {
        Some(mode @ ("functions" | "users" | "both")) => mode,
        _ => return Err(Error::invalid()),
    };
    let old = responsibility_mode(tx, a).await?;
    db::execute(
        tx,
        "UPDATE organizations SET responsibility_mode=$2 WHERE id=$1",
        &[id(a.org), text(mode)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "organization.responsibility-mode.updated",
        a.org,
        None,
        json!({"before":old["mode"],"after":mode}),
    )
    .await?;
    responsibility_mode(tx, a).await
}
/// Texts in several languages (ADR 0057): on or off, the language of the texts already
/// stored, and those people translate into. Turning it off or leaving a language out keeps
/// the translations; they show again when it comes back.
pub(crate) async fn save_content_languages(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require("org.settings")?;
    let enabled = input["enabled"].as_bool().ok_or_else(Error::invalid)?;
    let reference = string(input, "reference")?;
    let asked: Vec<&str> = input["languages"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(|locale| locale.as_str().ok_or_else(Error::invalid))
        .collect::<Result<_>>()?;
    // In the shipped order, each once.
    let languages: Vec<String> = LOCALES
        .iter()
        .filter(|locale| asked.contains(*locale))
        .map(|&locale| locale.to_owned())
        .collect();
    if languages.len() != asked.len()
        || asked.contains(&reference)
        || !LOCALES.contains(&reference)
        || (enabled && languages.is_empty())
    {
        return Err(Error::invalid());
    }
    let listed = languages.join(", ");
    let saved = db::one(
        tx,
        "UPDATE organizations \
         SET content_translations_enabled=$2,content_reference_locale=$3,content_locales=$4 \
         WHERE id=$1 \
         RETURNING content_translations_enabled AS enabled,\
         content_reference_locale AS reference,to_jsonb(content_locales) AS languages",
        &[
            id(a.org),
            Param::Bool(enabled),
            text(reference),
            Param::Texts(languages),
        ],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "organization.content-languages.updated",
        a.org,
        None,
        json!({"enabled":enabled,"reference":reference,"languages":listed}),
    )
    .await?;
    Ok(saved)
}
/// Languages offered to the organization's members (ADR 0033). The contract already restricts
/// values to shipped locales; uniqueness and default membership are re-checked here because the
/// JSON Schema used at runtime cannot express them, and again by SQL constraints.
pub(crate) async fn save_language_settings(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require("org.settings")?;
    let available: Vec<String> = input["available"]
        .as_array()
        .ok_or_else(Error::invalid)?
        .iter()
        .map(|locale| {
            locale
                .as_str()
                .map(str::to_owned)
                .ok_or_else(Error::invalid)
        })
        .collect::<Result<_>>()?;
    let default = string(input, "default")?;
    let unique: std::collections::HashSet<&String> = available.iter().collect();
    if available.is_empty()
        || unique.len() != available.len()
        || !available.iter().any(|locale| locale == default)
    {
        return Err(Error::invalid());
    }
    let saved = db::one(
        tx,
        "UPDATE organizations \
         SET available_locales=$2,default_locale=$3 \
         WHERE id=$1 \
         RETURNING available_locales AS available,default_locale AS \"default\"",
        &[id(a.org), Param::Texts(available), text(default)],
    )
    .await?;
    let listed = saved["available"]
        .as_array()
        .map(|locales| {
            locales
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    auth::audit_detail(
        tx,
        a,
        "organization.languages.updated",
        a.org,
        None,
        json!({"languages":listed,"default":saved["default"]}),
    )
    .await?;
    Ok(saved)
}

/// Access roles of the organization (ADR 0032). Readable to whoever assigns or edits roles.
pub(crate) async fn access_roles(tx: &mut Tx, a: &Actor, known: &[String]) -> Result<Value> {
    if !a.can("roles.manage") && !a.can("members.manage") {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let roles = db::rows(
        tx,
        "SELECT r.id,r.name,r.system_key AS \"systemKey\",r.renamed,\
         coalesce((SELECT array_agg(p.permission ORDER BY p.permission) \
         FROM access_role_permissions p \
         WHERE p.org_id=r.org_id AND p.role_id=r.id),'{}'::text[]) AS permissions,\
         (SELECT count(*)::int FROM memberships m \
         WHERE m.org_id=r.org_id AND m.access_role_id=r.id \
         AND m.user_id IS DISTINCT FROM nullif(current_setting('app.view_as',true),'')::uuid) AS \"memberCount\" \
         FROM access_roles r \
         WHERE r.org_id=$1 \
         ORDER BY r.system_key IS NULL,\
         CASE r.system_key WHEN 'admin' THEN 0 WHEN 'member' THEN 1 ELSE 2 END,\
         lower(r.name) \
         LIMIT 200",
        &[id(a.org)],
    )
    .await?;
    let defaults = db::one(
        tx,
        "SELECT scalengi_default_permissions('member') AS member,\
         scalengi_default_permissions('viewer') AS viewer",
        &[],
    )
    .await?;
    let filter = |list: &Value| -> Value {
        json!(
            list.as_array()
                .into_iter()
                .flatten()
                .filter(|key| key
                    .as_str()
                    .is_some_and(|key| known.iter().any(|k| k == key)))
                .collect::<Vec<_>>()
        )
    };
    Ok(json!({
        "roles": roles,
        "available": known,
        "defaults": {"member": filter(&defaults["member"]), "viewer": filter(&defaults["viewer"])},
    }))
}
/// Permissions sent for a role. A delegated manager adds only what it holds itself, and may
/// keep or remove what the role already had.
fn granted(a: &Actor, sent: &[String], known: &[String], kept: &[String]) -> Result<Vec<String>> {
    let mut keys: Vec<String> = Vec::new();
    for key in sent {
        let key = key.as_str();
        if !known.iter().any(|k| k == key) {
            return Err(Error::invalid());
        }
        if !a.can(key) && !kept.iter().any(|k| k == key) {
            return Err(Error::new(403, "ROLE_RIGHTS_NOT_HELD"));
        }
        if !keys.iter().any(|k| k == key) {
            keys.push(key.to_owned());
        }
    }
    // One takes away only what one could hand out again.
    if kept
        .iter()
        .any(|key| known.contains(key) && !a.can(key) && !keys.contains(key))
    {
        return Err(Error::new(403, "ROLE_RIGHTS_NOT_HELD"));
    }
    Ok(keys)
}
/// A permission that configures or writes inventories brings the
/// reading it needs; without it the role could not reach what it configures.
const DEPENDENCIES: &[(&str, &[&str])] = &[
    ("inventory.browse", &["inventory.read"]),
    ("inventory.edit", &["inventory.read", "inventory.browse"]),
    (
        "inventory.configure",
        &["inventory.read", "inventory.browse"],
    ),
    ("metamodel.manage", &["inventory.read", "inventory.browse"]),
    ("odata.manage", &["inventory.read", "inventory.browse"]),
];
fn with_dependencies(mut keys: Vec<String>, known: &[String]) -> Vec<String> {
    for (key, needs) in DEPENDENCIES {
        if keys.iter().any(|k| k == key) {
            for need in *needs {
                if known.iter().any(|k| k == need) && !keys.iter().any(|k| k == need) {
                    keys.push((*need).to_owned());
                }
            }
        }
    }
    keys
}
/// Creates a custom role or changes one. The system administrator is immutable (D2).
/// Membre and Lecteur are changed by an administrator only, who
/// may rename them too: their key stays, the interface then shows the new name.
pub(crate) async fn save_access_role(
    tx: &mut Tx,
    a: &Actor,
    target: Option<Uuid>,
    input: &AccessRoleInput,
    known: &[String],
) -> Result<Value> {
    a.require("roles.manage")?;
    let name = input.name.as_str();
    let permissions: Vec<String>;
    let role = if let Some(target) = target {
        let row = db::one(
            tx,
            "SELECT system_key AS \"systemKey\",\
             coalesce((SELECT array_agg(p.permission) FROM access_role_permissions p \
             WHERE p.org_id=r.org_id AND p.role_id=r.id),'{}'::text[]) AS permissions \
             FROM access_roles r \
             WHERE org_id=$1 AND id=$2 FOR UPDATE",
            &[id(a.org), id(target)],
        )
        .await?;
        if row["systemKey"] == "admin" {
            return Err(Error::new(403, "FORBIDDEN"));
        }
        if !row["systemKey"].is_null() && a.role == auth::Role::Member {
            return Err(Error::new(403, "SYSTEM_ROLE_ADMIN_ONLY"));
        }
        let kept: Vec<String> = row["permissions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|key| key.as_str().map(str::to_owned))
            .collect();
        permissions = with_dependencies(granted(a, &input.permissions, known, &kept)?, known);
        if row["systemKey"].is_null() {
            db::execute(
                tx,
                "UPDATE access_roles SET name=$3 WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(target), text(name)],
            )
            .await?;
        } else {
            // The stored default name brings the translated label back.
            db::execute(
                tx,
                "UPDATE access_roles \
                 SET name=$3,renamed=($3 <> CASE system_key WHEN 'member' THEN 'Membre' ELSE \
                 'Lecteur' END) \
                 WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(target), text(name)],
            )
            .await?;
        }
        target
    } else {
        permissions = with_dependencies(granted(a, &input.permissions, known, &[])?, known);
        auth::capacity(tx, a, "access_roles", 50, None).await?;
        let created = Uuid::new_v4();
        db::execute(
            tx,
            "INSERT INTO access_roles(org_id,id,name) VALUES($1,$2,$3)",
            &[id(a.org), id(created), text(name)],
        )
        .await?;
        created
    };
    // Which permissions the role gains and loses, not only how many it has.
    let before: Vec<String> = db::rows(
        tx,
        "SELECT permission \
         FROM access_role_permissions \
         WHERE org_id=$1 AND role_id=$2 AND permission=ANY($3::text[])",
        &[id(a.org), id(role), Param::Texts(known.to_vec())],
    )
    .await?
    .iter()
    .filter_map(|row| row["permission"].as_str().map(str::to_owned))
    .collect();
    let mut details = json!({"name":name,"permissions":permissions.len()});
    auth::audit_list_changes(&mut details, "permissions", &before, &permissions);
    // Permissions of an extension absent from this installation stay stored, without effect.
    db::execute(
        tx,
        "DELETE FROM access_role_permissions \
         WHERE org_id=$1 AND role_id=$2 AND permission=ANY($3::text[])",
        &[id(a.org), id(role), Param::Texts(known.to_vec())],
    )
    .await?;
    db::execute(
        tx,
        "INSERT INTO access_role_permissions(org_id,role_id,permission) \
         SELECT $1,$2,unnest($3::text[])",
        &[id(a.org), id(role), Param::Texts(permissions)],
    )
    .await?;
    auth::audit_detail(tx, a, "access-role.saved", role, None, details).await?;
    Ok(json!({"id":role}))
}
/// Only custom roles without members can be deleted (D3).
pub(crate) async fn delete_access_role(tx: &mut Tx, a: &Actor, target: Uuid) -> Result<Value> {
    a.require("roles.manage")?;
    let row = db::one(
        tx,
        "SELECT name,system_key AS \"systemKey\",\
         (SELECT count(*)::int FROM memberships m \
         WHERE m.org_id=r.org_id AND m.access_role_id=r.id) AS members \
         FROM access_roles r \
         WHERE org_id=$1 AND id=$2 FOR UPDATE",
        &[id(a.org), id(target)],
    )
    .await?;
    if !row["systemKey"].is_null() {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    if row["members"].as_i64() != Some(0) {
        return Err(Error::new(409, "RESOURCE_IN_USE"));
    }
    db::execute(
        tx,
        "DELETE FROM access_roles WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(target)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "access-role.deleted",
        target,
        row["name"].as_str(),
        Value::Null,
    )
    .await?;
    Ok(json!({"ok":true}))
}
/// Administrators of the instance, read from the identity service by
/// an instance administrator (`identity` carries its accounts), with the active members of
/// this organization who could become one. Anyone else learns only that they cannot.
pub(crate) async fn instance_admins(
    tx: &mut Tx,
    _a: &Actor,
    identity: Option<&Value>,
) -> Result<Value> {
    let Some(accounts) = identity.and_then(|facts| facts["accounts"].as_array()) else {
        return Ok(json!({"canManage":false,"admins":[],"candidates":[]}));
    };
    let mut admins = Vec::new();
    let mut known = std::collections::HashSet::new();
    for account in accounts {
        if account["role"] == "admin" {
            known.insert(account["id"].as_str().unwrap_or("").to_owned());
            if account["isActive"] == true {
                admins.push(json!({
                    "id":account["id"],"email":account["email"],"displayName":account["displayName"],
                }));
            }
        }
    }
    let members = db::rows(
        tx,
        "SELECT a.id,a.email,a.name AS \"displayName\" \
         FROM memberships m \
         JOIN accounts a ON a.id=m.user_id \
         WHERE m.org_id=$1 AND m.deactivated_at IS NULL \
         ORDER BY a.name,a.id \
         LIMIT 1000",
        &[id(_a.org)],
    )
    .await?;
    let registered: std::collections::HashSet<String> = accounts
        .iter()
        .filter(|account| account["isActive"] == true)
        .filter_map(|account| account["id"].as_str().map(str::to_owned))
        .collect();
    let candidates: Vec<Value> = members
        .into_iter()
        .filter(|row| {
            let user = row["id"].as_str().unwrap_or("");
            registered.contains(user) && !known.contains(user)
        })
        .collect();
    Ok(json!({"canManage":true,"admins":admins,"candidates":candidates}))
}
/// Checks, then records, a change of who administers the instance. The HTTP layer
/// calls it before the identity service applies it (`applied: false`) and once it did.
/// Only a member of this organization is promoted from here; the event goes to its audit
/// log, the only log readable in V1.
pub(crate) async fn set_instance_admin(
    tx: &mut Tx,
    a: &Actor,
    user: Uuid,
    identity: Option<&Value>,
) -> Result<Value> {
    let facts = identity.ok_or_else(Error::invalid)?;
    let admin = facts["admin"].as_bool().ok_or_else(Error::invalid)?;
    if user == a.user && !admin {
        return Err(Error::new(409, "SELF_INSTANCE_ADMIN"));
    }
    let rows = db::rows(
        tx,
        "SELECT 1 AS found FROM memberships WHERE org_id=$1 AND user_id=$2",
        &[id(a.org), id(user)],
    )
    .await?;
    if rows.is_empty() && admin {
        return Err(Error::new(404, "NOT_FOUND"));
    }
    if facts["applied"] == true {
        auth::audit_detail(
            tx,
            a,
            if admin {
                "instance.admin.granted"
            } else {
                "instance.admin.revoked"
            },
            user,
            None,
            json!({"admin":admin}),
        )
        .await?;
    } else {
        auth::audit_unchanged(tx).await?;
    }
    Ok(json!({"admin":admin}))
}
/// Where single sign-on accounts land at their first sign-in. Read by anyone who
/// manages the members; changed by an instance administrator (`identity.instanceAdmin`).
pub(crate) async fn sso_provisioning(
    tx: &mut Tx,
    a: &Actor,
    identity: Option<&Value>,
    designated: Option<Uuid>,
) -> Result<Value> {
    let instance_admin = identity.is_some_and(|facts| facts["instanceAdmin"] == true);
    if !instance_admin && !a.can("members.manage") {
        return Err(Error::new(403, "FORBIDDEN"));
    }
    let rows = db::rows(
        tx,
        "SELECT org_id AS \"organizationId\",access_role_id AS \"accessRoleId\" \
         FROM instance_sso_provisioning",
        &[],
    )
    .await?;
    let (organization, role) = match rows.first() {
        Some(row) => (row["organizationId"].clone(), row["accessRoleId"].clone()),
        None => (json!(designated), Value::Null),
    };
    Ok(json!({
        "canManage": instance_admin,
        "organizationId": organization,
        "accessRoleId": role,
        "current": organization == json!(a.org),
    }))
}
pub(crate) async fn save_sso_provisioning(
    tx: &mut Tx,
    a: &Actor,
    input: &SsoProvisioningInput,
    identity: Option<&Value>,
) -> Result<Value> {
    if !identity.is_some_and(|facts| facts["instanceAdmin"] == true) {
        return Err(Error::new(403, "INSTANCE_ADMIN_REQUIRED"));
    }
    let role = Param::Id(input.access_role_id);
    db::one(
        tx,
        "SELECT scalengi_save_sso_provisioning($1,$2) AS saved",
        &[id(a.org), role.clone()],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "sso.provisioning.saved",
        a.org,
        None,
        json!({"accessRoleId":input.access_role_id}),
    )
    .await?;
    sso_provisioning(tx, a, identity, None).await
}

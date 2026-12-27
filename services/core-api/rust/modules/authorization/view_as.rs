//! Viewing as an access role and/or a function (ADR 0054). Rights are computed in SQL from
//! the account, its membership and its functions: the preview gives them a real, temporary
//! member instead of a second set of rules. The transaction that holds it is read-only from
//! then on and always rolls back.
use super::public::{Actor, Role, audit_detail, member};
use crate::{
    context::{ViewAs, ViewedFunction},
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    protocol::string,
};
use serde_json::{Value, json};
use sqlx_postgres::PgPool;
use uuid::Uuid;

/// Only the system administrator (owner included): `roles.manage` or `members.manage` is
/// not enough, and an administrator who lost the role is refused at the next request.
fn administrator(actor: Result<Actor>) -> Result<Actor> {
    match actor {
        Ok(actor) if actor.role != Role::Member => Ok(actor),
        Ok(_) => Err(Error::new(403, "VIEW_AS_FORBIDDEN")),
        Err(error) if error.kind == crate::error::Kind::Forbidden => {
            Err(Error::new(403, "VIEW_AS_FORBIDDEN"))
        }
        Err(error) => Err(error),
    }
}
/// The access role looked through; never another one when it no longer exists.
async fn access_role(tx: &mut Tx, a: &Actor, chosen: Option<Uuid>) -> Result<Value> {
    db::rows(
        tx,
        "SELECT r.id,r.name,r.system_key AS \"systemKey\",r.renamed \
         FROM access_roles r \
         WHERE r.org_id=$1 AND r.id=coalesce($2,(SELECT m.access_role_id \
         FROM memberships m WHERE m.org_id=$1 AND m.user_id=$3))",
        &[id(a.org), Param::Id(chosen), id(a.user)],
    )
    .await?
    .into_iter()
    .next()
    .ok_or_else(|| Error::new(409, "VIEW_AS_INVALID"))
}
/// The functions looked through, by name.
async fn functions(tx: &mut Tx, a: &Actor, chosen: Option<ViewedFunction>) -> Result<Vec<Value>> {
    match chosen {
        Some(ViewedFunction::Nobody) => Ok(Vec::new()),
        Some(ViewedFunction::One(function)) => {
            let found = db::rows(
                tx,
                "SELECT id,name FROM business_roles WHERE org_id=$1 AND id=$2",
                &[id(a.org), id(function)],
            )
            .await?;
            if found.is_empty() {
                return Err(Error::new(409, "VIEW_AS_INVALID"));
            }
            Ok(found)
        }
        None => {
            db::rows(
                tx,
                "SELECT b.id,b.name FROM role_members rm \
                 JOIN business_roles b ON b.org_id=rm.org_id AND b.id=rm.role_id \
                 WHERE rm.org_id=$1 AND rm.user_id=$2 \
                 ORDER BY b.name,b.id",
                &[id(a.org), id(a.user)],
            )
            .await
        }
    }
}
/// The transaction and the rights of someone who holds the chosen role and functions, and
/// nothing granted to the administrator by name. A change of the organization committed while
/// the preview starts, such as the deletion of that role, is newer than its snapshot: it
/// starts again on a fresh one, which knows whether the choice still exists.
pub(super) async fn scoped(
    pool: &PgPool,
    user: Uuid,
    org: Uuid,
    choice: ViewAs,
) -> Result<(Tx, Actor)> {
    for _ in 0..3 {
        match begin(pool, user, org, choice).await {
            Err(error) if matches!(error.code, "BUSY" | "RESOURCE_IN_USE") => {}
            started => return started,
        }
    }
    Err(Error::new(503, "BUSY"))
}
async fn begin(pool: &PgPool, user: Uuid, org: Uuid, choice: ViewAs) -> Result<(Tx, Actor)> {
    let mut tx = db::begin_viewing(pool, user, org).await?;
    // The temporary member locks its organization and its role. The organization comes first,
    // as in every change: the other order deadlocks with the deletion of the role.
    db::rows(
        &mut tx,
        "SELECT id FROM organizations WHERE id=$1 FOR KEY SHARE",
        &[id(org)],
    )
    .await?;
    let real = administrator(member(&mut tx, user, org).await)?;
    let role = access_role(&mut tx, &real, choice.access_role).await?;
    let functions = functions(&mut tx, &real, choice.function)
        .await?
        .iter()
        .map(|function| super::public::uuid(&function["id"]))
        .collect::<Result<Vec<_>>>()?;
    // A new identifier each time: two requests at once never wait on each other's member.
    let viewed = Uuid::new_v4();
    db::execute(
        &mut tx,
        "SELECT set_config('app.user_id',$1,true),set_config('app.view_as',$1,true)",
        &[text(viewed.to_string())],
    )
    .await?;
    db::execute(
        &mut tx,
        "INSERT INTO accounts(id,email,name) VALUES($1,$2,$3)",
        &[
            id(viewed),
            text(format!("view-as-{viewed}@scalengi.invalid")),
            text("View as"),
        ],
    )
    .await?;
    let governance = if role["systemKey"] == "admin" {
        "admin"
    } else {
        "member"
    };
    db::execute(
        &mut tx,
        "INSERT INTO memberships(org_id,user_id,role,access_role_id) VALUES($1,$2,$3,$4)",
        &[
            id(org),
            id(viewed),
            text(governance),
            id(super::public::uuid(&role["id"])?),
        ],
    )
    .await?;
    db::execute(
        &mut tx,
        "INSERT INTO role_members(org_id,user_id,role_id) SELECT $1,$2,unnest($3::uuid[])",
        &[id(org), id(viewed), Param::Ids(functions)],
    )
    .await?;
    // PostgreSQL refuses to go back to read-write in the same transaction.
    db::execute(&mut tx, "SET TRANSACTION READ ONLY", &[]).await?;
    let actor = member(&mut tx, viewed, org).await?;
    Ok((tx, actor))
}
/// Start, change and exit of the preview, in the name of the real administrator. The answer
/// names what the interface announces for as long as the mode is on.
pub(crate) async fn record(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    let event = string(input, "event")?;
    let action = match event {
        "start" => "view-as.started",
        "change" => "view-as.changed",
        "exit" => "view-as.exited",
        _ => return Err(Error::invalid()),
    };
    let choice = ViewAs::parse(input["accessRoleId"].as_str(), input["functionId"].as_str())?;
    if a.role == Role::Member {
        return Err(Error::new(403, "VIEW_AS_FORBIDDEN"));
    }
    // Leaving is recorded even after the role or the function was deleted.
    let gone = |error: Error| {
        if event == "exit" && error.code == "VIEW_AS_INVALID" {
            Ok(Value::Null)
        } else {
            Err(error)
        }
    };
    let role = match access_role(tx, a, choice.access_role).await {
        Ok(role) => role,
        Err(error) => gone(error)?,
    };
    let functions = match functions(tx, a, choice.function).await {
        Ok(functions) => Value::Array(functions),
        Err(error) => gone(error)?,
    };
    let names: Vec<&str> = functions
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|function| function["name"].as_str())
        .collect();
    audit_detail(
        tx,
        a,
        action,
        a.org,
        None,
        json!({
            "accessRole":role["name"],
            "ownAccessRole":choice.access_role.is_none(),
            "function":names.join(", ").chars().take(4000).collect::<String>(),
            "ownFunctions":choice.function.is_none(),
        }),
    )
    .await?;
    Ok(json!({"accessRole":role,"functions":functions}))
}

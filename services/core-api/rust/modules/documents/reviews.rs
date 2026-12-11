//! Validation workflows: named per catalogue, one of them the default, off by
//! default; a category may follow it, use another or have none. A submitted version freezes the circuit in a review
//! round; any current validator of a step decides it, the last approval publishes.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, json as param_json, optional_id},
    modules::{
        authorization::public::{self as auth, Actor},
        catalog::public::{self as catalog, Level},
        notifications::public as notifications,
        organization::public as org,
    },
    protocol::string,
};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

/// The circuit that applies to a diagram now.
struct Circuit {
    enabled: bool,
    source: &'static str,
    name: Value,
    steps: Value,
    author_can_validate: bool,
    multi_step_validator: bool,
    /// Every step open at once instead of one after another.
    parallel: bool,
}
async fn circuit(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Circuit> {
    // The category's choice when it made one (a workflow, or none), else the default.
    let row = db::one(
        tx,
        "SELECT w.steps,w.author_can_validate AS author,\
         w.multi_step_validator AS multi,w.parallel,w.name,k.category_id IS NOT NULL AS \"fromCategory\" \
         FROM processes p \
         LEFT JOIN catalog_validation v ON v.org_id=p.org_id \
         AND v.catalog_id=p.catalog_id \
         LEFT JOIN category_validation k ON k.org_id=p.org_id \
         AND k.category_id=p.category_id \
         LEFT JOIN validation_workflows w ON w.org_id=p.org_id \
         AND w.id=CASE WHEN k.category_id IS NOT NULL THEN k.workflow_id \
         ELSE v.default_workflow_id END \
         WHERE p.org_id=$1 AND p.id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    if !row["steps"].is_array() {
        return Ok(Circuit {
            enabled: false,
            source: "none",
            name: Value::Null,
            steps: json!([]),
            author_can_validate: false,
            multi_step_validator: false,
            parallel: false,
        });
    }
    Ok(Circuit {
        enabled: true,
        source: if row["fromCategory"] == true {
            "category"
        } else {
            "catalog"
        },
        name: row["name"].clone(),
        steps: row["steps"].clone(),
        author_can_validate: row["author"] == true,
        multi_step_validator: row["multi"] == true,
        parallel: row["parallel"] == true,
    })
}
/// Whether the diagram's catalogue has its validation circuit on.
pub(crate) async fn enabled(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<bool> {
    Ok(circuit(tx, a, process).await?.enabled)
}
fn subjects(step: &Value) -> impl Iterator<Item = &Value> {
    step["validators"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(step["backups"].as_array().into_iter().flatten())
}
fn split(steps: &Value) -> Result<(Vec<Uuid>, Vec<Uuid>)> {
    let (mut users, mut roles) = (Vec::new(), Vec::new());
    for step in steps.as_array().ok_or_else(Error::invalid)? {
        for subject in subjects(step) {
            let uid = auth::uuid(&subject["subjectId"])?;
            if subject["subjectType"] == "user" {
                users.push(uid);
            } else {
                roles.push(uid);
            }
        }
    }
    Ok((users, roles))
}
/// Every validator exists in the organization and is named once per step.
async fn validate_subjects(tx: &mut Tx, a: &Actor, steps: &Value) -> Result<()> {
    for step in steps.as_array().ok_or_else(Error::invalid)? {
        let mut unique = HashSet::new();
        for subject in subjects(step) {
            let uid = auth::uuid(&subject["subjectId"])?;
            if !unique.insert((string(subject, "subjectType")?.to_owned(), uid)) {
                return Err(Error::invalid());
            }
        }
    }
    let (users, roles) = split(steps)?;
    let expected = users
        .iter()
        .chain(roles.iter())
        .map(Uuid::to_string)
        .collect::<HashSet<_>>();
    let labels = org::labels(tx, a, users, roles).await?;
    if expected.iter().any(|key| !labels.contains_key(key)) {
        return Err(Error::new(409, "VALIDATOR_UNAVAILABLE"));
    }
    Ok(())
}
/// Whether a validator can decide today: an active member, or a function with one.
async fn active(tx: &mut Tx, a: &Actor, subject: &Value) -> Result<bool> {
    let uid = auth::uuid(&subject["subjectId"])?;
    let sql = if subject["subjectType"] == "user" {
        "SELECT EXISTS(SELECT 1 FROM memberships \
         WHERE org_id=$1 AND user_id=$2 AND deactivated_at IS NULL) AS ok"
    } else {
        "SELECT EXISTS(SELECT 1 FROM role_members rm \
         JOIN memberships m ON m.org_id=rm.org_id AND m.user_id=rm.user_id \
         WHERE rm.org_id=$1 AND rm.role_id=$2 AND m.deactivated_at IS NULL) AS ok"
    };
    Ok(db::one(tx, sql, &[id(a.org), id(uid)]).await?["ok"] == true)
}
/// Validators of the steps nobody can stand for: deactivated members, empty functions.
async fn unavailable(tx: &mut Tx, a: &Actor, steps: &Value) -> Result<Vec<Value>> {
    let mut gone = Vec::new();
    for (stage, step) in steps.as_array().into_iter().flatten().enumerate() {
        let mut any = false;
        let mut missing = Vec::new();
        for subject in subjects(step) {
            if active(tx, a, subject).await? {
                any = true;
            } else {
                missing.push(subject.clone());
            }
        }
        if !any {
            for subject in missing {
                gone.push(json!({"stage":stage,"subjectType":subject["subjectType"],"subjectId":subject["subjectId"]}));
            }
        }
    }
    Ok(gone)
}
/// Members and functions named by the steps, with their names, in the directory's shape.
async fn named(tx: &mut Tx, a: &Actor, steps: &Value) -> Result<Value> {
    let (users, roles) = split(steps).unwrap_or_default();
    let labels = org::labels(tx, a, users.clone(), roles.clone()).await?;
    let entry = |uid: &Uuid| {
        labels
            .get(&uid.to_string())
            .map(|name| json!({"id": uid, "name": name}))
    };
    let unique = |list: Vec<Uuid>| {
        let mut seen = HashSet::new();
        list.into_iter()
            .filter(|uid| seen.insert(*uid))
            .collect::<Vec<_>>()
    };
    Ok(json!({
        "members": unique(users).iter().filter_map(entry).collect::<Vec<_>>(),
        "roles": unique(roles).iter().filter_map(entry).collect::<Vec<_>>(),
    }))
}
/// The circuit of one diagram, for everyone who reads it: names of validators only.
pub(crate) async fn config(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Value> {
    catalog::process_access(tx, a, process, false).await?;
    let c = circuit(tx, a, process).await?;
    let subjects = named(tx, a, &c.steps).await?;
    let gone = unavailable(tx, a, &c.steps).await?;
    Ok(json!({
        "enabled": c.enabled,
        "source": c.source,
        "name": c.name,
        "steps": c.steps,
        "authorCanValidate": c.author_can_validate,
        "multiStepValidator": c.multi_step_validator,
        "parallel": c.parallel,
        "subjects": subjects,
        "unavailable": gone,
    }))
}

/// Validators who cannot read what they validate (warned at configuration).
async fn warnings(
    tx: &mut Tx,
    a: &Actor,
    catalog: Uuid,
    steps: &Value,
    category: Option<Uuid>,
) -> Result<Vec<Value>> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for step in steps.as_array().into_iter().flatten() {
        for subject in subjects(step) {
            let uid = auth::uuid(&subject["subjectId"])?;
            if !seen.insert(uid) {
                continue;
            }
            let sql = if subject["subjectType"] == "user" {
                "SELECT scalengi_can_read_catalog($1,$2,$3) OR ($4::uuid IS NOT NULL \
                 AND scalengi_category_right($1,$4,$3) IS NOT NULL) AS ok"
            } else {
                "SELECT EXISTS(SELECT 1 FROM catalog_permissions \
                 WHERE org_id=$1 AND catalog_id=$2 AND role_id=$3) OR ($4::uuid IS NOT NULL \
                 AND EXISTS(SELECT 1 FROM category_permissions \
                 WHERE org_id=$1 AND category_id=$4 AND role_id=$3)) AS ok"
            };
            let readable = db::one(
                tx,
                sql,
                &[id(a.org), id(catalog), id(uid), Param::Id(category)],
            )
            .await?;
            if readable["ok"] != true {
                found.push(subject.clone());
            }
        }
    }
    let (users, roles): (Vec<&Value>, Vec<&Value>) =
        found.iter().partition(|s| s["subjectType"] == "user");
    let ids = |list: Vec<&Value>| {
        list.iter()
            .filter_map(|s| auth::uuid(&s["subjectId"]).ok())
            .collect::<Vec<_>>()
    };
    let labels = org::labels(tx, a, ids(users), ids(roles)).await?;
    Ok(found
        .into_iter()
        .map(|s| {
            let key = s["subjectId"].as_str().unwrap_or("").to_owned();
            json!({"subjectType":s["subjectType"],"subjectId":s["subjectId"],"name":labels.get(&key).cloned().unwrap_or(json!("")),"categoryId":category})
        })
        .collect())
}
/// The workflows of a catalogue, its default and the categories' choices, for those who
/// manage the catalogue.
pub(crate) async fn catalog_config(tx: &mut Tx, a: &Actor, catalog: Uuid) -> Result<Value> {
    catalog::access(tx, a, catalog, Level::Manage).await?;
    let head = db::rows(
        tx,
        "SELECT revision,default_workflow_id AS \"defaultWorkflowId\" \
         FROM catalog_validation \
         WHERE org_id=$1 AND catalog_id=$2",
        &[id(a.org), id(catalog)],
    )
    .await?
    .into_iter()
    .next()
    .unwrap_or_else(|| json!({"revision":0,"defaultWorkflowId":null}));
    let workflows = db::rows(
        tx,
        "SELECT id,name,steps,author_can_validate AS \"authorCanValidate\",\
         multi_step_validator AS \"multiStepValidator\",parallel \
         FROM validation_workflows \
         WHERE org_id=$1 AND catalog_id=$2 \
         ORDER BY position,name",
        &[id(a.org), id(catalog)],
    )
    .await?;
    let categories = db::rows(
        tx,
        "SELECT v.category_id AS \"categoryId\",v.workflow_id AS \"workflowId\" \
         FROM category_validation v \
         JOIN categories k ON k.org_id=v.org_id AND k.id=v.category_id \
         WHERE v.org_id=$1 AND k.catalog_id=$2 \
         ORDER BY k.position,k.name",
        &[id(a.org), id(catalog)],
    )
    .await?;
    // A workflow used only by categories is checked against those categories.
    let mut found = Vec::new();
    for workflow in &workflows {
        let users = categories
            .iter()
            .filter(|c| c["workflowId"] == workflow["id"])
            .collect::<Vec<_>>();
        if users.is_empty() || head["defaultWorkflowId"] == workflow["id"] {
            found.extend(warnings(tx, a, catalog, &workflow["steps"], None).await?);
        } else {
            for category in users {
                let category_id = auth::uuid(&category["categoryId"])?;
                found
                    .extend(warnings(tx, a, catalog, &workflow["steps"], Some(category_id)).await?);
            }
        }
    }
    let mut seen = HashSet::new();
    found.retain(|w| seen.insert((w["subjectId"].to_string(), w["categoryId"].to_string())));
    Ok(json!({
        "revision": head["revision"],
        "defaultWorkflowId": head["defaultWorkflowId"],
        "workflows": workflows,
        "categories": categories,
        "subjects": org::directory(tx, a).await?,
        "warnings": found,
    }))
}
pub(crate) async fn save_catalog_config(
    tx: &mut Tx,
    a: &Actor,
    catalog: Uuid,
    input: &Value,
) -> Result<Value> {
    catalog::access(tx, a, catalog, Level::Manage).await?;
    let current = db::rows(
        tx,
        "SELECT revision \
         FROM catalog_validation \
         WHERE org_id=$1 AND catalog_id=$2 FOR UPDATE",
        &[id(a.org), id(catalog)],
    )
    .await?;
    let revision = current
        .first()
        .map(|r| r["revision"].clone())
        .unwrap_or(json!(0));
    if revision != input["revision"] {
        return Err(Error::new(409, "VALIDATION_CONFIG_CONFLICT"));
    }
    let workflows = input["workflows"].as_array().ok_or_else(Error::invalid)?;
    if workflows.len() > 20 {
        return Err(Error::invalid());
    }
    let mut known = HashSet::new();
    for workflow in workflows {
        let workflow_id = auth::uuid(&workflow["id"])?;
        let name = string(workflow, "name")?.trim();
        if !known.insert(workflow_id) || name.is_empty() || name.chars().count() > 120 {
            return Err(Error::invalid());
        }
        if workflow["steps"]
            .as_array()
            .is_none_or(|s| s.is_empty() || s.len() > 3)
        {
            return Err(Error::invalid());
        }
        validate_subjects(tx, a, &workflow["steps"]).await?;
    }
    // A workflow id of another catalogue is refused: ids are chosen by the client.
    let elsewhere = db::one(
        tx,
        "SELECT EXISTS(SELECT 1 FROM validation_workflows \
         WHERE org_id=$1 AND catalog_id<>$2 AND id=ANY($3::text[]::uuid[])) AS taken",
        &[
            id(a.org),
            id(catalog),
            Param::Texts(known.iter().map(Uuid::to_string).collect()),
        ],
    )
    .await?;
    if elsewhere["taken"] == true {
        return Err(Error::new(409, "VALIDATION_WORKFLOW_CONFLICT"));
    }
    let listed = |value: &Value| -> Result<Option<Uuid>> {
        if value.is_null() {
            return Ok(None);
        }
        let workflow = auth::uuid(value)?;
        if known.contains(&workflow) {
            Ok(Some(workflow))
        } else {
            Err(Error::invalid())
        }
    };
    let default = listed(&input["defaultWorkflowId"])?;
    let categories = input["categories"].as_array().ok_or_else(Error::invalid)?;
    let mut chosen = HashSet::new();
    for category in categories {
        let category_id = auth::uuid(&category["categoryId"])?;
        if !chosen.insert(category_id) {
            return Err(Error::invalid());
        }
        listed(&category["workflowId"])?;
        let exists = db::rows(
            tx,
            "SELECT id FROM categories WHERE org_id=$1 AND catalog_id=$2 AND id=$3",
            &[id(a.org), id(catalog), id(category_id)],
        )
        .await?;
        if exists.is_empty() {
            return Err(Error::new(409, "CATEGORY_NOT_FOUND"));
        }
    }
    for (position, workflow) in workflows.iter().enumerate() {
        db::execute(
            tx,
            "INSERT INTO validation_workflows(org_id,id,catalog_id,name,steps,\
             author_can_validate,multi_step_validator,position,parallel) \
             VALUES($1,$2,$3,$4,$5,$6,$7,$8::text::int,$9) \
             ON CONFLICT(org_id,id) DO UPDATE SET name=EXCLUDED.name,steps=EXCLUDED.steps,\
             author_can_validate=EXCLUDED.author_can_validate,\
             multi_step_validator=EXCLUDED.multi_step_validator,position=EXCLUDED.position,\
             parallel=EXCLUDED.parallel",
            &[
                id(a.org),
                optional_id(&workflow["id"])?,
                id(catalog),
                Param::Text(Some(string(workflow, "name")?.trim().to_owned())),
                param_json(&workflow["steps"]),
                Param::Bool(workflow["authorCanValidate"] == true),
                Param::Bool(workflow["multiStepValidator"] == true),
                // One parameter type whatever the value: the prepared statement is cached.
                Param::Text(Some(position.to_string())),
                Param::Bool(workflow["parallel"] == true),
            ],
        )
        .await?;
    }
    db::execute(
        tx,
        "INSERT INTO catalog_validation(org_id,catalog_id,default_workflow_id,revision) \
         VALUES($1,$2,$3,1) \
         ON CONFLICT(org_id,catalog_id) \
         DO UPDATE SET default_workflow_id=EXCLUDED.default_workflow_id,\
         revision=catalog_validation.revision+1",
        &[id(a.org), id(catalog), Param::Id(default)],
    )
    .await?;
    db::execute(
        tx,
        "DELETE FROM category_validation v USING categories k \
         WHERE k.org_id=v.org_id AND k.id=v.category_id AND v.org_id=$1 \
         AND k.catalog_id=$2",
        &[id(a.org), id(catalog)],
    )
    .await?;
    for category in categories {
        db::execute(
            tx,
            "INSERT INTO category_validation(org_id,category_id,workflow_id) VALUES($1,$2,$3)",
            &[
                id(a.org),
                optional_id(&category["categoryId"])?,
                optional_id(&category["workflowId"])?,
            ],
        )
        .await?;
    }
    // Workflows taken out of the list go; rounds in progress keep their frozen steps.
    db::execute(
        tx,
        "DELETE FROM validation_workflows \
         WHERE org_id=$1 AND catalog_id=$2 AND NOT (id=ANY($3::text[]::uuid[]))",
        &[
            id(a.org),
            id(catalog),
            Param::Texts(known.iter().map(Uuid::to_string).collect()),
        ],
    )
    .await?;
    // Under a workflow, entry statuses follow the versions. A grouping entry without a
    // diagram has no version to publish: it keeps its status, so readers still see it.
    db::execute(
        tx,
        "UPDATE processes p \
         SET status=CASE WHEN NOT EXISTS(SELECT 1 FROM modeling_documents d \
         WHERE d.org_id=p.org_id AND d.id=p.id) THEN p.status WHEN EXISTS(SELECT 1 \
         FROM process_versions v \
         WHERE v.org_id=p.org_id AND v.process_id=p.id \
         AND v.status='review') THEN 'review' WHEN EXISTS(SELECT 1 \
         FROM process_versions v \
         WHERE v.org_id=p.org_id AND v.process_id=p.id \
         AND v.status='published') THEN 'active' ELSE 'draft' END \
         WHERE p.org_id=$1 AND p.catalog_id=$2 AND p.status<>'archived' \
         AND coalesce((SELECT k.workflow_id IS NOT NULL FROM category_validation k \
         WHERE k.org_id=p.org_id AND k.category_id=p.category_id),\
         (SELECT c.default_workflow_id IS NOT NULL FROM catalog_validation c \
         WHERE c.org_id=p.org_id AND c.catalog_id=p.catalog_id),false)",
        &[id(a.org), id(catalog)],
    )
    .await?;
    let default_steps = workflows
        .iter()
        .find(|w| default.is_some_and(|d| auth::uuid(&w["id"]).is_ok_and(|w| w == d)))
        .map(|w| w["steps"].clone())
        .unwrap_or(json!([]));
    // The default workflow's steps and their validators, by name, as the circuit reads.
    let circuit = db::one(
        tx,
        "SELECT string_agg(format('%s. %s : %s',s.n,s.step->>'name',\
         coalesce((SELECT string_agg(coalesce(audit_resource_name($1,\
         (v->>'subjectId')::uuid),'?'),', ') \
         FROM jsonb_array_elements(coalesce(s.step->'validators','[]'::jsonb)) v),'')),\
         ' ; ' ORDER BY s.n) AS circuit \
         FROM jsonb_array_elements(coalesce($2::jsonb,\
         '[]'::jsonb)) WITH ORDINALITY s(step,n)",
        &[id(a.org), param_json(&default_steps)],
    )
    .await?;
    auth::audit_detail(
        tx,
        a,
        "catalog.validation.configured",
        catalog,
        None,
        json!({"enabled":default.is_some(),"steps":default_steps.as_array().map_or(0, Vec::len),"circuit":circuit["circuit"],"workflows":workflows.len(),"categories":categories.len()}),
    )
    .await?;
    catalog_config(tx, a, catalog).await
}

pub(super) async fn current(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
) -> Result<Option<Value>> {
    Ok(db::rows(
        tx,
        "SELECT round,stage,steps,submitted_by AS \"submittedBy\",\
         author_can_validate AS \"authorCanValidate\",\
         multi_step_validator AS \"multiStepValidator\",parallel,\
         contributors::text[] AS contributors \
         FROM process_reviews \
         WHERE org_id=$1 AND process_id=$2 AND version_id=$3 \
         ORDER BY round DESC \
         LIMIT 1",
        &[id(a.org), id(process), id(version)],
    )
    .await?
    .into_iter()
    .next())
}
/// The steps a decision may be about: the current one, one after another; in parallel,
/// every step not approved yet in this round.
async fn open_stages(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    row: &Value,
) -> Result<Vec<usize>> {
    let count = row["steps"].as_array().ok_or_else(Error::internal)?.len();
    let stage = row["stage"].as_u64().ok_or_else(Error::internal)? as usize;
    if row["parallel"] != true {
        return Ok(if stage < count { vec![stage] } else { vec![] });
    }
    let approved = db::rows(
        tx,
        "SELECT DISTINCT stage FROM process_review_decisions \
         WHERE org_id=$1 AND process_id=$2 AND version_id=$3 AND round=$4 \
         AND action='approve'",
        &[
            id(a.org),
            id(process),
            id(version),
            Param::Int(row["round"].as_i64().ok_or_else(Error::internal)?),
        ],
    )
    .await?
    .iter()
    .filter_map(|r| r["stage"].as_u64())
    .map(|v| v as usize)
    .collect::<HashSet<_>>();
    Ok((0..count).filter(|k| !approved.contains(k)).collect())
}
/// Whether the actor answers for this step: a designated validator, or a backup when no
/// designated validator can decide.
async fn answers_for(tx: &mut Tx, a: &Actor, row: &Value, step: &Value) -> Result<bool> {
    let role_ids = org::catalog_roles(tx, a).await?;
    let me = |v: &Value| {
        v["subjectType"] == "user" && v["subjectId"] == a.user.to_string()
            || v["subjectType"] == "role"
                && role_ids
                    .iter()
                    .any(|role| v["subjectId"] == role.to_string())
    };
    // Without author_can_validate, those who wrote this proposal do not decide it, and a
    // designated validator who wrote it leaves the step to the backup.
    let separated = row["authorCanValidate"] != true;
    let wrote = |v: &Value| {
        separated
            && v["subjectType"] == "user"
            && (row["submittedBy"] == v["subjectId"]
                || row["contributors"]
                    .as_array()
                    .is_some_and(|c| c.contains(&v["subjectId"])))
    };
    let mut named = false;
    let mut anyone_active = false;
    for v in step["validators"].as_array().into_iter().flatten() {
        named |= me(v);
        if !anyone_active && !wrote(v) && active(tx, a, v).await? {
            anyone_active = true;
        }
    }
    // A backup decides only when no designated validator can.
    let backup = !anyone_active && step["backups"].as_array().into_iter().flatten().any(me);
    Ok(named || backup)
}
/// The step the actor's decision is about, or why they may not decide. An administrator
/// may decide any open step when `override_rules` allows it, whoever the step names.
async fn target(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    row: &Value,
    override_rules: bool,
) -> Result<std::result::Result<usize, &'static str>> {
    let open = open_stages(tx, a, process, version, row).await?;
    let Some(&first) = open.first() else {
        return Ok(Err("REVIEW_VALIDATOR_REQUIRED"));
    };
    let steps = row["steps"].as_array().ok_or_else(Error::internal)?;
    if override_rules && a.role != auth::Role::Member {
        // An administrator named on an open step decides that one, else the first.
        for &stage in &open {
            if answers_for(tx, a, row, &steps[stage]).await? {
                return Ok(Ok(stage));
            }
        }
        return Ok(Ok(first));
    }
    let mut chosen = None;
    for stage in open {
        if answers_for(tx, a, row, &steps[stage]).await? {
            chosen = Some(stage);
            break;
        }
    }
    let Some(stage) = chosen else {
        return Ok(Err("REVIEW_VALIDATOR_REQUIRED"));
    };
    if row["authorCanValidate"] != true {
        let author = db::one(
            tx,
            "SELECT created_by AS author \
             FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND id=$3",
            &[id(a.org), id(process), id(version)],
        )
        .await?;
        if row["contributors"]
            .as_array()
            .is_some_and(|c| c.iter().any(|u| u == &json!(a.user.to_string())))
        {
            return Ok(Err("REVIEW_CONTRIBUTOR_CANNOT_VALIDATE"));
        }
        if author["author"] == a.user.to_string() || row["submittedBy"] == a.user.to_string() {
            return Ok(Err("REVIEW_AUTHOR_CANNOT_VALIDATE"));
        }
    }
    if row["multiStepValidator"] != true {
        let decided = db::one(
            tx,
            "SELECT EXISTS(SELECT 1 FROM process_review_decisions \
             WHERE org_id=$1 AND process_id=$2 AND version_id=$3 AND round=$4 \
             AND actor_id=$5) AS done",
            &[
                id(a.org),
                id(process),
                id(version),
                Param::Int(row["round"].as_i64().ok_or_else(Error::internal)?),
                id(a.user),
            ],
        )
        .await?;
        if decided["done"] == true {
            return Ok(Err("REVIEW_STAGE_ALREADY_DECIDED"));
        }
    }
    Ok(Ok(stage))
}
/// Why the actor may not decide as a validator, if they may not. Administrators are not
/// exempt here: this answers who the proposal waits for.
async fn refusal(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    row: &Value,
) -> Result<Option<&'static str>> {
    Ok(target(tx, a, process, version, row, false).await?.err())
}
/// A submission freezes the circuit of the diagram; every step needs someone who
/// can decide it.
pub(super) async fn start(tx: &mut Tx, a: &Actor, process: Uuid, version: Uuid) -> Result<()> {
    let c = circuit(tx, a, process).await?;
    if !c.enabled {
        return Err(Error::new(409, "VALIDATION_DISABLED"));
    }
    validate_subjects(tx, a, &c.steps).await?;
    if !unavailable(tx, a, &c.steps).await?.is_empty() {
        return Err(Error::new(409, "VALIDATOR_UNAVAILABLE"));
    }
    let previous = current(tx, a, process, version).await?;
    let round = previous
        .map(|v| v["round"].as_i64().unwrap_or(200) + 1)
        .unwrap_or(1);
    if round > 200 {
        return Err(Error::new(409, "CAPACITY_REACHED"));
    }
    db::execute(
        tx,
        "INSERT INTO process_reviews(org_id,process_id,version_id,round,stage,steps,\
         submitted_by,author_can_validate,multi_step_validator,parallel) \
         VALUES($1,$2,$3,$4,0,$5,$6,$7,$8,$9)",
        &[
            id(a.org),
            id(process),
            id(version),
            Param::Int(round),
            param_json(&c.steps),
            id(a.user),
            Param::Bool(c.author_can_validate),
            Param::Bool(c.multi_step_validator),
            Param::Bool(c.parallel),
        ],
    )
    .await?;
    Ok(())
}
/// Moves the round to a new proposal after a change of meaning: same frozen circuit and
/// submitter, back to the first step, with the writer among the contributors. The
/// decisions stay on the previous proposal, which no longer counts.
pub(super) async fn restart(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    previous: Uuid,
    version: Uuid,
) -> Result<()> {
    let Some(row) = current(tx, a, process, previous).await? else {
        return Ok(());
    };
    db::execute(
        tx,
        "INSERT INTO process_reviews(org_id,process_id,version_id,round,stage,steps,\
         submitted_by,author_can_validate,multi_step_validator,contributors,parallel) \
         SELECT org_id,process_id,$4,1,0,steps,submitted_by,author_can_validate,\
         multi_step_validator,\
         CASE WHEN $5=ANY(contributors) THEN contributors ELSE contributors||$5 END,parallel \
         FROM process_reviews \
         WHERE org_id=$1 AND process_id=$2 AND version_id=$3 AND round=$6",
        &[
            id(a.org),
            id(process),
            id(previous),
            id(version),
            id(a.user),
            Param::Int(row["round"].as_i64().ok_or_else(Error::internal)?),
        ],
    )
    .await?;
    Ok(())
}
/// A designated validator decides whatever their access role, and an administrator
/// decides any step; without a frozen circuit on the review round, the catalogue manager
/// does.
pub(super) async fn authorize(tx: &mut Tx, a: &Actor, process: Uuid, version: Uuid) -> Result<()> {
    catalog::process_access(tx, a, process, false).await?;
    // An archived diagram is read only: no decision publishes a new version of it.
    let state = db::one(
        tx,
        "SELECT status FROM processes WHERE org_id=$1 AND id=$2",
        &[id(a.org), id(process)],
    )
    .await?;
    if state["status"] == "archived" {
        return Err(Error::new(403, "MODELING_READ_ONLY"));
    }
    if let Some(row) = current(tx, a, process, version).await?
        && !row["steps"]
            .as_array()
            .ok_or_else(Error::internal)?
            .is_empty()
    {
        if let Err(code) = target(tx, a, process, version, &row, true).await? {
            return Err(Error::new(403, code));
        }
    } else {
        catalog::manage_process(tx, a, process, "process.edit").await?;
    }
    Ok(())
}
/// Records a decision on the step it is about. Returns that step, when the round has
/// steps, and true once the last step approved (or the version was rejected).
pub(super) async fn decide(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    action: &str,
    reason: &str,
) -> Result<(Option<i64>, bool, bool)> {
    let Some(row) = current(tx, a, process, version).await? else {
        return Ok((None, true, false));
    };
    let steps = row["steps"].as_array().ok_or_else(Error::internal)?;
    if steps.is_empty() {
        return Ok((None, true, false));
    }
    authorize(tx, a, process, version).await?;
    // As a validator when the rules allow it, otherwise as an administrator.
    let (stage, as_administrator) = match target(tx, a, process, version, &row, false).await? {
        Ok(stage) => (stage as i64, false),
        Err(_) => (
            target(tx, a, process, version, &row, true)
                .await?
                .map_err(|code| Error::new(403, code))? as i64,
            true,
        ),
    };
    let round = row["round"].as_i64().ok_or_else(Error::internal)?;
    db::execute(
        tx,
        "INSERT INTO process_review_decisions(org_id,process_id,version_id,round,stage,\
         actor_id,action,reason,as_administrator) \
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        &[
            id(a.org),
            id(process),
            id(version),
            Param::Int(round),
            Param::Int(stage),
            id(a.user),
            db::text(action),
            db::text(reason),
            Param::Bool(as_administrator),
        ],
    )
    .await?;
    // The stage counts the approved steps: in order it is also the next step.
    let approved = row["stage"].as_i64().ok_or_else(Error::internal)? + 1;
    if action == "approve" {
        db::execute(
            tx,
            "UPDATE process_reviews \
             SET stage=stage+1 \
             WHERE org_id=$1 AND process_id=$2 AND version_id=$3 AND round=$4",
            &[id(a.org), id(process), id(version), Param::Int(round)],
        )
        .await?;
    }
    Ok((
        Some(stage),
        approved >= steps.len() as i64,
        as_administrator,
    ))
}
pub(crate) async fn progress(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
) -> Result<Value> {
    history_access(tx, a, process, Some(version)).await?;
    let state = db::one(
        tx,
        "SELECT status FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    let row = current(tx, a, process, version).await?;
    let Some(row) = row else {
        return Ok(
            json!({"round":0,"stage":0,"steps":[],"decisions":[],"names":{},"canDecide":state["status"]=="review"&&can_manage(tx,a,process).await?}),
        );
    };
    let in_review = state["status"] == "review";
    let frozen = !row["steps"]
        .as_array()
        .ok_or_else(Error::internal)?
        .is_empty();
    // Why a named validator may not decide (an author, a second step), and whether an
    // administrator decides in place of the validators.
    let strict = if in_review && frozen {
        Some(target(tx, a, process, version, &row, false).await?)
    } else {
        None
    };
    let can = in_review
        && if frozen {
            target(tx, a, process, version, &row, true).await?.is_ok()
        } else {
            can_manage(tx, a, process).await?
        };
    let as_administrator = can && matches!(strict, Some(Err(_)));
    // The step the reader's decision would be about (in parallel, not always the stage).
    let deciding = if can && frozen {
        target(tx, a, process, version, &row, true).await?.ok()
    } else {
        None
    };
    let blocked = match strict {
        Some(Err(code)) if code != "REVIEW_VALIDATOR_REQUIRED" => json!(code),
        _ => Value::Null,
    };
    let decisions = db::rows(
        tx,
        "SELECT stage,actor_id AS \"actorId\",action,reason,created_at AS \"createdAt\",\
         as_administrator AS \"asAdministrator\" \
         FROM process_review_decisions \
         WHERE org_id=$1 AND process_id=$2 AND version_id=$3 AND round=$4 \
         ORDER BY stage",
        &[
            id(a.org),
            id(process),
            id(version),
            db::Param::Int(row["round"].as_i64().ok_or_else(Error::internal)?),
        ],
    )
    .await?;
    // Who decided, and who the current step waits for.
    let (mut users, roles) = split(&row["steps"]).unwrap_or_default();
    for d in &decisions {
        users.push(auth::uuid(&d["actorId"])?);
    }
    for c in row["contributors"].as_array().into_iter().flatten() {
        users.push(auth::uuid(c)?);
    }
    let names = org::labels(tx, a, users, roles).await?;
    Ok(
        json!({"round":row["round"],"stage":row["stage"],"steps":row["steps"],"canDecide":can,"asAdministrator":as_administrator,"decidingStage":deciding,"refusal":blocked,"parallel":row["parallel"]==true,"decisions":decisions,"names":names,"contributors":row["contributors"]}),
    )
}

/// Versions, their detail and review, the restore preview and the
/// document's transaction history are for the people who write the diagram or manage its
/// versions. A designated validator also reads the version waiting for their decision.
pub(crate) async fn history_access(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Option<Uuid>,
) -> Result<()> {
    let (_, editable) = catalog::process_access(tx, a, process, false).await?;
    // A resource grant never exceeds the access role (D4): Manage needs the edit permission.
    if editable || (a.can("process.edit") && catalog::manages(tx, a, process).await?) {
        return Ok(());
    }
    if let Some(version) = version {
        let state = db::one(
            tx,
            "SELECT status FROM process_versions WHERE org_id=$1 AND process_id=$2 AND id=$3",
            &[id(a.org), id(process), id(version)],
        )
        .await?;
        if state["status"] == "review"
            && let Some(row) = current(tx, a, process, version).await?
            && refusal(tx, a, process, version, &row).await?.is_none()
        {
            return Ok(());
        }
        // A validator compares the proposal waiting for them with the version in force.
        if state["status"] == "published" && !pending_for(tx, a, process).await?.is_empty() {
            return Ok(());
        }
    }
    Err(Error::new(403, "FORBIDDEN"))
}
/// Whether the versions button shows: history readers, or a validator with a version to
/// decide.
pub(crate) async fn reads_history(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<bool> {
    match history_access(tx, a, process, None).await {
        Ok(()) => Ok(true),
        Err(e) if e.kind == crate::error::Kind::Forbidden => {
            Ok(!pending_for(tx, a, process).await?.is_empty())
        }
        Err(e) => Err(e),
    }
}
/// Versions in review whose current stage the actor may decide.
pub(crate) async fn pending_for(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<Vec<Uuid>> {
    let versions = db::rows(
        tx,
        "SELECT id \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND status='review'",
        &[id(a.org), id(process)],
    )
    .await?;
    let mut pending = Vec::new();
    for row in versions {
        let version = auth::uuid(&row["id"])?;
        if let Some(review) = current(tx, a, process, version).await?
            && !review["steps"].as_array().is_none_or(Vec::is_empty)
            && refusal(tx, a, process, version, &review).await?.is_none()
        {
            pending.push(version);
        }
    }
    Ok(pending)
}
async fn can_manage(tx: &mut Tx, a: &Actor, process: Uuid) -> Result<bool> {
    match catalog::manage_process(tx, a, process, "process.edit").await {
        Ok(()) => Ok(true),
        Err(e) if e.kind == crate::error::Kind::Forbidden => Ok(false),
        Err(e) => Err(e),
    }
}

/// What a notification about a version says, whatever the language.
async fn notice_data(tx: &mut Tx, a: &Actor, process: Uuid, version: Uuid) -> Result<Value> {
    let row = db::one(
        tx,
        "SELECT v.number,p.name \
         FROM process_versions v \
         JOIN processes p ON p.org_id=v.org_id AND p.id=v.process_id \
         WHERE v.org_id=$1 AND v.process_id=$2 AND v.id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    let actor = org::labels(tx, a, vec![a.user], vec![])
        .await?
        .remove(&a.user.to_string())
        .unwrap_or(json!(""));
    Ok(
        json!({"processId":process,"versionId":version,"number":row["number"],"name":row["name"],"actorName":actor}),
    )
}
async fn send(
    tx: &mut Tx,
    a: &Actor,
    recipients: Vec<Uuid>,
    kind: &str,
    subject: &str,
    title: &str,
    data: &Value,
) -> Result<()> {
    let mut seen = HashSet::new();
    for recipient in recipients {
        if recipient == a.user || !seen.insert(recipient) {
            continue;
        }
        notifications::notify_member(
            tx,
            a,
            recipient,
            &notifications::Notice {
                kind,
                subject,
                title,
                link: None,
                data: data.clone(),
                permission: "process.read",
            },
        )
        .await?;
    }
    Ok(())
}
/// Active members a validator stands for: the member, or the active members of the function.
async fn members_of(tx: &mut Tx, a: &Actor, subject: &Value) -> Result<Vec<Uuid>> {
    let uid = auth::uuid(&subject["subjectId"])?;
    let sql = if subject["subjectType"] == "user" {
        "SELECT user_id AS id \
         FROM memberships \
         WHERE org_id=$1 AND user_id=$2 AND deactivated_at IS NULL"
    } else {
        "SELECT rm.user_id AS id \
         FROM role_members rm \
         JOIN memberships m ON m.org_id=rm.org_id AND m.user_id=rm.user_id \
         WHERE rm.org_id=$1 AND rm.role_id=$2 AND m.deactivated_at IS NULL"
    };
    db::rows(tx, sql, &[id(a.org), id(uid)])
        .await?
        .iter()
        .map(|r| auth::uuid(&r["id"]))
        .collect()
}
/// Tells the validators of each open step that a version waits for them (the current
/// step, or every step not approved yet in parallel); backups only when no designated
/// validator is active. The author is left out unless they may decide. A step already
/// told is not told again.
pub(super) async fn notify_step(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
) -> Result<()> {
    let Some(row) = current(tx, a, process, version).await? else {
        return Ok(());
    };
    let author = db::one(
        tx,
        "SELECT created_by AS author \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    let contributors = row["contributors"].as_array().cloned().unwrap_or_default();
    for stage in open_stages(tx, a, process, version, &row).await? {
        let Some(step) = row["steps"].as_array().and_then(|s| s.get(stage)) else {
            continue;
        };
        let mut recipients = Vec::new();
        for v in step["validators"].as_array().into_iter().flatten() {
            recipients.extend(members_of(tx, a, v).await?);
        }
        if recipients.is_empty() {
            for v in step["backups"].as_array().into_iter().flatten() {
                recipients.extend(members_of(tx, a, v).await?);
            }
        }
        if row["authorCanValidate"] != true {
            recipients.retain(|r| {
                author["author"] != r.to_string()
                    && row["submittedBy"] != r.to_string()
                    && !contributors.contains(&json!(r.to_string()))
            });
        }
        let mut data = notice_data(tx, a, process, version).await?;
        data["stage"] = json!(stage + 1);
        data["step"] = step["name"].clone();
        let title = format!(
            "Version {} de « {} » à valider",
            data["number"],
            data["name"].as_str().unwrap_or("")
        );
        let subject = format!("{version}:{}:{stage}", row["round"]);
        send(
            tx,
            a,
            recipients,
            "review.requested",
            &subject,
            &title,
            &data,
        )
        .await?;
    }
    Ok(())
}
/// Tells the author and the submitter that a version was rejected or published.
pub(super) async fn notify_authors(
    tx: &mut Tx,
    a: &Actor,
    process: Uuid,
    version: Uuid,
    kind: &str,
    reason: &str,
) -> Result<()> {
    let author = db::one(
        tx,
        "SELECT created_by AS author \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[id(a.org), id(process), id(version)],
    )
    .await?;
    let mut recipients = vec![auth::uuid(&author["author"])?];
    let review = current(tx, a, process, version).await?;
    if let Some(review) = &review {
        recipients.push(auth::uuid(&review["submittedBy"])?);
    }
    let mut data = notice_data(tx, a, process, version).await?;
    data["reason"] = json!(reason);
    let name = data["name"].as_str().unwrap_or("").to_owned();
    let (title, subject) = if kind == "review.rejected" {
        (
            format!("Version {} de « {name} » renvoyée", data["number"]),
            format!(
                "{version}:{}",
                review.as_ref().map_or(json!(0), |r| r["round"].clone())
            ),
        )
    } else {
        (
            format!("Version {} de « {name} » publiée", data["number"]),
            version.to_string(),
        )
    };
    send(tx, a, recipients, kind, &subject, &title, &data).await
}

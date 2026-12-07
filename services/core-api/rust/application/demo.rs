//! Optional demo data for a new organization: a fictitious industrial group.
//! Built by `tools/demo/generate.mjs`; written through the same commands as a person would.
use crate::{
    context::Session,
    error::{Error, Result},
    infrastructure::database::{self as db, Tx},
    modules::{
        authorization::public::{self as auth, Actor, uuid},
        catalog::public as catalog,
        documents::public as documents,
        inventory::public as inventory,
        organization::public as org,
    },
    protocol::Protocol,
};
use serde_json::{Value, json};
use std::collections::HashMap;

fn source(locale: &str) -> &'static str {
    match locale {
        "en" => include_str!("../../../../config/demo/industrial.en.json"),
        "es" => include_str!("../../../../config/demo/industrial.es.json"),
        _ => include_str!("../../../../config/demo/industrial.fr.json"),
    }
}

/// Caller creates the organization in this transaction, with the enterprise metamodel installed.
pub(crate) async fn install(
    tx: &mut Tx,
    session: &Session,
    actor: &Actor,
    protocol: &Protocol,
) -> Result<()> {
    // One event sums up the installation; its commands write none.
    auth::audit_quiet(tx, true).await?;
    let locale = db::one(
        tx,
        "SELECT default_locale FROM organizations WHERE id=$1",
        &[db::id(actor.org)],
    )
    .await?;
    let data: Value =
        serde_json::from_str(source(locale["default_locale"].as_str().unwrap_or("fr")))?;
    let list = |value: &Value| value.as_array().cloned().ok_or_else(Error::internal);
    let key = |value: &Value| value.as_str().unwrap_or("").to_owned();
    // Parents come first in the file, so each parent id is known when its children are created.
    let mut functions: HashMap<String, Value> = HashMap::new();
    for function in list(&data["functions"])? {
        let parent = functions
            .get(&key(&function["parent"]))
            .cloned()
            .unwrap_or(Value::Null);
        let input = protocol.input(
            "roleInput",
            json!({"name":function["name"],"parentId":parent}),
        )?;
        let created = org::save_role(tx, actor, None, &input).await?;
        functions.insert(key(&function["key"]), created["id"].clone());
    }
    // Custom access roles beside the system ones, through the roles command.
    let permissions = protocol.permissions();
    for role in list(&data["accessRoles"])? {
        let input = protocol.input(
            "accessRoleInput",
            json!({"name":role["name"],"permissions":role["permissions"]}),
        )?;
        org::save_access_role(tx, actor, None, &input, &permissions).await?;
    }
    let function = |value: &Value| {
        functions
            .get(value.as_str().unwrap_or(""))
            .cloned()
            .ok_or_else(Error::internal)
    };
    let mut processes: HashMap<String, Value> = HashMap::new();
    let mut links = Vec::new();
    let mut histories = Vec::new();
    // Every demo diagram ends with a published version; one catalogue has a circuit.
    let mut diagrams: Vec<(uuid::Uuid, uuid::Uuid, bool)> = Vec::new();
    let mut circuit_catalog: Option<uuid::Uuid> = None;
    for entry in list(&data["catalogs"])? {
        let input = protocol.input(
            "catalogInput",
            json!({"name":entry["name"],"description":entry["description"],"icon":entry["icon"],"libraryKeys":entry["libraryKeys"],"levelLabels":entry["levelLabels"],"showNumbering":entry["showNumbering"],"inventoryIds":entry["inventoryIds"]}),
        )?;
        let catalog_id = uuid(&catalog::save(tx, actor, None, &input).await?["id"])?;
        circuit_catalog.get_or_insert(catalog_id);
        let mut categories = HashMap::new();
        for category in list(&entry["categories"])? {
            let input = protocol.input(
                "categoryInput",
                json!({"name":category["name"],"description":category["description"]}),
            )?;
            let created = catalog::category(tx, actor, catalog_id, None, Some(&input)).await?;
            categories.insert(
                category["key"].as_str().unwrap_or("").to_owned(),
                created["id"].clone(),
            );
        }
        for grant in list(&entry["grants"]["catalog"])? {
            let input = protocol.input(
                "permissionInput",
                json!({"roleId":function(&grant["function"])?,"permission":grant["permission"]}),
            )?;
            catalog::grant(tx, actor, catalog_id, None, Some(&input)).await?;
        }
        for grant in list(&entry["grants"]["categories"])? {
            let category = categories
                .get(&key(&grant["category"]))
                .cloned()
                .ok_or_else(Error::internal)?;
            let input = protocol.input(
                "categoryPermissionInput",
                json!({"categoryId":category,"roleId":function(&grant["function"])?,"permission":grant["permission"]}),
            )?;
            catalog::category_grant(tx, actor, catalog_id, None, Some(&input)).await?;
        }
        for process in list(&entry["processes"])? {
            let category = process["category"]
                .as_str()
                .and_then(|key| categories.get(key).cloned())
                .unwrap_or(Value::Null);
            let input = protocol.input(
                "processCreationInput",
                json!({"name":process["name"],"description":process["description"],"categoryId":category,"status":"active","parentId":processes.get(&key(&process["parent"])).cloned().unwrap_or(Value::Null)}),
            )?;
            let id =
                uuid(&catalog::process(tx, actor, catalog_id, None, Some(&input)).await?["id"])?;
            if !process["document"].is_null() {
                documents::import_new(tx, actor, id, &process["document"], protocol).await?;
                // An entry the source file shows in review waits for the circuit.
                diagrams.push((catalog_id, id, process["status"] == "review"));
            }
            processes.insert(key(&process["ref"]), json!(id));
            for grant in list(&process["grants"])? {
                let input = protocol.input(
                    "processPermissionInput",
                    json!({"roleId":function(&grant["function"])?,"permission":grant["permission"]}),
                )?;
                catalog::process_grant(tx, actor, id, None, Some(&input)).await?;
            }
            if process["favorite"] == true {
                catalog::favorite(tx, actor, catalog_id, id, true).await?;
            }
            for entry in list(&process["feedback"])? {
                feedback(tx, session, actor, protocol, id, &entry).await?;
            }
            if !list(&process["versions"])?.is_empty() {
                histories.push((id, process["versions"].clone()));
            }
            responsibilities(tx, actor, protocol, id, &process, &functions).await?;
            for link in list(&process["links"])? {
                links.push((id, link));
            }
        }
    }
    let clock = db::one(tx, "SELECT clock_timestamp() AS stamp", &[]).await?;
    let mut items = list(&data["items"])?;
    for item in &mut items {
        item["createdAt"] = clock["stamp"].clone();
        item["updatedAt"] = clock["stamp"].clone();
    }
    let input = protocol.input(
        "inventoryImportInput",
        json!({"mode":"merge","repository":{"schemaVersion":1,"id":actor.org,"name":data["organization"],"createdAt":clock["stamp"],"updatedAt":clock["stamp"],"inventories":[],"items":items}}),
    )?;
    inventory::import(tx, actor, &input).await?;
    // Attribute groups on some preset types, then the restricted inventories.
    for entry in list(&data["attributeGroups"])? {
        let inventory_id = uuid(&entry["inventoryId"])?;
        let current = inventory::definition(tx, actor, inventory_id).await?;
        let groups = list(&entry["groups"])?;
        let mut attributes = list(&current["attributes"])?;
        for attribute in &mut attributes {
            let group = groups.iter().find(|group| {
                group["keys"]
                    .as_array()
                    .is_some_and(|keys| keys.contains(&attribute["key"]))
            });
            attribute["groupId"] = group.map_or(Value::Null, |group| group["id"].clone());
        }
        let input = protocol.input(
            "inventorySaveInput",
            json!({"expectedVersion":current["version"],"definition":{"id":inventory_id,"name":current["name"],"description":current["description"],"icon":current["icon"],"color":current["color"],"attributes":attributes,"attributeGroups":groups.iter().map(|group| json!({"id":group["id"],"label":group["label"]})).collect::<Vec<_>>()}}),
        )?;
        inventory::save_definition(tx, actor, inventory_id, &input).await?;
    }
    for entry in list(&data["inventoryAccess"])? {
        let inventory_id = uuid(&entry["inventoryId"])?;
        for grant in list(&entry["grants"])? {
            let input = protocol.input(
                "processPermissionInput",
                json!({"roleId":function(&grant["function"])?,"permission":grant["permission"]}),
            )?;
            inventory::grant(tx, actor, inventory_id, None, Some(&input)).await?;
        }
        let input = protocol.input("inventoryAccessInput", json!({"restricted":true}))?;
        inventory::save_access(tx, actor, inventory_id, &input).await?;
    }
    // Links go last: a target process may belong to a later catalog, and the inventory
    // objects exist only now. One save per element, through the element links command.
    let mut elements: Vec<((uuid::Uuid, String), Vec<Value>)> = Vec::new();
    for (process, link) in links {
        let element = link["elementId"]
            .as_str()
            .ok_or_else(Error::internal)?
            .to_owned();
        let target = if link["object"].is_null() {
            let target = processes
                .get(&key(&link["process"]))
                .cloned()
                .ok_or_else(Error::internal)?;
            json!({"targetType":"process","targetId":target})
        } else {
            json!({"targetType":"inventory","targetId":link["object"]})
        };
        match elements
            .iter_mut()
            .find(|(k, _)| *k == (process, element.clone()))
        {
            Some((_, targets)) => targets.push(target),
            None => elements.push(((process, element), vec![target])),
        }
    }
    for ((process, element), targets) in elements {
        let input = protocol.input(
            "processLinksInput",
            json!({"revision":documents::link_revision(tx, actor, process).await?,"links":targets}),
        )?;
        documents::save_element_links(tx, actor, process, &element, &input).await?;
    }
    // Versions go last, so that each captures the diagram with its RACI and links.
    for (process, steps) in histories {
        history(tx, actor, protocol, process, &steps).await?;
    }
    publish_all(tx, actor, protocol, &diagrams, circuit_catalog, &functions).await?;
    auth::audit_quiet(tx, false).await?;
    let counts = db::one(
        tx,
        "SELECT (SELECT count(*)::int FROM business_roles WHERE org_id=$1) AS functions,\
         (SELECT count(*)::int FROM catalogs WHERE org_id=$1) AS catalogs,\
         (SELECT count(*)::int FROM processes WHERE org_id=$1) AS processes,\
         (SELECT count(*)::int FROM inventory_objects WHERE org_id=$1) AS objects",
        &[db::id(actor.org)],
    )
    .await?;
    auth::audit_detail(
        tx,
        actor,
        "organization.demo.installed",
        actor.org,
        None,
        counts,
    )
    .await?;
    Ok(())
}

/// RACI of one process, element by element, through the same command as the RACI panel.
async fn responsibilities(
    tx: &mut Tx,
    actor: &Actor,
    protocol: &Protocol,
    process: uuid::Uuid,
    entry: &Value,
    functions: &HashMap<String, Value>,
) -> Result<()> {
    let mut elements: Vec<(String, Vec<Value>)> = Vec::new();
    for row in entry["responsibilities"]
        .as_array()
        .ok_or_else(Error::internal)?
    {
        let element = row["elementId"].as_str().ok_or_else(Error::internal)?;
        let subject = functions
            .get(row["function"].as_str().unwrap_or(""))
            .cloned()
            .ok_or_else(Error::internal)?;
        let assignment = json!({"type":row["type"],"subjectType":"role","subjectId":subject});
        match elements.iter_mut().find(|(id, _)| id == element) {
            Some((_, list)) => list.push(assignment),
            None => elements.push((element.to_owned(), vec![assignment])),
        }
    }
    for (element, assignments) in elements {
        let input = protocol.input(
            "responsibilitiesInput",
            json!({"revision":documents::responsibility_revision(tx, actor, process).await?,"assignments":assignments}),
        )?;
        documents::save_responsibilities(tx, actor, process, &element, &input).await?;
    }
    Ok(())
}

/// Plays the version steps of one diagram through the version commands: no
/// validation circuit, so the person who installs the demo approves and publishes.
async fn history(
    tx: &mut Tx,
    actor: &Actor,
    protocol: &Protocol,
    process: uuid::Uuid,
    steps: &Value,
) -> Result<()> {
    let mut latest: Option<uuid::Uuid> = None;
    for step in steps.as_array().ok_or_else(Error::internal)? {
        let action = step["action"].as_str().unwrap_or("");
        match action {
            "describe" => {
                let record = catalog::process_record(tx, actor, process).await?;
                let catalog_id = uuid(&record["catalogId"])?;
                let input = protocol.input(
                    "processUpdate",
                    json!({"name":record["name"],"description":step["text"],"categoryId":record["categoryId"],"status":record["status"],"version":record["version"]}),
                )?;
                catalog::process(tx, actor, catalog_id, Some(process), Some(&input)).await?;
            }
            "capture" | "publish" => {
                let document = documents::snapshot(tx, actor, process, false, protocol).await?;
                let record = catalog::process_record(tx, actor, process).await?;
                let input = protocol.input(
                    "processVersionCaptureInput",
                    json!({"requestId":uuid::Uuid::new_v4(),"processVersion":record["version"],"documentRevision":document["revision"],"responsibilityRevision":documents::responsibility_revision(tx, actor, process).await?,"linkRevision":documents::link_revision(tx, actor, process).await?}),
                )?;
                let version = uuid(
                    &documents::capture_version(tx, actor, process, &input, protocol).await?["id"],
                )?;
                latest = Some(version);
                // The demonstration has no approval circuit: a manager publishes directly.
                if action == "publish" {
                    transition(tx, actor, protocol, process, version, "publish", "").await?;
                }
            }
            "archive" => {
                let version = latest.ok_or_else(Error::internal)?;
                let reason = step["text"].as_str().unwrap_or("");
                transition(tx, actor, protocol, process, version, "archive", reason).await?;
            }
            _ => return Err(Error::internal()),
        }
    }
    Ok(())
}

/// Every demo entry is Actif and every diagram has a published version, so a reader
/// sees the whole demo. The first catalogue gets a one-step circuit (Quality, plus the
/// creator so that the step has someone to decide it until Quality has members), and
/// its entry shown in review in the source file waits there with a new version.
async fn publish_all(
    tx: &mut Tx,
    actor: &Actor,
    protocol: &Protocol,
    diagrams: &[(uuid::Uuid, uuid::Uuid, bool)],
    circuit_catalog: Option<uuid::Uuid>,
    functions: &HashMap<String, Value>,
) -> Result<()> {
    for (_, process, _) in diagrams {
        let published = db::one(
            tx,
            "SELECT EXISTS(SELECT 1 FROM process_versions \
             WHERE org_id=$1 AND process_id=$2 AND status='published') AS done",
            &[db::id(actor.org), db::id(*process)],
        )
        .await?;
        if published["done"] != true {
            let version = capture(tx, actor, protocol, *process).await?;
            transition(tx, actor, protocol, *process, version, "publish", "").await?;
        }
    }
    if let (Some(catalog_id), Some(quality)) = (circuit_catalog, functions.get("quality-manager")) {
        let input = protocol.input(
            "catalogValidationInput",
            json!({"revision":0,"enabled":true,"steps":[{"name":"Qualité","validators":[{"subjectType":"role","subjectId":quality},{"subjectType":"user","subjectId":actor.user}]}],"authorCanValidate":true,"reminderDays":null,"categories":[]}),
        )?;
        documents::save_catalog_validation(tx, actor, catalog_id, &input).await?;
        if let Some((_, process, _)) = diagrams
            .iter()
            .find(|(catalog, _, review)| *catalog == catalog_id && *review)
        {
            let version = capture(tx, actor, protocol, *process).await?;
            transition(tx, actor, protocol, *process, version, "submit", "").await?;
        }
    }
    // Turning the circuit on derives each status from its versions; a classification
    // entry without a diagram has none and keeps Actif, as created.
    Ok(())
}
/// A new version of the current work. It may copy the latest version: the demo shows the
/// published state and the circuit, not an edit.
async fn capture(
    tx: &mut Tx,
    actor: &Actor,
    protocol: &Protocol,
    process: uuid::Uuid,
) -> Result<uuid::Uuid> {
    let document = documents::snapshot(tx, actor, process, false, protocol).await?;
    let record = catalog::process_record(tx, actor, process).await?;
    let input = protocol.input(
        "processVersionCaptureInput",
        json!({"requestId":uuid::Uuid::new_v4(),"processVersion":record["version"],"documentRevision":document["revision"],"responsibilityRevision":documents::responsibility_revision(tx, actor, process).await?,"linkRevision":documents::link_revision(tx, actor, process).await?}),
    )?;
    uuid(&documents::capture_backup(tx, actor, process, &input, protocol).await?["id"])
}

async fn transition(
    tx: &mut Tx,
    actor: &Actor,
    protocol: &Protocol,
    process: uuid::Uuid,
    version: uuid::Uuid,
    action: &str,
    reason: &str,
) -> Result<()> {
    let row = db::one(
        tx,
        "SELECT state_version AS \"stateVersion\" \
         FROM process_versions \
         WHERE org_id=$1 AND process_id=$2 AND id=$3",
        &[db::id(actor.org), db::id(process), db::id(version)],
    )
    .await?;
    let input = protocol.input(
        "processVersionTransitionInput",
        json!({"action":action,"stateVersion":row["stateVersion"],"reason":reason}),
    )?;
    documents::transition_version(tx, actor, process, version, &input, protocol).await?;
    Ok(())
}

/// One field feedback thread and its replies (Feedbacks module), as the panel writes them.
#[cfg(feature = "feedback")]
async fn feedback(
    tx: &mut Tx,
    session: &Session,
    actor: &Actor,
    protocol: &Protocol,
    process: uuid::Uuid,
    entry: &Value,
) -> Result<()> {
    use crate::modules::feedback::public as feedback;
    let thread = uuid::Uuid::new_v4();
    let input = protocol.input(
        "feedbackCreateInput",
        json!({"id":thread,"processId":process,"elementId":entry["elementId"],"content":entry["content"]}),
    )?;
    feedback::create(tx, actor, session, &input).await?;
    let mut parent = thread;
    for reply in entry["replies"].as_array().ok_or_else(Error::internal)? {
        let message = uuid::Uuid::new_v4();
        let input = protocol.input(
            "feedbackReplyInput",
            json!({"id":message,"parentId":parent,"content":reply}),
        )?;
        feedback::reply(tx, actor, session, thread, &input).await?;
        parent = message;
    }
    Ok(())
}

/// Without the Feedbacks module (core edition), the demo has no field feedback.
#[cfg(not(feature = "feedback"))]
async fn feedback(
    _tx: &mut Tx,
    _session: &Session,
    _actor: &Actor,
    _protocol: &Protocol,
    _process: uuid::Uuid,
    _entry: &Value,
) -> Result<()> {
    Ok(())
}

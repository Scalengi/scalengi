//! Hierarchy numbers computed on the whole hierarchy of a catalogue,
//! whoever looks. Hidden entries keep their place, so a reader may see gaps ("1.0, 3.0"):
//! a Power BI table keeps the same numbers whatever the token. Same order as
//! `apps/web/src/shared/catalog-tree.ts`: rows in order, then entries without a
//! category; explicit positions, then entries with sub-entries first, then the name.
use crate::{
    error::Result,
    infrastructure::database::{self as db, Tx, id},
    modules::authorization::public::Actor,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or_default().to_owned()
}
fn int(v: &Value) -> i64 {
    v["position"].as_i64().unwrap_or(0)
}
/// `[2]` → `2.0`, `[2, 1, 3]` → `2.1.3` (APQC hierarchy identifier).
pub(crate) fn hierarchy_number(path: &[usize]) -> String {
    match path {
        [single] => format!("{single}.0"),
        _ => path
            .iter()
            .map(usize::to_string)
            .collect::<Vec<_>>()
            .join("."),
    }
}
/// `categories`: ids in row order; `entries`: id, parentId, categoryId, position, name.
pub(crate) fn numbers(categories: &[String], entries: &[Value]) -> HashMap<String, String> {
    let ids: HashSet<String> = entries.iter().map(|e| text(e, "id")).collect();
    let parent_of = |e: &Value| -> Option<String> {
        e["parentId"]
            .as_str()
            .filter(|p| *p != e["id"].as_str().unwrap_or_default() && ids.contains(*p))
            .map(str::to_owned)
    };
    let mut children: HashMap<String, Vec<usize>> = HashMap::new();
    let mut roots = Vec::new();
    for (i, e) in entries.iter().enumerate() {
        match parent_of(e) {
            Some(parent) => children.entry(parent).or_default().push(i),
            None => roots.push(i),
        }
    }
    let name = |i: usize| text(&entries[i], "name").to_lowercase();
    let by_order = |a: &usize, b: &usize| {
        int(&entries[*a])
            .cmp(&int(&entries[*b]))
            .then_with(|| name(*a).cmp(&name(*b)))
            .then_with(|| text(&entries[*a], "id").cmp(&text(&entries[*b], "id")))
    };
    for list in children.values_mut() {
        list.sort_by(by_order);
    }
    let known: HashSet<&str> = categories.iter().map(String::as_str).collect();
    let row_of = |i: usize| {
        entries[i]["categoryId"]
            .as_str()
            .filter(|c| known.contains(c))
            .map(str::to_owned)
    };
    let mut ordered = Vec::new();
    for row in categories.iter().map(|r| Some(r.clone())).chain([None]) {
        let mut in_row: Vec<usize> = roots
            .iter()
            .copied()
            .filter(|i| row_of(*i) == row)
            .collect();
        in_row.sort_by(|a, b| {
            int(&entries[*a])
                .cmp(&int(&entries[*b]))
                .then_with(|| {
                    children
                        .contains_key(&text(&entries[*b], "id"))
                        .cmp(&children.contains_key(&text(&entries[*a], "id")))
                })
                .then_with(|| by_order(a, b))
        });
        ordered.extend(in_row);
    }
    let mut out = HashMap::new();
    let mut stack: Vec<(usize, Vec<usize>)> = ordered
        .iter()
        .enumerate()
        .rev()
        .map(|(k, i)| (*i, vec![k + 1]))
        .collect();
    while let Some((i, path)) = stack.pop() {
        let key = text(&entries[i], "id");
        if out.contains_key(&key) {
            continue;
        }
        out.insert(key.clone(), hierarchy_number(&path));
        if let Some(list) = children.get(&key) {
            for (k, child) in list.iter().enumerate().rev() {
                let mut next = path.clone();
                next.push(k + 1);
                stack.push((*child, next));
            }
        }
    }
    out
}
/// The numbers of every entry of a catalogue. The caller filters what it shows.
pub(crate) async fn catalog_numbers(
    tx: &mut Tx,
    a: &Actor,
    catalog: Uuid,
) -> Result<HashMap<String, String>> {
    let categories = db::rows(
        tx,
        "SELECT id \
         FROM categories \
         WHERE org_id=$1 AND catalog_id=$2 \
         ORDER BY position,name,id",
        &[id(a.org), id(catalog)],
    )
    .await?
    .iter()
    .map(|c| text(c, "id"))
    .collect::<Vec<_>>();
    let entries = db::rows(
        tx,
        "SELECT id,parent_id AS \"parentId\",category_id AS \"categoryId\",position,name \
         FROM processes \
         WHERE org_id=$1 AND catalog_id=$2 \
         ORDER BY id",
        &[id(a.org), id(catalog)],
    )
    .await?;
    Ok(numbers(&categories, &entries))
}

#[cfg(test)]
mod tests {
    use super::numbers;
    use serde_json::json;

    #[test]
    fn hidden_entries_keep_their_place() {
        let entries = vec![
            json!({"id":"a","parentId":null,"categoryId":null,"position":0,"name":"A"}),
            json!({"id":"b","parentId":null,"categoryId":null,"position":1,"name":"B"}),
            json!({"id":"c","parentId":"b","categoryId":null,"position":0,"name":"C"}),
            json!({"id":"d","parentId":"b","categoryId":null,"position":1,"name":"D"}),
        ];
        let all = numbers(&[], &entries);
        assert_eq!(all["a"], "1.0");
        assert_eq!(all["b"], "2.0");
        assert_eq!(all["c"], "2.1");
        assert_eq!(all["d"], "2.2");
    }
}

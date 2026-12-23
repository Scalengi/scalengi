//! Filters and sort of an inventory list (ADR 0034).
//!
//! Field keys and values are always bound parameters: only static SQL fragments are
//! concatenated. Each field is checked against the inventory definition and each
//! operator against the field type, so an unknown field or a mismatched operator is
//! a 400, never a silently empty list. The source rows are aliased `o`, with their
//! `org_id`: a relation is filtered on its links, the other fields on the values.
use crate::{
    error::{Error, Result},
    infrastructure::database::{Param, Statement, id, text},
};
use serde_json::Value;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Text,
    Number,
    Boolean,
    Choice,
    /// The links of a relation, by its identifier.
    Relation(Uuid),
    Date,
}

/// The type of a list field: an attribute of the definition or a date column.
fn kind(definition: &Value, field: &str) -> Result<Kind> {
    if matches!(field, "updatedAt" | "createdAt") {
        return Ok(Kind::Date);
    }
    let attribute = definition["attributes"]
        .as_array()
        .ok_or_else(Error::internal)?
        .iter()
        .find(|attribute| attribute["key"] == field)
        .ok_or_else(Error::invalid)?;
    Ok(match attribute["type"].as_str() {
        // A date attribute stores `YYYY-MM-DD`, which sorts and compares as text.
        Some("text" | "long_text" | "url" | "date") => Kind::Text,
        Some("choice") => Kind::Choice,
        Some("number") => Kind::Number,
        Some("boolean") => Kind::Boolean,
        Some("relation") => Kind::Relation(
            attribute["id"]
                .as_str()
                .and_then(|id| Uuid::parse_str(id).ok())
                .ok_or_else(Error::internal)?,
        ),
        _ => return Err(Error::invalid()),
    })
}

fn bind(params: &mut Vec<Param>, value: Param) -> usize {
    params.push(value);
    params.len()
}

fn date_column(field: &str) -> &'static str {
    if field == "createdAt" {
        "o.created_at"
    } else {
        "o.updated_at"
    }
}

fn number(value: &Value) -> Result<String> {
    value
        .as_f64()
        .filter(|n| n.is_finite())
        .map(|n| n.to_string())
        .ok_or_else(Error::invalid)
}

/// `o.values->$k` holds nothing: absent, JSON null, empty string or empty list.
fn empty(sql: Statement, k: usize) -> Statement {
    sql.push("(o.values->$")
        .number(k)
        .push(" IS NULL OR o.values->$")
        .number(k)
        .push(" IN ('null'::jsonb,'\"\"'::jsonb,'[]'::jsonb))")
}

/// `(o.values->>$k)::numeric` compared when the stored value is a JSON number.
fn numeric(sql: Statement, k: usize, operator: &'static str, v: usize) -> Statement {
    sql.push("(jsonb_typeof(o.values->$")
        .number(k)
        .push(")='number' AND (o.values->>$")
        .number(k)
        .push(")::numeric")
        .push(operator)
        .push("$")
        .number(v)
        .push("::numeric)")
}

/// Links the object `o` holds: from it, or on either side when the relation reads the same
/// both ways. `$v` keeps only those to the given objects.
fn linked(sql: Statement, relation: usize, v: Option<usize>) -> Statement {
    let among = |sql: Statement, column: &'static str| match v {
        Some(v) => sql
            .push(" AND ")
            .push(column)
            .push("=ANY($")
            .number(v)
            .push("::uuid[])"),
        None => sql,
    };
    let sql = sql
        .push(
            "(EXISTS(SELECT 1 FROM inventory_relations r WHERE r.org_id=o.org_id \
             AND r.source_id=o.id AND r.attribute_id=$",
        )
        .number(relation);
    let sql = among(sql, "r.target_id")
        .push(
            ") OR EXISTS(SELECT 1 FROM inventory_relations r \
             JOIN inventory_relation_types t ON t.org_id=r.org_id \
             AND t.attribute_id=r.attribute_id AND t.is_symmetric \
             WHERE r.org_id=o.org_id AND r.target_id=o.id AND r.attribute_id=$",
        )
        .number(relation);
    among(sql, "r.source_id").push("))")
}

fn condition(definition: &Value, filter: &Value, params: &mut Vec<Param>) -> Result<Statement> {
    let field = filter["field"].as_str().ok_or_else(Error::invalid)?;
    let op = filter["op"].as_str().ok_or_else(Error::invalid)?;
    let value = &filter["value"];
    let kind = kind(definition, field)?;
    let sql = Statement::new("");
    if kind == Kind::Date {
        let at = value.as_str().ok_or_else(Error::invalid)?;
        let v = bind(params, text(at));
        let comparison = match op {
            "before" => " < $",
            "after" => " > $",
            _ => return Err(Error::invalid()),
        };
        return Ok(sql
            .push("(")
            .push(date_column(field))
            .push(comparison)
            .number(v)
            .push("::timestamptz)"));
    }
    if let Kind::Relation(relation) = kind {
        let k = bind(params, id(relation));
        return Ok(match op {
            "empty" => linked(sql.push("NOT "), k, None),
            "not_empty" => linked(sql, k, None),
            "includes_any" => {
                let ids = value
                    .as_array()
                    .filter(|ids| !ids.is_empty())
                    .ok_or_else(Error::invalid)?
                    .iter()
                    .map(|id| id.as_str().and_then(|id| Uuid::parse_str(id).ok()))
                    .collect::<Option<Vec<_>>>()
                    .ok_or_else(Error::invalid)?;
                let v = bind(params, Param::Ids(ids));
                linked(sql, k, Some(v))
            }
            _ => return Err(Error::invalid()),
        });
    }
    let k = bind(params, text(field));
    Ok(match (kind, op) {
        (_, "empty") => empty(sql, k),
        (_, "not_empty") => empty(sql.push("NOT "), k),
        (Kind::Text, "contains") => {
            let v = bind(params, text(value.as_str().ok_or_else(Error::invalid)?));
            sql.push("(strpos(lower(coalesce(o.values->>$")
                .number(k)
                .push(",'')),lower($")
                .number(v)
                .push("))>0)")
        }
        (Kind::Text, "equals") => {
            let v = bind(params, text(value.as_str().ok_or_else(Error::invalid)?));
            sql.push("(lower(coalesce(o.values->>$")
                .number(k)
                .push(",''))=lower($")
                .number(v)
                .push("))")
        }
        (Kind::Number, "eq" | "lt" | "gt") => {
            let v = bind(params, text(number(value)?));
            let operator = match op {
                "eq" => " = ",
                "lt" => " < ",
                _ => " > ",
            };
            numeric(sql, k, operator, v)
        }
        (Kind::Number, "between") => {
            let bounds = value
                .as_array()
                .filter(|b| b.len() == 2)
                .ok_or_else(Error::invalid)?;
            let (low, high) = (number(&bounds[0])?, number(&bounds[1])?);
            let low = bind(params, text(low));
            let high = bind(params, text(high));
            numeric(
                numeric(sql.push("("), k, " >= ", low).push(" AND "),
                k,
                " <= ",
                high,
            )
            .push(")")
        }
        (Kind::Boolean, "is") => {
            let v = bind(
                params,
                Param::Bool(value.as_bool().ok_or_else(Error::invalid)?),
            );
            sql.push("(o.values->$")
                .number(k)
                .push(" = to_jsonb($")
                .number(v)
                .push("::boolean))")
        }
        (Kind::Choice, "includes_any") => {
            let ids = value
                .as_array()
                .ok_or_else(Error::invalid)?
                .iter()
                .map(|id| id.as_str().map(str::to_owned).ok_or_else(Error::invalid))
                .collect::<Result<Vec<_>>>()?;
            if ids.is_empty() {
                return Err(Error::invalid());
            }
            let v = bind(params, Param::Texts(ids));
            // A single choice is a JSON string, a multiple one a list: `?|` matches both.
            sql.push("(o.values->$")
                .number(k)
                .push(" ?| $")
                .number(v)
                .push("::text[])")
        }
        _ => return Err(Error::invalid()),
    })
}

/// ` AND (<filters>)`, or nothing. `match` combines them with AND (`all`) or OR (`any`).
pub(super) fn filters(
    definition: &Value,
    query: &Value,
    params: &mut Vec<Param>,
) -> Result<Statement> {
    let list = match &query["filters"] {
        Value::Null => return Ok(Statement::new("")),
        value => value.as_array().ok_or_else(Error::invalid)?,
    };
    if list.is_empty() {
        return Ok(Statement::new(""));
    }
    if list.len() > 10 {
        return Err(Error::invalid());
    }
    let joiner = match query["match"].as_str().unwrap_or("all") {
        "all" => " AND ",
        "any" => " OR ",
        _ => return Err(Error::invalid()),
    };
    let mut sql = Statement::new(" AND (");
    for (index, filter) in list.iter().enumerate() {
        if index > 0 {
            sql = sql.push(joiner);
        }
        sql = sql.append(&condition(definition, filter, params)?);
    }
    Ok(sql.push(")"))
}

/// ` ORDER BY …`: the requested fields, then the identifier for a stable order.
/// Without a sort, the most recently changed objects come first, as before.
pub(super) fn order(
    definition: &Value,
    query: &Value,
    params: &mut Vec<Param>,
) -> Result<Statement> {
    let list = match &query["sort"] {
        Value::Null => return Ok(Statement::new(" ORDER BY o.updated_at DESC,o.id")),
        value => value.as_array().ok_or_else(Error::invalid)?,
    };
    if list.is_empty() {
        return Ok(Statement::new(" ORDER BY o.updated_at DESC,o.id"));
    }
    if list.len() > 2 {
        return Err(Error::invalid());
    }
    let mut sql = Statement::new(" ORDER BY ");
    for sort in list {
        let field = sort["field"].as_str().ok_or_else(Error::invalid)?;
        let direction = match sort["direction"].as_str() {
            Some("asc") => " ASC NULLS LAST,",
            Some("desc") => " DESC NULLS LAST,",
            _ => return Err(Error::invalid()),
        };
        sql = match kind(definition, field)? {
            Kind::Date => sql.push(date_column(field)),
            Kind::Text => {
                let k = bind(params, text(field));
                sql.push("lower(o.values->>$").number(k).push(")")
            }
            Kind::Boolean => {
                let k = bind(params, text(field));
                sql.push("(o.values->>$").number(k).push(")")
            }
            Kind::Number => {
                let k = bind(params, text(field));
                sql.push("CASE WHEN jsonb_typeof(o.values->$")
                    .number(k)
                    .push(")='number' THEN (o.values->>$")
                    .number(k)
                    .push(")::numeric END")
            }
            // Option and object identifiers sort by nothing meaningful without their names.
            Kind::Choice | Kind::Relation(_) => return Err(Error::invalid()),
        }
        .push(direction);
    }
    Ok(sql.push("o.id"))
}

#[cfg(test)]
mod tests {
    use super::{filters, order};
    use serde_json::json;

    fn definition() -> serde_json::Value {
        json!({"attributes":[
            {"key":"title","type":"text"},
            {"key":"cost","type":"number"},
            {"key":"active","type":"boolean"},
            {"id":"00000000-0000-4000-8000-000000000001","key":"owner","type":"relation"}
        ]})
    }

    #[test]
    fn binds_every_field_and_value() {
        let mut params = Vec::new();
        let query = json!({"match":"any","filters":[
            {"field":"title","op":"contains","value":"x'); DROP TABLE t; --"},
            {"field":"cost","op":"between","value":[1,2]},
            {"field":"active","op":"is","value":true},
            {"field":"owner","op":"includes_any","value":["00000000-0000-4000-8000-000000000002"]},
            {"field":"updatedAt","op":"after","value":"2026-01-01T00:00:00Z"}
        ]});
        assert!(filters(&definition(), &query, &mut params).is_ok());
        // title, value, cost, low, high, active, value, owner, ids, date
        assert_eq!(params.len(), 10);
    }

    #[test]
    fn refuses_unknown_fields_and_mismatched_operators() {
        for filter in [
            json!({"field":"missing","op":"empty"}),
            json!({"field":"title","op":"lt","value":1}),
            json!({"field":"cost","op":"contains","value":"1"}),
            json!({"field":"owner","op":"is","value":true}),
            json!({"field":"updatedAt","op":"empty"}),
        ] {
            let query = json!({"filters":[filter]});
            assert!(
                filters(&definition(), &query, &mut Vec::new()).is_err(),
                "{query}"
            );
        }
        let too_many = json!({"filters":vec![json!({"field":"title","op":"empty"}); 11]});
        assert!(filters(&definition(), &too_many, &mut Vec::new()).is_err());
    }

    #[test]
    fn sorts_by_known_fields_only() {
        let mut params = Vec::new();
        let sort = json!({"sort":[{"field":"cost","direction":"desc"},{"field":"createdAt","direction":"asc"}]});
        assert!(order(&definition(), &sort, &mut params).is_ok());
        assert_eq!(params.len(), 1);
        let relation = json!({"sort":[{"field":"owner","direction":"asc"}]});
        assert!(order(&definition(), &relation, &mut Vec::new()).is_err());
        assert!(order(&definition(), &json!({}), &mut Vec::new()).is_ok());
    }
}

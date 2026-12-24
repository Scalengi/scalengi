//! Names and texts entered in several languages (ADR 0057). The stored text is the
//! reference; translations sit beside it as `{"en":{"name":"…"}}`. Which languages count is
//! the organization's choice, and nothing here applies while the option is off.
use super::{Failure, Result};
use serde_json::{Map, Value, json};

/// The option of an organization that turned it on, and what the request asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Content {
    /// Languages people translate into; never the reference.
    pub languages: Vec<String>,
    /// The language of the reader, when it is one of them.
    pub locale: Option<String>,
}

/// The stored translations in the languages the organization offers.
pub fn offered(content: &Content, stored: &Value) -> Value {
    let kept = stored.as_object().into_iter().flatten();
    Value::Object(
        kept.filter(|(locale, _)| content.languages.contains(locale))
            .map(|(locale, texts)| (locale.clone(), texts.clone()))
            .collect(),
    )
}

/// The translations to store: those sent replace the ones of the languages offered, field
/// by field empty texts are dropped, and a language no longer offered keeps its texts.
pub fn merge(
    content: &Content,
    stored: &Value,
    sent: &Value,
    accepts: impl Fn(&str) -> bool,
) -> Result<Value> {
    let mut merged: Map<String, Value> = stored
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(locale, _)| !content.languages.contains(locale))
        .map(|(locale, texts)| (locale.clone(), texts.clone()))
        .collect();
    for (locale, texts) in sent.as_object().ok_or(Failure::Invalid)? {
        if !content.languages.contains(locale) {
            return Err(Failure::Invalid);
        }
        let texts = filled(texts, &accepts)?;
        if !texts.is_empty() {
            merged.insert(locale.clone(), Value::Object(texts));
        }
    }
    Ok(Value::Object(merged))
}
fn filled(texts: &Value, accepts: impl Fn(&str) -> bool) -> Result<Map<String, Value>> {
    let mut kept = Map::new();
    for (field, text) in texts.as_object().ok_or(Failure::Invalid)? {
        let text = text.as_str().ok_or(Failure::Invalid)?.trim();
        if !accepts(field) {
            return Err(Failure::Invalid);
        }
        if !text.is_empty() {
            kept.insert(field.clone(), json!(text));
        }
    }
    Ok(kept)
}

/// Languages whose texts differ between two states, for the audit trail.
pub fn changed(before: &Value, after: &Value) -> Vec<String> {
    let mut locales: Vec<String> = [before, after]
        .into_iter()
        .filter_map(Value::as_object)
        .flat_map(|texts| texts.keys().cloned())
        .filter(|locale| before.get(locale) != after.get(locale))
        .collect();
    locales.sort();
    locales.dedup();
    locales
}

/// A row with a `name` and a `description`, as the reader sees it: its texts in their
/// language, the reference beside them, and the translations offered. While the option is
/// off the row says nothing about translations.
pub fn present(content: Option<&Content>, row: &mut Value) {
    let Some(fields) = row.as_object_mut() else {
        return;
    };
    let stored = fields.remove("translations").unwrap_or(Value::Null);
    let Some(content) = content else { return };
    let offered = offered(content, &stored);
    if let Some(locale) = &content.locale {
        let mut reference = Map::new();
        for field in ["name", "description"] {
            let Some(source) = fields.get(field).cloned() else {
                continue;
            };
            if let Some(text) = offered[locale][field].as_str() {
                fields.insert(field.into(), json!(text));
            }
            reference.insert(field.into(), source);
        }
        fields.insert("reference".into(), Value::Object(reference));
    }
    fields.insert("translations".into(), offered);
}

#[cfg(test)]
mod tests {
    use super::{Content, changed, merge, present};
    use serde_json::{Value, json};

    fn content(locale: Option<&str>) -> Content {
        Content {
            languages: vec!["en".into(), "de".into()],
            locale: locale.map(str::to_owned),
        }
    }
    #[test]
    fn merge_replaces_the_languages_offered_and_keeps_the_others() {
        let stored = json!({"en":{"name":"Old"},"es":{"name":"Compras"}});
        let sent = json!({"en":{"name":" Purchasing ","description":""},"de":{"name":""}});
        assert_eq!(
            merge(&content(None), &stored, &sent, |f| f == "name"
                || f == "description")
            .ok(),
            Some(json!({"en":{"name":"Purchasing"},"es":{"name":"Compras"}}))
        );
    }
    #[test]
    fn merge_refuses_an_unknown_language_field_or_type() {
        for sent in [
            json!({"es":{"name":"Compras"}}),
            json!({"en":{"status":"x"}}),
            json!({"en":{"name":1}}),
            json!({"en":"x"}),
            json!([]),
        ] {
            assert!(merge(&content(None), &json!({}), &sent, |f| f == "name").is_err());
        }
    }
    #[test]
    fn a_reader_gets_their_language_and_the_reference() {
        let row = json!({"name":"Achats","description":"Texte","translations":{"en":{"name":"Purchasing"},"es":{"name":"Compras"}}});
        let shown = |content: Option<&Content>| -> Value {
            let mut row = row.clone();
            present(content, &mut row);
            row
        };
        assert_eq!(shown(None), json!({"name":"Achats","description":"Texte"}));
        assert_eq!(
            shown(Some(&content(None))),
            json!({"name":"Achats","description":"Texte","translations":{"en":{"name":"Purchasing"}}})
        );
        assert_eq!(
            shown(Some(&content(Some("en")))),
            json!({"name":"Purchasing","description":"Texte","translations":{"en":{"name":"Purchasing"}},"reference":{"name":"Achats","description":"Texte"}})
        );
    }
    #[test]
    fn changed_names_each_language_once() {
        assert_eq!(
            changed(
                &json!({"en":{"name":"A"},"es":{"name":"C"}}),
                &json!({"en":{"name":"B"},"de":{"name":"D"},"es":{"name":"C"}})
            ),
            vec!["de", "en"]
        );
    }
}

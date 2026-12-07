//! Minimal XML reader for OData `$metadata` (EDMX v2/v4). Tags and attributes only:
//! text is skipped, no DTD is accepted and no entity beyond the five predefined and
//! numeric references is expanded, so external entities cannot be resolved.
use super::Failure;
use std::collections::HashMap;

#[derive(Debug, PartialEq)]
pub(super) enum Event {
    Start {
        name: String,
        attributes: HashMap<String, String>,
        empty: bool,
    },
    End,
}

fn invalid() -> Failure {
    Failure::new("ODATA_METADATA_INVALID")
}

/// Local name: `edmx:Edmx` → `Edmx`.
fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn decode(value: &str) -> Result<String, Failure> {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(index) = rest.find('&') {
        out.push_str(&rest[..index]);
        let after = &rest[index + 1..];
        let end = after
            .find(';')
            .filter(|end| *end <= 10)
            .ok_or_else(invalid)?;
        let entity = &after[..end];
        let decoded = match entity {
            "amp" => '&',
            "lt" => '<',
            "gt" => '>',
            "quot" => '"',
            "apos" => '\'',
            _ => {
                let code = if let Some(hex) = entity.strip_prefix("#x") {
                    u32::from_str_radix(hex, 16).ok()
                } else if let Some(dec) = entity.strip_prefix('#') {
                    dec.parse().ok()
                } else {
                    None
                };
                code.and_then(char::from_u32).ok_or_else(invalid)?
            }
        };
        out.push(decoded);
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

fn attributes(mut body: &str) -> Result<HashMap<String, String>, Failure> {
    let mut map = HashMap::new();
    loop {
        body = body.trim_start();
        if body.is_empty() {
            return Ok(map);
        }
        let eq = body.find('=').ok_or_else(invalid)?;
        let name = body[..eq].trim();
        if name.is_empty() || name.contains(char::is_whitespace) || map.len() >= 64 {
            return Err(invalid());
        }
        let after = body[eq + 1..].trim_start();
        let quote = after.chars().next().ok_or_else(invalid)?;
        if quote != '"' && quote != '\'' {
            return Err(invalid());
        }
        let end = after[1..].find(quote).ok_or_else(invalid)?;
        map.insert(local(name).to_owned(), decode(&after[1..1 + end])?);
        body = &after[end + 2..];
    }
}

pub(super) fn events(source: &str) -> Result<Vec<Event>, Failure> {
    let mut out = Vec::new();
    let mut rest = source;
    let mut depth = 0usize;
    while let Some(start) = rest.find('<') {
        rest = &rest[start..];
        if let Some(after) = rest.strip_prefix("<!--") {
            rest = &after[after.find("-->").ok_or_else(invalid)? + 3..];
        } else if let Some(after) = rest.strip_prefix("<![CDATA[") {
            rest = &after[after.find("]]>").ok_or_else(invalid)? + 3..];
        } else if rest.starts_with("<!") {
            // DOCTYPE, ENTITY and any other declaration: refused, never interpreted.
            return Err(invalid());
        } else if let Some(after) = rest.strip_prefix("<?") {
            rest = &after[after.find("?>").ok_or_else(invalid)? + 2..];
        } else {
            let end = rest.find('>').ok_or_else(invalid)?;
            let tag = &rest[1..end];
            rest = &rest[end + 1..];
            if tag.starts_with('/') {
                depth = depth.checked_sub(1).ok_or_else(invalid)?;
                out.push(Event::End);
                continue;
            }
            let (tag, empty) = match tag.strip_suffix('/') {
                Some(tag) => (tag, true),
                None => (tag, false),
            };
            let split = tag.find(char::is_whitespace).unwrap_or(tag.len());
            let name = local(&tag[..split]);
            if name.is_empty() {
                return Err(invalid());
            }
            out.push(Event::Start {
                name: name.to_owned(),
                attributes: attributes(&tag[split..])?,
                empty,
            });
            if !empty {
                depth += 1;
                if depth > 64 {
                    return Err(invalid());
                }
            }
            if out.len() > 200_000 {
                return Err(invalid());
            }
        }
    }
    if depth != 0 {
        return Err(invalid());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::{Event, events};
    #[test]
    fn reads_tags_attributes_and_refuses_declarations() {
        let parsed = events(
            "<?xml version=\"1.0\"?><!-- c --><a:Root x='1 &amp; 2'><b y=\"&#x41;\"/>text</a:Root>",
        )
        .unwrap_or_default();
        assert_eq!(parsed.len(), 3);
        match &parsed[0] {
            Event::Start {
                name,
                attributes,
                empty,
            } => {
                assert_eq!(name, "Root");
                assert_eq!(attributes.get("x").map(String::as_str), Some("1 & 2"));
                assert!(!empty);
            }
            Event::End => panic!("start expected"),
        }
        match &parsed[1] {
            Event::Start {
                attributes, empty, ..
            } => {
                assert_eq!(attributes.get("y").map(String::as_str), Some("A"));
                assert!(empty);
            }
            Event::End => panic!("start expected"),
        }
        assert!(
            events("<!DOCTYPE x [<!ENTITY e SYSTEM \"file:///etc/passwd\">]><a>&e;</a>").is_err()
        );
        assert!(events("<a x='&e;'/>").is_err());
        assert!(events("<a><b></a>").is_err());
    }
}

//! `$metadata` of the feed: OData v4 CSDL XML generated from the entity model.
use super::model::{EntityType, Set};

pub(crate) const NAMESPACE: &str = "Scalengi.Catalog";
pub(crate) const CONTAINER: &str = "Feed";

/// The CSDL document. Read-only capabilities are announced, so that a client does not
/// offer to insert, update or delete.
pub(crate) fn metadata() -> String {
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<edmx:Edmx Version=\"4.0\" xmlns:edmx=\"http://docs.oasis-open.org/odata/ns/edmx\">\n<edmx:Reference Uri=\"https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Capabilities.V1.xml\">\n<edmx:Include Namespace=\"Org.OData.Capabilities.V1\" Alias=\"Capabilities\"/>\n</edmx:Reference>\n<edmx:Reference Uri=\"https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Core.V1.xml\">\n<edmx:Include Namespace=\"Org.OData.Core.V1\" Alias=\"Core\"/>\n</edmx:Reference>\n<edmx:DataServices>\n",
    );
    xml.push_str(&format!(
        "<Schema Namespace=\"{NAMESPACE}\" xmlns=\"http://docs.oasis-open.org/odata/ns/edm\">\n"
    ));
    for set in Set::ALL {
        entity_type(&mut xml, set.entity());
    }
    xml.push_str(&format!("<EntityContainer Name=\"{CONTAINER}\">\n"));
    for set in Set::ALL {
        let entity = set.entity();
        xml.push_str(&format!(
            "<EntitySet Name=\"{}\" EntityType=\"{NAMESPACE}.{}\">\n",
            set.name(),
            entity.name
        ));
        for navigation in entity.navigation {
            xml.push_str(&format!(
                "<NavigationPropertyBinding Path=\"{}\" Target=\"{}\"/>\n",
                navigation.name,
                navigation.target.name()
            ));
        }
        for term in [
            "Capabilities.InsertRestrictions",
            "Capabilities.UpdateRestrictions",
            "Capabilities.DeleteRestrictions",
        ] {
            let property = if term.ends_with("InsertRestrictions") {
                "Insertable"
            } else if term.ends_with("UpdateRestrictions") {
                "Updatable"
            } else {
                "Deletable"
            };
            xml.push_str(&format!(
                "<Annotation Term=\"{term}\"><Record><PropertyValue Property=\"{property}\" Bool=\"false\"/></Record></Annotation>\n"
            ));
        }
        xml.push_str(
            "<Annotation Term=\"Capabilities.CountRestrictions\"><Record><PropertyValue Property=\"Countable\" Bool=\"true\"/></Record></Annotation>\n",
        );
        xml.push_str("</EntitySet>\n");
    }
    xml.push_str("</EntityContainer>\n</Schema>\n</edmx:DataServices>\n</edmx:Edmx>\n");
    xml
}

fn entity_type(xml: &mut String, entity: &EntityType) {
    xml.push_str(&format!(
        "<EntityType Name=\"{}\">\n<Key><PropertyRef Name=\"id\"/></Key>\n",
        entity.name
    ));
    for property in entity.properties {
        xml.push_str(&format!(
            "<Property Name=\"{}\" Type=\"{}\" Nullable=\"{}\"/>\n",
            property.name,
            property.kind.edm(),
            property.nullable
        ));
    }
    for navigation in entity.navigation {
        let target = format!("{NAMESPACE}.{}", navigation.target.entity().name);
        let kind = if navigation.many {
            format!("Collection({target})")
        } else {
            target
        };
        let nullable = if navigation.many {
            String::new()
        } else {
            format!(" Nullable=\"{}\"", navigation.nullable)
        };
        let partner = navigation
            .partner
            .map(|p| format!(" Partner=\"{p}\""))
            .unwrap_or_default();
        if navigation.many {
            xml.push_str(&format!(
                "<NavigationProperty Name=\"{}\" Type=\"{kind}\"{partner}/>\n",
                navigation.name
            ));
        } else {
            xml.push_str(&format!(
                "<NavigationProperty Name=\"{}\" Type=\"{kind}\"{nullable}{partner}>\n<ReferentialConstraint Property=\"{}\" ReferencedProperty=\"id\"/>\n</NavigationProperty>\n",
                navigation.name, navigation.link
            ));
        }
    }
    xml.push_str("</EntityType>\n");
}

#[cfg(test)]
mod tests {
    use super::{CONTAINER, NAMESPACE, metadata};
    use std::collections::{HashMap, HashSet};

    /// Minimal XML reader for the checks below: elements with attributes, well-formedness
    /// (balanced, properly nested tags, quoted attributes, unique attribute names).
    #[derive(Debug)]
    struct Element {
        name: String,
        attributes: HashMap<String, String>,
        children: Vec<Element>,
    }
    fn parse(xml: &str) -> Result<Element, String> {
        let body = xml
            .strip_prefix("<?xml version=\"1.0\" encoding=\"utf-8\"?>")
            .ok_or("missing XML declaration")?;
        let mut stack: Vec<Element> = vec![Element {
            name: "#document".into(),
            attributes: HashMap::new(),
            children: vec![],
        }];
        let mut rest = body;
        while let Some(start) = rest.find('<') {
            if !rest[..start].trim().is_empty() {
                return Err(format!("unexpected text {:?}", &rest[..start]));
            }
            let end = rest[start..].find('>').ok_or("unterminated tag")? + start;
            let tag = &rest[start + 1..end];
            rest = &rest[end + 1..];
            if let Some(name) = tag.strip_prefix('/') {
                let element = stack.pop().ok_or("unbalanced")?;
                if element.name != name {
                    return Err(format!("</{name}> closes <{}>", element.name));
                }
                stack.last_mut().ok_or("unbalanced")?.children.push(element);
                continue;
            }
            let closed = tag.ends_with('/');
            let tag = tag.trim_end_matches('/');
            let mut parts = tag.splitn(2, char::is_whitespace);
            let name = parts.next().ok_or("empty tag")?.to_owned();
            let mut attributes = HashMap::new();
            let mut source = parts.next().unwrap_or("").trim();
            while !source.is_empty() {
                let eq = source
                    .find("=\"")
                    .ok_or(format!("bad attribute in <{name}>"))?;
                let key = source[..eq].trim().to_owned();
                let value_end = source[eq + 2..].find('"').ok_or("unterminated value")? + eq + 2;
                let value = source[eq + 2..value_end].to_owned();
                if value.contains('<') || value.contains('&') {
                    return Err(format!("unescaped value {value:?}"));
                }
                if attributes.insert(key.clone(), value).is_some() {
                    return Err(format!("duplicate attribute {key}"));
                }
                source = source[value_end + 1..].trim();
            }
            let element = Element {
                name,
                attributes,
                children: vec![],
            };
            if closed {
                stack.last_mut().ok_or("unbalanced")?.children.push(element);
            } else {
                stack.push(element);
            }
        }
        if !rest.trim().is_empty() || stack.len() != 1 {
            return Err("unbalanced document".into());
        }
        let mut document = stack.pop().ok_or("empty")?;
        if document.children.len() != 1 {
            return Err("one root element expected".into());
        }
        document.children.pop().ok_or_else(|| "empty".into())
    }
    fn all<'a>(e: &'a Element, name: &str, out: &mut Vec<&'a Element>) {
        if e.name == name {
            out.push(e);
        }
        for c in &e.children {
            all(c, name, out);
        }
    }
    fn find<'a>(e: &'a Element, name: &str) -> Vec<&'a Element> {
        let mut out = vec![];
        all(e, name, &mut out);
        out
    }
    fn attr<'a>(e: &'a Element, name: &str) -> &'a str {
        e.attributes.get(name).map(String::as_str).unwrap_or("")
    }
    fn simple_identifier(s: &str) -> bool {
        let mut chars = s.chars();
        chars
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
            && s.len() <= 128
    }

    /// Checks of the CSDL XML rules (OData v4.0, part 3) that can be verified offline.
    #[test]
    fn metadata_is_well_formed_csdl() -> Result<(), String> {
        let root = parse(&metadata())?;
        assert_eq!(root.name, "edmx:Edmx");
        assert_eq!(attr(&root, "Version"), "4.0");
        assert_eq!(
            attr(&root, "xmlns:edmx"),
            "http://docs.oasis-open.org/odata/ns/edmx"
        );
        let services = find(&root, "edmx:DataServices");
        assert_eq!(services.len(), 1);
        let schemas = find(&root, "Schema");
        assert_eq!(schemas.len(), 1);
        let schema = schemas[0];
        assert_eq!(
            attr(schema, "xmlns"),
            "http://docs.oasis-open.org/odata/ns/edm"
        );
        assert_eq!(attr(schema, "Namespace"), NAMESPACE);
        let aliases: HashSet<&str> = find(&root, "edmx:Include")
            .iter()
            .map(|i| attr(i, "Alias"))
            .collect();
        let types: HashMap<String, &Element> = find(schema, "EntityType")
            .into_iter()
            .map(|t| (format!("{NAMESPACE}.{}", attr(t, "Name")), t))
            .collect();
        assert_eq!(types.len(), 3);
        let primitive = [
            "Edm.Guid",
            "Edm.String",
            "Edm.Int32",
            "Edm.Boolean",
            "Edm.DateTimeOffset",
        ];
        for t in types.values() {
            assert!(simple_identifier(attr(t, "Name")));
            let properties: Vec<&str> = find(t, "Property")
                .iter()
                .map(|p| attr(p, "Name"))
                .collect();
            let navigation: Vec<&Element> = find(t, "NavigationProperty");
            let mut names = HashSet::new();
            for name in properties
                .iter()
                .copied()
                .chain(navigation.iter().map(|n| attr(n, "Name")))
            {
                assert!(simple_identifier(name), "{name}");
                assert!(names.insert(name), "duplicate member {name}");
                assert_ne!(name, attr(t, "Name"), "member named after its type");
            }
            for p in find(t, "Property") {
                assert!(primitive.contains(&attr(p, "Type")));
                assert!(["true", "false"].contains(&attr(p, "Nullable")));
            }
            // Key properties exist, are primitive and not nullable.
            let keys = find(t, "PropertyRef");
            assert_eq!(keys.len(), 1);
            let key = find(t, "Property")
                .into_iter()
                .find(|p| attr(p, "Name") == attr(keys[0], "Name"))
                .ok_or("key without property")?;
            assert_eq!(attr(key, "Nullable"), "false");
            for n in &navigation {
                let target = attr(n, "Type")
                    .trim_start_matches("Collection(")
                    .trim_end_matches(')');
                let target_type = types.get(target).ok_or(format!("unknown type {target}"))?;
                // A partner names a navigation property of the target pointing back.
                if let Some(partner) = n.attributes.get("Partner") {
                    let back = find(target_type, "NavigationProperty")
                        .into_iter()
                        .find(|b| attr(b, "Name") == partner)
                        .ok_or(format!("missing partner {partner}"))?;
                    let back_target = attr(back, "Type")
                        .trim_start_matches("Collection(")
                        .trim_end_matches(')');
                    assert_eq!(back_target, format!("{NAMESPACE}.{}", attr(t, "Name")));
                }
                if attr(n, "Type").starts_with("Collection(") {
                    assert!(!n.attributes.contains_key("Nullable"));
                }
                for c in find(n, "ReferentialConstraint") {
                    assert!(properties.contains(&attr(c, "Property")));
                    assert!(
                        find(target_type, "Property")
                            .iter()
                            .any(|p| attr(p, "Name") == attr(c, "ReferencedProperty"))
                    );
                }
            }
        }
        let containers = find(schema, "EntityContainer");
        assert_eq!(containers.len(), 1);
        assert_eq!(attr(containers[0], "Name"), CONTAINER);
        let sets = find(containers[0], "EntitySet");
        let set_names: HashSet<&str> = sets.iter().map(|s| attr(s, "Name")).collect();
        assert_eq!(
            set_names,
            HashSet::from(["Catalogs", "Categories", "Diagrams"])
        );
        for s in sets {
            let t = types
                .get(attr(s, "EntityType"))
                .ok_or("unknown entity type")?;
            for binding in find(s, "NavigationPropertyBinding") {
                assert!(
                    find(t, "NavigationProperty")
                        .iter()
                        .any(|n| attr(n, "Name") == attr(binding, "Path"))
                );
                assert!(set_names.contains(attr(binding, "Target")));
            }
            for annotation in find(s, "Annotation") {
                let term = attr(annotation, "Term");
                let alias = term.split('.').next().unwrap_or("");
                assert!(aliases.contains(alias), "{term}");
            }
        }
        Ok(())
    }
}

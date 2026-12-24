//! The header of an administrator who views as someone else (ADR 0054). It only ever narrows
//! what the session reads: the rights behind it are checked again on every request.
use crate::{
    context::ViewAs,
    error::{Error, Result},
};
use axum::http::HeaderMap;

/// `role=<id>`, `function=<id>` or `function=none`, separated by `;`. What is absent keeps
/// the administrator's own value. A malformed choice is refused, never ignored: the answer
/// would show the administrator's data under someone else's name.
pub(super) const HEADER: &str = "x-scalengi-view-as";

pub(super) fn choice(headers: &HeaderMap) -> Result<Option<ViewAs>> {
    let mut values = headers.get_all(HEADER).iter();
    let Some(value) = values.next() else {
        return Ok(None);
    };
    let refused = || Error::new(400, "VIEW_AS_INVALID");
    if values.next().is_some() {
        return Err(refused());
    }
    let (mut role, mut function) = (None, None);
    for part in value.to_str().map_err(|_| refused())?.split(';') {
        let slot = match part.trim().split_once('=') {
            Some(("role", id)) if role.is_none() => {
                role = Some(id);
                continue;
            }
            Some(("function", id)) if function.is_none() => id,
            _ => return Err(refused()),
        };
        function = Some(slot);
    }
    ViewAs::parse(role, function).map(Some)
}
/// Routes that answer for the account or the installation have no meaning for a role.
pub(super) fn outside(headers: &HeaderMap) -> Result<()> {
    if headers.contains_key(HEADER) {
        return Err(Error::new(403, "VIEW_AS_UNAVAILABLE"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{HEADER, choice};
    use crate::context::{ViewAs, ViewedFunction};
    use axum::http::{HeaderMap, HeaderValue};
    use uuid::Uuid;

    const ID: &str = "7f1f0f0e-3f58-4a37-9c0c-0a5a5d9c0001";
    fn read(value: &str) -> std::result::Result<Option<ViewAs>, &'static str> {
        let mut headers = HeaderMap::new();
        headers.insert(
            HEADER,
            HeaderValue::from_str(value).map_err(|_| "not a header")?,
        );
        choice(&headers).map_err(|error| error.code)
    }
    #[test]
    fn a_choice_names_a_role_a_function_or_both() {
        let id = Uuid::parse_str(ID).ok();
        assert!(matches!(choice(&HeaderMap::new()), Ok(None)));
        assert_eq!(
            read(&format!("role={ID};function=none")),
            Ok(Some(ViewAs {
                access_role: id,
                function: Some(ViewedFunction::Nobody)
            }))
        );
        assert_eq!(
            read(&format!("function={ID}")),
            Ok(Some(ViewAs {
                access_role: None,
                function: id.map(ViewedFunction::One)
            }))
        );
    }
    #[test]
    fn a_malformed_choice_is_refused_rather_than_ignored() {
        for value in [
            "",
            "role=",
            "role=viewer",
            "function=",
            "role=none",
            "viewer",
            "member=1",
            "function=none;function=none",
        ] {
            assert_eq!(read(value), Err("VIEW_AS_INVALID"), "{value}");
        }
    }
}

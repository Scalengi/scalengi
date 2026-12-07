//! Organization branding: tool name, browser icon and menu logo.
//! Images are checked here (decoded size, signature, scriptless SVG) before PostgreSQL,
//! which repeats the size and type limits.
use crate::{
    error::{Error, Result},
    infrastructure::database::{self as db, Param, Tx, id, text},
    modules::authorization::public::{self as auth, Actor},
};
use serde_json::{Value, json};
use uuid::Uuid;

pub(crate) const DEFAULT_TOOL_NAME: &str = "Scalengi";
pub(crate) const ICON_MAX_BYTES: usize = 102_400;
pub(crate) const LOGO_MAX_BYTES: usize = 307_200;
const ICON_TYPES: &[&str] = &["image/png", "image/svg+xml", "image/x-icon"];
const LOGO_TYPES: &[&str] = &["image/png", "image/svg+xml", "image/jpeg", "image/webp"];

/// Which image of the branding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Image {
    Icon,
    Logo,
}
impl Image {
    fn column(self) -> &'static str {
        match self {
            Self::Icon => "icon",
            Self::Logo => "logo",
        }
    }
}

/// Branding of the request's organization; nulls where Scalengi's own applies.
pub(crate) async fn branding(tx: &mut Tx, a: &Actor) -> Result<Value> {
    let rows = db::rows(
        tx,
        "SELECT tool_name AS \"toolName\",
                CASE WHEN icon IS NULL THEN \
         NULL ELSE 'data:'||icon_type||';base64,'||translate(encode(icon,'base64'),\
         E'\\n','') END AS icon,
                CASE WHEN logo IS NULL THEN NULL ELSE \
         'data:'||logo_type||';base64,'||translate(encode(logo,'base64'),E'\\n',\
         '') END AS logo
         \
         FROM organization_branding \
         WHERE org_id=$1",
        &[id(a.org)],
    )
    .await?;
    Ok(rows
        .into_iter()
        .next()
        .unwrap_or_else(|| json!({"toolName":null,"icon":null,"logo":null})))
}

/// Replaces the whole branding; every null returns to Scalengi's own.
pub(crate) async fn save_branding(tx: &mut Tx, a: &Actor, input: &Value) -> Result<Value> {
    a.require("org.settings")?;
    // The name before and after, and whether each image changed.
    const IMAGES: &str = "SELECT (SELECT tool_name FROM organization_branding WHERE org_id=$1) AS name,\
                          (SELECT md5(icon) FROM organization_branding WHERE org_id=$1) AS icon,\
                          (SELECT md5(logo) FROM organization_branding WHERE org_id=$1) AS logo";
    let before = db::one(tx, IMAGES, &[id(a.org)]).await?;
    let name = match &input["toolName"] {
        Value::Null => None,
        Value::String(name) => {
            let name = name.trim();
            if name.is_empty() || name.chars().count() > 60 || name.chars().any(char::is_control) {
                return Err(Error::invalid());
            }
            Some(name.to_owned())
        }
        _ => return Err(Error::invalid()),
    };
    let icon = image_input(&input["icon"], Image::Icon)?;
    let logo = image_input(&input["logo"], Image::Logo)?;
    if name.is_none() && icon.is_none() && logo.is_none() {
        db::execute(
            tx,
            "DELETE FROM organization_branding WHERE org_id=$1",
            &[id(a.org)],
        )
        .await?;
    } else {
        let (icon_type, icon_data) = split(icon);
        let (logo_type, logo_data) = split(logo);
        db::execute(
            tx,
            "INSERT INTO organization_branding(org_id,tool_name,icon,icon_type,logo,\
             logo_type)
             \
             VALUES($1,$2,decode($3,'base64'),$4,decode($5,'base64'),$6)
             \
             ON CONFLICT(org_id) \
             DO UPDATE SET tool_name=excluded.tool_name,\
             icon=excluded.icon,
               icon_type=excluded.icon_type,\
             logo=excluded.logo,logo_type=excluded.logo_type,
               \
             updated_at=clock_timestamp()",
            &[
                id(a.org),
                Param::Text(name),
                icon_data,
                icon_type,
                logo_data,
                logo_type,
            ],
        )
        .await?;
    }
    let after = db::one(tx, IMAGES, &[id(a.org)]).await?;
    let mut details = json!({"iconChanged":before["icon"] != after["icon"],"logoChanged":before["logo"] != after["logo"]});
    auth::audit_field_changes(&mut details, &["name"], &before, &after);
    auth::audit_detail(tx, a, "organization.branding.updated", a.org, None, details).await?;
    branding(tx, a).await
}

/// Media type and base64 payload as parameters, both null when absent.
fn split(image: Option<(&'static str, String)>) -> (Param, Param) {
    match image {
        Some((kind, data)) => (text(kind), text(data)),
        None => (Param::Text(None), Param::Text(None)),
    }
}

/// A checked data URL: its media type (from the signature) and its base64 payload.
fn image_input(value: &Value, image: Image) -> Result<Option<(&'static str, String)>> {
    let url = match value {
        Value::Null => return Ok(None),
        Value::String(url) => url,
        _ => return Err(Error::invalid()),
    };
    let (declared, payload) = url
        .strip_prefix("data:")
        .and_then(|rest| rest.split_once(";base64,"))
        .ok_or_else(invalid_image)?;
    let bytes = decode_base64(payload).ok_or_else(invalid_image)?;
    let kind = checked_image(&bytes, image)?;
    let declared = if declared == "image/vnd.microsoft.icon" {
        "image/x-icon"
    } else {
        declared
    };
    if declared != kind {
        return Err(invalid_image());
    }
    Ok(Some((kind, payload.to_owned())))
}

fn invalid_image() -> Error {
    Error::new(400, "BRANDING_IMAGE_INVALID")
}

/// Media type of an accepted image, from its content and never from its name.
pub(crate) fn checked_image(bytes: &[u8], image: Image) -> Result<&'static str> {
    let (types, max) = match image {
        Image::Icon => (ICON_TYPES, ICON_MAX_BYTES),
        Image::Logo => (LOGO_TYPES, LOGO_MAX_BYTES),
    };
    if bytes.is_empty() {
        return Err(invalid_image());
    }
    if bytes.len() > max {
        return Err(Error::new(413, "BRANDING_IMAGE_TOO_LARGE"));
    }
    let kind = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(&[0, 0, 1, 0]) && bytes.len() > 6 {
        "image/x-icon"
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        "image/jpeg"
    } else if bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else if safe_svg(bytes) {
        "image/svg+xml"
    } else {
        return Err(invalid_image());
    };
    if !types.contains(&kind) {
        return Err(invalid_image());
    }
    Ok(kind)
}

/// Elements an icon or a logo may hold: shapes, gradients, clipping, text and plain style.
const DRAWING_ELEMENTS: &[&str] = &[
    "svg",
    "g",
    "path",
    "rect",
    "circle",
    "ellipse",
    "line",
    "polyline",
    "polygon",
    "defs",
    "use",
    "symbol",
    "title",
    "desc",
    "metadata",
    "lineargradient",
    "radialgradient",
    "stop",
    "clippath",
    "mask",
    "pattern",
    "filter",
    "fegaussianblur",
    "feoffset",
    "feblend",
    "fecolormatrix",
    "feflood",
    "fecomposite",
    "femerge",
    "femergenode",
    "text",
    "tspan",
    "style",
];

/// Every tag of the (lowercase) source opens or closes an allowed element. Comments and the
/// XML declaration are allowed; any other markup declaration or instruction is refused.
fn drawing_elements_only(lower: &str) -> bool {
    let mut rest = lower;
    while let Some(position) = rest.find('<') {
        rest = &rest[position + 1..];
        if let Some(after) = rest.strip_prefix("!--") {
            match after.find("-->") {
                Some(end) => {
                    rest = &after[end + 3..];
                    continue;
                }
                None => return false,
            }
        }
        if rest.starts_with("?xml ") || rest.starts_with("?xml?") {
            continue;
        }
        let name_start = rest.strip_prefix('/').unwrap_or(rest);
        let length = name_start
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
            .count();
        let name = &name_start[..length];
        let next = name_start.as_bytes().get(length).copied();
        // The name must end the tag or be followed by a plain space, `/` or `>`.
        if !matches!(next, Some(b' ' | b'/' | b'>' | b'\t' | b'\r' | b'\n')) {
            return false;
        }
        if !DRAWING_ELEMENTS.contains(&name) {
            return false;
        }
    }
    true
}

/// An SVG drawing without anything that could run or fetch: no script, event attribute,
/// foreign content, entity, external reference or style import. Refused, never rewritten.
pub(crate) fn safe_svg(bytes: &[u8]) -> bool {
    let Ok(source) = std::str::from_utf8(bytes) else {
        return false;
    };
    let lower = source.to_ascii_lowercase();
    let body = lower.trim_start_matches('\u{feff}').trim_start();
    if !(body.starts_with("<svg") || body.starts_with("<?xml")) || !lower.contains("<svg") {
        return false;
    }
    const FORBIDDEN: &[&str] = &[
        "<script",
        "<!doctype",
        "<!entity",
        "<foreignobject",
        "<iframe",
        "<embed",
        "<object",
        "<image",
        "<feimage",
        "<a ",
        "<a>",
        "<animate",
        "<set",
        "<handler",
        "<listener",
        "javascript:",
        "vbscript:",
        "data:text",
        "@import",
        "url(",
        "&#",
    ];
    if FORBIDDEN.iter().any(|pattern| lower.contains(pattern)) {
        return false;
    }
    // Only drawing elements, by name. A prefixed element (`<s:script>`)
    // or a name split by a line break (`<a\n`) escaped the patterns above.
    if !drawing_elements_only(&lower) {
        return false;
    }
    // Event attributes (`onload=`, `onclick =`) start after a space, a quote or a slash.
    let bytes = lower.as_bytes();
    for (index, window) in bytes.windows(2).enumerate() {
        if window != b"on" || index == 0 {
            continue;
        }
        let before = bytes[index - 1];
        if !(before.is_ascii_whitespace() || before == b'"' || before == b'\'' || before == b'/') {
            continue;
        }
        let rest = &bytes[index + 2..];
        let letters = rest.iter().take_while(|b| b.is_ascii_alphabetic()).count();
        if letters == 0 {
            continue;
        }
        let after = rest[letters..]
            .iter()
            .find(|b| !b.is_ascii_whitespace())
            .copied();
        if after == Some(b'=') {
            return false;
        }
    }
    // References stay inside the drawing (`href="#id"`).
    let mut rest = lower.as_str();
    while let Some(position) = rest.find("href") {
        rest = &rest[position + 4..];
        let value = rest.trim_start();
        let Some(value) = value.strip_prefix('=') else {
            continue;
        };
        let value = value.trim_start().trim_start_matches(['"', '\'']);
        if !value.starts_with('#') {
            return false;
        }
    }
    true
}

/// Standard base64 (RFC 4648) with padding; `None` for anything else.
pub(crate) fn decode_base64(input: &str) -> Option<Vec<u8>> {
    fn value(byte: u8) -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some(u32::from(byte - b'A')),
            b'a'..=b'z' => Some(u32::from(byte - b'a') + 26),
            b'0'..=b'9' => Some(u32::from(byte - b'0') + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let bytes = input.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    let chunks = bytes.len() / 4;
    for (index, chunk) in bytes.chunks(4).enumerate() {
        let padding = chunk.iter().rev().take_while(|b| **b == b'=').count();
        if padding > 2 || (padding > 0 && index + 1 != chunks) {
            return None;
        }
        let mut word = 0u32;
        for (position, byte) in chunk.iter().enumerate() {
            let digit = if position >= 4 - padding {
                0
            } else {
                value(*byte)?
            };
            word = (word << 6) | digit;
        }
        let [_, a, b, c] = word.to_be_bytes();
        out.push(a);
        if padding < 2 {
            out.push(b);
        }
        if padding < 1 {
            out.push(c);
        }
    }
    Some(out)
}

/// Branding of the pages served before sign-in, if the instance has one.
pub(crate) async fn public_branding(tx: &mut Tx, designated: Option<Uuid>) -> Result<Value> {
    let rows = db::rows(
        tx,
        "SELECT tool_name AS name, icon_type AS \"iconType\", logo_type AS \
         \"logoType\",
                (extract(epoch \
         FROM updated_at)*1000)::bigint::text AS version
         \
         FROM scalengi_public_branding($1)",
        &[Param::Id(designated)],
    )
    .await?;
    let row = rows.into_iter().next().unwrap_or(Value::Null);
    let version = row["version"].as_str().unwrap_or("0");
    let address = |image: Image, kind: &str| {
        row[kind]
            .as_str()
            .map(|_| format!("/api/v1/branding/{}?v={version}", image.column()))
    };
    Ok(json!({
        "name": row["name"].as_str().unwrap_or(DEFAULT_TOOL_NAME),
        "icon": address(Image::Icon, "iconType"),
        "logo": address(Image::Logo, "logoType"),
    }))
}

/// Bytes and media type of a public branding image.
pub(crate) async fn public_image(
    tx: &mut Tx,
    designated: Option<Uuid>,
    image: Image,
) -> Result<(&'static str, Vec<u8>)> {
    let statement = match image {
        Image::Icon => {
            "SELECT icon_type AS kind, encode(icon,'hex') AS data \
             FROM scalengi_public_branding($1) \
             WHERE icon IS NOT NULL"
        }
        Image::Logo => {
            "SELECT logo_type AS kind, encode(logo,'hex') AS data \
             FROM scalengi_public_branding($1) \
             WHERE logo IS NOT NULL"
        }
    };
    let rows = db::rows(tx, statement, &[Param::Id(designated)]).await?;
    let row = rows
        .into_iter()
        .next()
        .ok_or(Error::new(404, "NOT_FOUND"))?;
    let kind = [ICON_TYPES, LOGO_TYPES]
        .concat()
        .into_iter()
        .find(|kind| row["kind"].as_str() == Some(*kind))
        .ok_or_else(Error::internal)?;
    let data = row["data"].as_str().ok_or_else(Error::internal)?;
    let bytes = (0..data.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(data.get(i..i + 2).unwrap_or("zz"), 16))
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| Error::internal())?;
    Ok((kind, bytes))
}

#[cfg(test)]
mod tests {
    use super::{ICON_MAX_BYTES, Image, checked_image, decode_base64, image_input, safe_svg};
    use serde_json::{Value, json};
    #[test]
    fn base64_round_trips_standard_padding() {
        assert_eq!(decode_base64("aGVsbG8=").as_deref(), Some(&b"hello"[..]));
        assert_eq!(decode_base64("aGk=").as_deref(), Some(&b"hi"[..]));
        assert_eq!(decode_base64("YWJj").as_deref(), Some(&b"abc"[..]));
        assert!(decode_base64("aGk").is_none());
        assert!(decode_base64("a=Gk").is_none());
        assert!(decode_base64("aG!k").is_none());
        assert!(decode_base64("").is_none());
    }
    #[test]
    fn images_are_recognized_by_content() {
        let png = b"\x89PNG\r\n\x1a\nrest";
        assert_eq!(checked_image(png, Image::Icon).ok(), Some("image/png"));
        assert_eq!(
            checked_image(&[0, 0, 1, 0, 1, 0, 16], Image::Icon).ok(),
            Some("image/x-icon")
        );
        // ICO is an icon format only; JPEG a logo format only.
        assert!(checked_image(&[0, 0, 1, 0, 1, 0, 16], Image::Logo).is_err());
        assert!(checked_image(&[0xff, 0xd8, 0xff, 0xe0], Image::Icon).is_err());
        assert_eq!(
            checked_image(&[0xff, 0xd8, 0xff, 0xe0], Image::Logo).ok(),
            Some("image/jpeg")
        );
        assert!(checked_image(b"GIF89a", Image::Logo).is_err());
        assert!(checked_image(b"", Image::Logo).is_err());
        let large = [png.as_slice(), &vec![0; ICON_MAX_BYTES]].concat();
        assert_eq!(
            checked_image(&large, Image::Icon).err().map(|e| e.code),
            Some("BRANDING_IMAGE_TOO_LARGE")
        );
    }
    #[test]
    fn svg_with_anything_active_is_refused() {
        let ok = br##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><defs><linearGradient id="g"/></defs><rect width="10" height="10" fill="#0a0" stroke="url" /><use href="#g"/></svg>"##;
        assert!(safe_svg(ok));
        assert!(safe_svg(
            b"<svg xmlns=\"http://www.w3.org/2000/svg\">\n  <!-- logo -->\n  <g>\n    <text x=\"1\">AB</text>\n  </g>\n</svg>\n"
        ));
        assert!(safe_svg(
            br#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"><circle r="4" class="icon"/></svg>"#
        ));
        for refused in [
            &br#"<svg><script>alert(1)</script></svg>"#[..],
            br#"<svg onload="alert(1)"></svg>"#,
            br#"<svg><rect ONCLICK = "x()"/></svg>"#,
            br#"<svg><a href="javascript:alert(1)"><rect/></a></svg>"#,
            br#"<svg><use href="https://example.org/x.svg#a"/></svg>"#,
            br#"<svg><use xlink:href='//evil/x'/></svg>"#,
            br#"<svg><foreignObject><div/></foreignObject></svg>"#,
            br#"<!DOCTYPE svg [<!ENTITY x "y">]><svg>&x;</svg>"#,
            br#"<svg><style>@import "https://evil/x.css";</style></svg>"#,
            br#"<svg><rect style="fill:url(https://evil)"/></svg>"#,
            br#"<svg><set attributeName="href" to="javascript:x"/></svg>"#,
            br#"<svg><image href="data:image/png;base64,AAAA"/></svg>"#,
            br#"<html><svg></svg></html>"#,
            b"\xff\xfe<svg/>",
            // Prefixed elements and names split by a line break.
            br#"<svg xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>"#,
            b"<svg><a\nhref=\"#x\"><rect/></a\n></svg>",
            br#"<svg><![CDATA[x]]></svg>"#,
            br##"<?xml-stylesheet href="#x"?><svg/>"##,
            br#"<svg><!-- unterminated <script></svg>"#,
            br#"<svg><video/></svg>"#,
        ] {
            assert!(!safe_svg(refused), "{}", String::from_utf8_lossy(refused));
        }
    }
    #[test]
    fn data_urls_must_declare_the_detected_type() {
        let png = "data:image/png;base64,iVBORw0KGgpyZXN0";
        assert_eq!(
            image_input(&json!(png), Image::Icon)
                .ok()
                .flatten()
                .map(|(kind, _)| kind),
            Some("image/png")
        );
        let lying = "data:image/svg+xml;base64,iVBORw0KGgpyZXN0";
        assert!(image_input(&json!(lying), Image::Icon).is_err());
        assert!(image_input(&json!("iVBORw0KGgpyZXN0"), Image::Icon).is_err());
        assert!(
            image_input(&Value::Null, Image::Icon)
                .ok()
                .flatten()
                .is_none()
        );
    }
}

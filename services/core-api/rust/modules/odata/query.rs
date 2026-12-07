//! OData v4 system query options of the read-only feed: parsed and checked against
//! the entity type before any row is read. Pure functions, no SQL: filtering, ordering and
//! paging run on rows the caller may already read.
use super::model::{EntityType, PropertyKind};
use serde_json::{Map, Value};

/// A refused request, with the OData error code and a message for the person who wrote it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Failure {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
}
impl Failure {
    pub(crate) fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }
    fn syntax(message: impl Into<String>) -> Self {
        Self::new(400, "ODATA_INVALID_QUERY", message)
    }
    fn unsupported(message: impl Into<String>) -> Self {
        Self::new(501, "ODATA_NOT_IMPLEMENTED", message)
    }
}
pub(crate) type Outcome<T> = std::result::Result<T, Failure>;

/// Largest page the server returns; a larger `$top` is split with `@odata.nextLink`.
pub(crate) const PAGE_SIZE: usize = 500;

#[derive(Debug, Default, PartialEq)]
pub(crate) struct Options {
    pub filter: Option<Expr>,
    pub orderby: Vec<(String, bool)>,
    /// None: every property.
    pub select: Option<Vec<String>>,
    pub expand: Vec<String>,
    pub top: Option<usize>,
    pub skip: usize,
    pub count: bool,
    /// Offset of a server page (`$skiptoken`), counted after `$skip`.
    pub skiptoken: usize,
    /// `Prefer: odata.maxpagesize`, never above `PAGE_SIZE`.
    pub maxpagesize: Option<usize>,
}

/// The page size a `Prefer` header asks for, when it asks for one.
pub(crate) fn preferred_page_size(prefer: &str) -> Option<usize> {
    prefer.split(',').find_map(|p| {
        let (name, value) = p.trim().split_once('=')?;
        name.trim()
            .eq_ignore_ascii_case("odata.maxpagesize")
            .then(|| value.trim().trim_matches('"').parse::<usize>().ok())
            .flatten()
            .filter(|n| *n > 0)
            .map(|n| n.min(PAGE_SIZE))
    })
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Literal {
    Null,
    Bool(bool),
    Int(i64),
    Text(String),
}
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Operand {
    Property(String),
    Literal(Literal),
    Lower(Box<Operand>),
    Upper(Box<Operand>),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Comparison {
    Eq,
    Ne,
    Gt,
    Ge,
    Lt,
    Le,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TextTest {
    Contains,
    StartsWith,
    EndsWith,
}
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Expr {
    Or(Box<Expr>, Box<Expr>),
    And(Box<Expr>, Box<Expr>),
    Not(Box<Expr>),
    Compare(Comparison, Operand, Operand),
    Text(TextTest, Operand, Operand),
    /// A Boolean property or literal on its own (`showNumbering`, `true`).
    Truth(Operand),
}

/// Query options of one request, in the order received. Names without `$` are custom
/// options, which OData lets a service ignore.
pub(crate) fn parse(pairs: &[(String, String)], entity: Option<&EntityType>) -> Outcome<Options> {
    let mut options = Options::default();
    let mut seen = std::collections::HashSet::new();
    for (name, value) in pairs {
        if !name.starts_with('$') {
            continue;
        }
        if !seen.insert(name.as_str()) {
            return Err(Failure::syntax(format!("{name} is given twice")));
        }
        let typed = || entity.ok_or_else(|| Failure::syntax(format!("{name} needs an entity set")));
        match name.as_str() {
            "$filter" => options.filter = Some(filter(value, typed()?)?),
            "$orderby" => options.orderby = orderby(value, typed()?)?,
            "$select" => options.select = select(value, typed()?)?,
            "$expand" => options.expand = expand(value, typed()?)?,
            "$top" => options.top = Some(number(name, value)?),
            "$skip" => options.skip = number(name, value)?,
            "$skiptoken" => options.skiptoken = number(name, value)?,
            "$count" => {
                options.count = match value.as_str() {
                    "true" => true,
                    "false" => false,
                    _ => return Err(Failure::syntax("$count must be true or false")),
                }
            }
            "$format" => format(value)?,
            "$search" | "$apply" | "$compute" | "$index" | "$levels" | "$schemaversion" => {
                return Err(Failure::unsupported(format!(
                    "{name} is not supported by this feed"
                )));
            }
            _ => return Err(Failure::syntax(format!("Unknown query option {name}"))),
        }
    }
    Ok(options)
}

/// Only JSON is served; `$format` may still name it explicitly.
fn format(value: &str) -> Outcome<()> {
    let media = value.split(';').next().unwrap_or("").trim();
    if media.eq_ignore_ascii_case("json") || media.eq_ignore_ascii_case("application/json") {
        Ok(())
    } else {
        Err(Failure::new(
            406,
            "ODATA_FORMAT_NOT_ACCEPTABLE",
            "Only JSON is served",
        ))
    }
}

fn number(name: &str, value: &str) -> Outcome<usize> {
    if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Failure::syntax(format!(
            "{name} must be a non-negative integer"
        )));
    }
    value
        .parse::<usize>()
        .map_err(|_| Failure::syntax(format!("{name} is too large")))
}

fn property<'a>(entity: &'a EntityType, name: &str) -> Outcome<&'a super::model::Property> {
    entity
        .properties
        .iter()
        .find(|p| p.name == name)
        .ok_or_else(|| Failure::syntax(format!("{} has no property named '{name}'", entity.name)))
}

fn items(value: &str) -> impl Iterator<Item = &str> {
    value.split(',').map(str::trim)
}

fn select(value: &str, entity: &EntityType) -> Outcome<Option<Vec<String>>> {
    if value.trim().is_empty() {
        return Err(Failure::syntax("$select is empty"));
    }
    let mut out = Vec::new();
    for item in items(value) {
        if item == "*" {
            return Ok(None);
        }
        // A navigation name in $select adds nothing in minimal metadata.
        if entity.navigation.iter().any(|n| n.name == item) {
            continue;
        }
        property(entity, item)?;
        if !out.iter().any(|p| p == item) {
            out.push(item.to_owned());
        }
    }
    Ok(Some(out))
}

fn expand(value: &str, entity: &EntityType) -> Outcome<Vec<String>> {
    let mut out = Vec::new();
    for item in items(value) {
        if item.contains('(') || item.contains('/') || item == "*" {
            return Err(Failure::unsupported(
                "$expand takes navigation names only, without nested options",
            ));
        }
        if !entity.navigation.iter().any(|n| n.name == item) {
            return Err(Failure::syntax(format!(
                "{} has no navigation property named '{item}'",
                entity.name
            )));
        }
        if !out.iter().any(|n| n == item) {
            out.push(item.to_owned());
        }
    }
    Ok(out)
}

fn orderby(value: &str, entity: &EntityType) -> Outcome<Vec<(String, bool)>> {
    let mut out = Vec::new();
    for item in items(value) {
        let mut words = item.split_whitespace();
        let name = words
            .next()
            .ok_or_else(|| Failure::syntax("$orderby has an empty item"))?;
        let descending = match words.next() {
            None => false,
            Some(w) if w.eq_ignore_ascii_case("asc") => false,
            Some(w) if w.eq_ignore_ascii_case("desc") => true,
            Some(w) => return Err(Failure::syntax(format!("Unknown order '{w}'"))),
        };
        if words.next().is_some() {
            return Err(Failure::syntax(format!("Cannot order by '{item}'")));
        }
        if name.contains('/') || name.contains('(') {
            return Err(Failure::unsupported(
                "$orderby takes properties of the entity only",
            ));
        }
        property(entity, name)?;
        out.push((name.to_owned(), descending));
    }
    Ok(out)
}

// ---------------------------------------------------------------- $filter

#[derive(Debug, Clone, PartialEq)]
enum Token {
    Name(String),
    Text(String),
    Int(i64),
    Guid(String),
    Date(String),
    Open,
    Close,
    Comma,
}

fn is_guid(s: &[u8]) -> bool {
    s.len() >= 36
        && s[..36].iter().enumerate().all(|(i, b)| {
            if [8, 13, 18, 23].contains(&i) {
                *b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        && s.get(36).is_none_or(|b| !b.is_ascii_alphanumeric())
}

/// `2026-12-03T10:00:00Z`, `…:00.5Z`, `…+00:00`: normalised to the millisecond UTC form of
/// `updatedAt`, so that dates compare as text.
fn date(s: &str) -> Option<(String, usize)> {
    let b = s.as_bytes();
    let digits =
        |r: std::ops::Range<usize>| b.get(r).is_some_and(|x| x.iter().all(u8::is_ascii_digit));
    if !(digits(0..4)
        && b.get(4) == Some(&b'-')
        && digits(5..7)
        && b.get(7) == Some(&b'-')
        && digits(8..10)
        && b.get(10) == Some(&b'T')
        && digits(11..13)
        && b.get(13) == Some(&b':')
        && digits(14..16))
    {
        return None;
    }
    let mut i = 16;
    let mut seconds = "00".to_owned();
    if b.get(i) == Some(&b':') && digits(i + 1..i + 3) {
        seconds = s[i + 1..i + 3].to_owned();
        i += 3;
    }
    let mut fraction = String::new();
    if b.get(i) == Some(&b'.') {
        i += 1;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            fraction.push(b[i] as char);
            i += 1;
        }
    }
    if b.get(i) == Some(&b'Z') {
        i += 1;
    } else if s[i..].starts_with("+00:00") || s[i..].starts_with("-00:00") {
        i += 6;
    } else {
        return None;
    }
    fraction.truncate(3);
    while fraction.len() < 3 {
        fraction.push('0');
    }
    Some((format!("{}:{seconds}.{fraction}Z", &s[..16]), i))
}

fn tokens(source: &str) -> Outcome<Vec<Token>> {
    let mut out = Vec::new();
    let bytes = source.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let rest = &source[i..];
        let c = bytes[i];
        if c.is_ascii_whitespace() {
            i += 1;
        } else if c == b'(' {
            out.push(Token::Open);
            i += 1;
        } else if c == b')' {
            out.push(Token::Close);
            i += 1;
        } else if c == b',' {
            out.push(Token::Comma);
            i += 1;
        } else if c == b'\'' {
            let mut text = String::new();
            let mut chars = rest[1..].char_indices();
            let mut end = None;
            while let Some((k, ch)) = chars.next() {
                if ch == '\'' {
                    if rest[1 + k + 1..].starts_with('\'') {
                        text.push('\'');
                        chars.next();
                    } else {
                        end = Some(1 + k + 1);
                        break;
                    }
                } else {
                    text.push(ch);
                }
            }
            let end = end.ok_or_else(|| Failure::syntax("Unterminated text in $filter"))?;
            out.push(Token::Text(text));
            i += end;
        } else if is_guid(rest.as_bytes()) {
            out.push(Token::Guid(rest[..36].to_ascii_lowercase()));
            i += 36;
        } else if let Some((value, length)) = date(rest) {
            out.push(Token::Date(value));
            i += length;
        } else if c.is_ascii_digit()
            || (c == b'-' && bytes.get(i + 1).is_some_and(u8::is_ascii_digit))
        {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j < bytes.len() && (bytes[j].is_ascii_alphabetic() || bytes[j] == b'.') {
                return Err(Failure::unsupported(
                    "Only integers, texts, Booleans, dates and identifiers are supported in $filter",
                ));
            }
            let value = source[i..j]
                .parse::<i64>()
                .map_err(|_| Failure::syntax("Integer out of range in $filter"))?;
            out.push(Token::Int(value));
            i = j;
        } else if c.is_ascii_alphabetic() || c == b'_' {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if bytes.get(j) == Some(&b'/') {
                return Err(Failure::unsupported(
                    "Paths and lambda operators are not supported in $filter",
                ));
            }
            // Typed literal prefixes (`guid'…'`) are names followed by a text.
            out.push(Token::Name(source[i..j].to_owned()));
            i = j;
        } else {
            return Err(Failure::syntax(format!(
                "Unexpected character '{}' in $filter",
                rest.chars().next().unwrap_or(' ')
            )));
        }
    }
    Ok(out)
}

/// The parser is recursive, so `$filter` is bounded in length and in
/// nesting (parentheses, `not`, `tolower`/`toupper`) before the stack is at risk.
const FILTER_LENGTH: usize = 2_000;
const FILTER_DEPTH: usize = 32;

struct Parser<'a> {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
    entity: &'a EntityType,
}
impl Parser<'_> {
    /// Runs `step` one nesting level deeper, refused past `FILTER_DEPTH`.
    fn nested<T>(&mut self, step: impl FnOnce(&mut Self) -> Outcome<T>) -> Outcome<T> {
        if self.depth >= FILTER_DEPTH {
            return Err(Failure::syntax("$filter is nested too deeply"));
        }
        self.depth += 1;
        let result = step(self);
        self.depth -= 1;
        result
    }
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }
    fn next(&mut self) -> Option<Token> {
        let token = self.tokens.get(self.at).cloned();
        self.at += 1;
        token
    }
    fn keyword(&mut self, word: &str) -> bool {
        if matches!(self.peek(), Some(Token::Name(w)) if w == word) {
            self.at += 1;
            true
        } else {
            false
        }
    }
    fn expect(&mut self, token: Token) -> Outcome<()> {
        if self.next() == Some(token.clone()) {
            Ok(())
        } else {
            Err(Failure::syntax(format!("Expected {token:?} in $filter")))
        }
    }
    fn or(&mut self) -> Outcome<Expr> {
        let mut left = self.and()?;
        while self.keyword("or") {
            left = Expr::Or(Box::new(left), Box::new(self.and()?));
        }
        Ok(left)
    }
    fn and(&mut self) -> Outcome<Expr> {
        let mut left = self.unary()?;
        while self.keyword("and") {
            left = Expr::And(Box::new(left), Box::new(self.unary()?));
        }
        Ok(left)
    }
    fn unary(&mut self) -> Outcome<Expr> {
        if self.keyword("not") {
            return Ok(Expr::Not(Box::new(self.nested(Self::unary)?)));
        }
        if self.peek() == Some(&Token::Open) {
            self.at += 1;
            let inner = self.nested(Self::or)?;
            self.expect(Token::Close)?;
            return Ok(inner);
        }
        if let Some(Token::Name(word)) = self.peek().cloned() {
            let test = match word.as_str() {
                "contains" => Some(TextTest::Contains),
                "startswith" => Some(TextTest::StartsWith),
                "endswith" => Some(TextTest::EndsWith),
                _ => None,
            };
            if let Some(test) = test {
                self.at += 1;
                self.expect(Token::Open)?;
                let left = self.operand()?;
                self.expect(Token::Comma)?;
                let right = self.operand()?;
                self.expect(Token::Close)?;
                self.text_operand(&left)?;
                self.text_operand(&right)?;
                return Ok(Expr::Text(test, left, right));
            }
        }
        let left = self.operand()?;
        let comparison = match self.peek() {
            Some(Token::Name(w)) => match w.as_str() {
                "eq" => Some(Comparison::Eq),
                "ne" => Some(Comparison::Ne),
                "gt" => Some(Comparison::Gt),
                "ge" => Some(Comparison::Ge),
                "lt" => Some(Comparison::Lt),
                "le" => Some(Comparison::Le),
                "has" | "in" | "add" | "sub" | "mul" | "div" | "divby" | "mod" => {
                    return Err(Failure::unsupported(format!(
                        "The operator '{w}' is not supported in $filter"
                    )));
                }
                _ => None,
            },
            _ => None,
        };
        let Some(comparison) = comparison else {
            if self.kind_of(&left) == Some(PropertyKind::Bool) {
                return Ok(Expr::Truth(left));
            }
            return Err(Failure::syntax("Expected a comparison in $filter"));
        };
        self.at += 1;
        let right = self.operand()?;
        self.comparable(&left, &right)?;
        Ok(Expr::Compare(comparison, left, right))
    }
    fn operand(&mut self) -> Outcome<Operand> {
        match self.next() {
            Some(Token::Text(t)) => Ok(Operand::Literal(Literal::Text(t))),
            Some(Token::Guid(g)) | Some(Token::Date(g)) => Ok(Operand::Literal(Literal::Text(g))),
            Some(Token::Int(n)) => Ok(Operand::Literal(Literal::Int(n))),
            Some(Token::Name(word)) => match word.as_str() {
                "null" => Ok(Operand::Literal(Literal::Null)),
                "true" => Ok(Operand::Literal(Literal::Bool(true))),
                "false" => Ok(Operand::Literal(Literal::Bool(false))),
                "tolower" | "toupper" => {
                    self.expect(Token::Open)?;
                    let inner = self.nested(Self::operand)?;
                    self.expect(Token::Close)?;
                    self.text_operand(&inner)?;
                    Ok(if word == "tolower" {
                        Operand::Lower(Box::new(inner))
                    } else {
                        Operand::Upper(Box::new(inner))
                    })
                }
                "guid" | "datetimeoffset" => match self.next() {
                    Some(Token::Text(t)) => {
                        let value = if word == "guid" && is_guid(t.as_bytes()) && t.len() == 36 {
                            t.to_ascii_lowercase()
                        } else if let Some((value, _)) = date(&t).filter(|(_, l)| *l == t.len()) {
                            value
                        } else {
                            return Err(Failure::syntax(format!("Invalid {word} literal")));
                        };
                        Ok(Operand::Literal(Literal::Text(value)))
                    }
                    _ => Err(Failure::syntax(format!("Invalid {word} literal"))),
                },
                _ if self.peek() == Some(&Token::Open) => Err(Failure::unsupported(format!(
                    "The function '{word}' is not supported in $filter"
                ))),
                _ => {
                    property(self.entity, &word)?;
                    Ok(Operand::Property(word))
                }
            },
            _ => Err(Failure::syntax("Expected a value in $filter")),
        }
    }
    fn kind_of(&self, operand: &Operand) -> Option<PropertyKind> {
        match operand {
            Operand::Property(name) => property(self.entity, name).ok().map(|p| p.kind),
            Operand::Literal(Literal::Bool(_)) => Some(PropertyKind::Bool),
            Operand::Literal(Literal::Int(_)) => Some(PropertyKind::Int),
            Operand::Literal(Literal::Text(_)) | Operand::Lower(_) | Operand::Upper(_) => {
                Some(PropertyKind::Text)
            }
            Operand::Literal(Literal::Null) => None,
        }
    }
    fn text_operand(&self, operand: &Operand) -> Outcome<()> {
        match self.kind_of(operand) {
            Some(PropertyKind::Text | PropertyKind::Guid | PropertyKind::Date) => Ok(()),
            _ => Err(Failure::syntax("Text functions take texts")),
        }
    }
    fn comparable(&self, left: &Operand, right: &Operand) -> Outcome<()> {
        let textual = |k| {
            matches!(
                k,
                PropertyKind::Text | PropertyKind::Guid | PropertyKind::Date
            )
        };
        match (self.kind_of(left), self.kind_of(right)) {
            (None, _) | (_, None) => Ok(()),
            (Some(a), Some(b)) if a == b || (textual(a) && textual(b)) => Ok(()),
            _ => Err(Failure::syntax("Incompatible types in $filter")),
        }
    }
}

fn filter(source: &str, entity: &EntityType) -> Outcome<Expr> {
    if source.len() > FILTER_LENGTH {
        return Err(Failure::syntax("$filter is too long"));
    }
    let mut parser = Parser {
        tokens: tokens(source)?,
        at: 0,
        depth: 0,
        entity,
    };
    if parser.tokens.is_empty() {
        return Err(Failure::syntax("$filter is empty"));
    }
    let expr = parser.or()?;
    if parser.at != parser.tokens.len() {
        return Err(Failure::syntax("Unexpected text at the end of $filter"));
    }
    Ok(expr)
}

// ---------------------------------------------------------------- evaluation

fn resolve(operand: &Operand, row: &Map<String, Value>) -> Value {
    match operand {
        Operand::Property(name) => row.get(name).cloned().unwrap_or(Value::Null),
        Operand::Literal(Literal::Null) => Value::Null,
        Operand::Literal(Literal::Bool(b)) => Value::Bool(*b),
        Operand::Literal(Literal::Int(n)) => Value::from(*n),
        Operand::Literal(Literal::Text(t)) => Value::String(t.clone()),
        Operand::Lower(inner) => match resolve(inner, row) {
            Value::String(s) => Value::String(s.to_lowercase()),
            other => other,
        },
        Operand::Upper(inner) => match resolve(inner, row) {
            Value::String(s) => Value::String(s.to_uppercase()),
            other => other,
        },
    }
}

/// Ordering of two values of one property; `null` sorts first, as OData requires.
pub(crate) fn order(a: &Value, b: &Value) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    match (a, b) {
        (Value::Null, Value::Null) => Ordering::Equal,
        (Value::Null, _) => Ordering::Less,
        (_, Value::Null) => Ordering::Greater,
        (Value::Number(x), Value::Number(y)) => x
            .as_i64()
            .unwrap_or_default()
            .cmp(&y.as_i64().unwrap_or_default()),
        (Value::Bool(x), Value::Bool(y)) => x.cmp(y),
        (Value::String(x), Value::String(y)) => x.cmp(y),
        _ => Ordering::Equal,
    }
}

pub(crate) fn matches(expr: &Expr, row: &Map<String, Value>) -> bool {
    match expr {
        Expr::Or(a, b) => matches(a, row) || matches(b, row),
        Expr::And(a, b) => matches(a, row) && matches(b, row),
        Expr::Not(a) => !matches(a, row),
        Expr::Truth(a) => resolve(a, row) == Value::Bool(true),
        Expr::Text(test, a, b) => match (resolve(a, row), resolve(b, row)) {
            (Value::String(a), Value::String(b)) => match test {
                TextTest::Contains => a.contains(&b),
                TextTest::StartsWith => a.starts_with(&b),
                TextTest::EndsWith => a.ends_with(&b),
            },
            _ => false,
        },
        Expr::Compare(comparison, a, b) => {
            let (a, b) = (resolve(a, row), resolve(b, row));
            match comparison {
                Comparison::Eq => a == b,
                Comparison::Ne => a != b,
                // Comparing with null is never true for an ordering operator.
                _ if a.is_null() || b.is_null() => false,
                Comparison::Gt => order(&a, &b).is_gt(),
                Comparison::Ge => order(&a, &b).is_ge(),
                Comparison::Lt => order(&a, &b).is_lt(),
                Comparison::Le => order(&a, &b).is_le(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::model::DIAGRAM;
    use super::{Expr, Literal, Map, Operand, Options, Outcome, Value, matches, parse};
    use serde_json::json;

    fn options(query: &[(&str, &str)]) -> Outcome<Options> {
        let pairs: Vec<(String, String)> = query
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        parse(&pairs, Some(&DIAGRAM))
    }
    fn row() -> Map<String, Value> {
        json!({"id":"9b2e3f4c-1d2e-4f00-8a00-000000000001","catalogId":"5f0c1e2d-3c4b-4a59-8f7e-6d5c4b3a2910","categoryId":null,"level":2,"status":"active","name":"Gérer les commandes","updatedAt":"2026-12-03T10:00:00.000Z","hierarchyNumber":"2.1"})
            .as_object()
            .cloned()
            .unwrap_or_default()
    }
    fn holds(filter: &str) -> bool {
        let parsed = options(&[("$filter", filter)]).unwrap_or_else(|e| panic!("{e:?}"));
        matches(
            parsed
                .filter
                .as_ref()
                .unwrap_or(&Expr::Truth(Operand::Literal(Literal::Bool(false)))),
            &row(),
        )
    }

    #[test]
    fn filter_supports_eq_and_on_feed_keys() {
        assert!(holds(
            "catalogId eq 5f0c1e2d-3c4b-4a59-8f7e-6d5c4b3a2910 and status eq 'active'"
        ));
        assert!(holds("catalogId eq 5F0C1E2D-3C4B-4A59-8F7E-6D5C4B3A2910"));
        assert!(holds(
            "catalogId eq guid'5f0c1e2d-3c4b-4a59-8f7e-6d5c4b3a2910'"
        ));
        assert!(holds("level eq 2 and categoryId eq null"));
        assert!(!holds("level eq 3"));
        assert!(holds(
            "(level eq 3 or level eq 2) and not (status eq 'draft')"
        ));
        assert!(holds("status ne 'draft'"));
        assert!(holds("level ge 2 and level lt 3"));
    }

    #[test]
    fn filter_supports_text_functions_and_quotes() {
        assert!(holds("contains(tolower(name),'commandes')"));
        assert!(holds("startswith(hierarchyNumber,'2.')"));
        assert!(!holds("endswith(name,'x')"));
        assert!(!holds("name eq 'it''s'"));
        assert!(holds(
            "updatedAt ge 2026-12-03T10:00:00Z and updatedAt lt 2026-12-03T10:00:00.001Z"
        ));
    }

    #[test]
    fn filter_refuses_unknown_properties_and_bad_syntax() {
        for (filter, status) in [
            ("owner eq 'x'", 400),
            ("level eq", 400),
            ("level eq 'two'", 400),
            ("name eq 'open", 400),
            ("level eq 2 extra", 400),
            ("level eq 2.5", 501),
            ("length(name) gt 3", 501),
            ("Children/any(c: c/level eq 3)", 501),
            ("level add 1 eq 3", 501),
            ("", 400),
        ] {
            let error = options(&[("$filter", filter)]).err();
            assert_eq!(error.map(|e| e.status), Some(status), "{filter}");
        }
    }

    #[test]
    fn filter_bounds_nesting_and_length_before_the_stack() {
        // 2,000 parentheses overflowed the worker's stack and stopped the
        // Core. The nesting is refused well before, and the length bounds and/or chains.
        let nested = |open: &str, close: &str, n: usize, inner: &str| {
            format!("{}{inner}{}", open.repeat(n), close.repeat(n))
        };
        assert!(holds(&nested("(", ")", 30, "level eq 2")));
        assert!(holds(&nested("not not ", "", 15, "level eq 2")));
        assert!(holds(&format!(
            "contains({},'commandes')",
            nested("tolower(", ")", 30, "name")
        )));
        for filter in [
            nested("(", ")", 33, "name eq 'a'"),
            nested("(", ")", 2_000, "name eq 'a'"),
            nested("not ", "", 33, "name eq 'a'"),
            format!("{} eq 'a'", nested("tolower(", ")", 33, "name")),
            "level eq 2 and ".repeat(200) + "level eq 2",
        ] {
            let error = options(&[("$filter", &filter)]).err();
            assert_eq!(error.map(|e| e.status), Some(400), "{}", &filter[..40]);
        }
        // A filter too long is refused before it is even read into tokens.
        let huge = nested("(", ")", 100_000, "name eq 'a'");
        assert_eq!(
            options(&[("$filter", &huge)]).err().map(|e| e.status),
            Some(400)
        );
    }

    #[test]
    fn options_parse_paging_selection_and_order() {
        let parsed = options(&[
            ("$select", "name, level"),
            ("$orderby", "level desc,name"),
            ("$top", "10"),
            ("$skip", "5"),
            ("$count", "true"),
            ("$expand", "Children"),
            ("$format", "application/json;odata.metadata=minimal"),
            ("custom", "ignored"),
        ]);
        let parsed = parsed.unwrap_or_else(|e| panic!("{e:?}"));
        assert_eq!(parsed.select, Some(vec!["name".into(), "level".into()]));
        assert_eq!(
            parsed.orderby,
            vec![("level".into(), true), ("name".into(), false)]
        );
        assert_eq!((parsed.top, parsed.skip, parsed.count), (Some(10), 5, true));
        assert_eq!(parsed.expand, vec!["Children".to_owned()]);
        for (name, value, status) in [
            ("$top", "-1", 400),
            ("$skip", "a", 400),
            ("$count", "yes", 400),
            ("$format", "xml", 406),
            ("$search", "x", 501),
            ("$expand", "Children($select=name)", 501),
            ("$expand", "Owner", 400),
            ("$orderby", "level sideways", 400),
            ("$select", "secret", 400),
            ("$unknown", "1", 400),
        ] {
            assert_eq!(
                options(&[(name, value)]).err().map(|e| e.status),
                Some(status),
                "{name}={value}"
            );
        }
        assert_eq!(
            options(&[("$top", "1"), ("$top", "2")])
                .err()
                .map(|e| e.status),
            Some(400)
        );
    }
}

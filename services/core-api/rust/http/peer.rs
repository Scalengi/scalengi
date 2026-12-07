//! Only an explicitly trusted TCP peer can supply one sanitized client address.
use crate::error::{Error, Result};
use axum::http::HeaderMap;
use std::net::IpAddr;

/// Budget identity of the client, set by the transport middleware.
#[derive(Clone)]
pub(super) struct ClientAddress(pub String);

/// One IPv6 subscriber owns a whole /64: counting single addresses would be no limit at all.
pub(super) fn bucket(address: IpAddr) -> String {
    match address.to_canonical() {
        IpAddr::V6(v6) => {
            let [a, b, c, d, ..] = v6.segments();
            format!("{a:x}:{b:x}:{c:x}:{d:x}::/64")
        }
        v4 => v4.to_string(),
    }
}

pub(super) fn client(peer: IpAddr, headers: &HeaderMap, trusted: &[IpAddr]) -> Result<IpAddr> {
    if !trusted.contains(&peer) {
        return Ok(peer);
    }
    let mut values = headers.get_all("x-forwarded-for").iter();
    let value = values.next().ok_or_else(Error::invalid)?;
    if values.next().is_some() {
        return Err(Error::invalid());
    }
    value
        .to_str()
        .ok()
        .and_then(|v| v.parse().ok())
        .ok_or_else(Error::invalid)
}

#[cfg(test)]
mod tests {
    use super::{bucket, client};
    use axum::http::HeaderMap;
    use std::net::{IpAddr, Ipv6Addr};
    #[test]
    fn budgets_group_an_ipv6_subscriber_and_unwrap_mapped_ipv4() {
        let first = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 2, 0, 0, 0, 1));
        let second = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 2, 9, 9, 9, 9));
        let other = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 1, 3, 0, 0, 0, 1));
        assert_eq!(bucket(first), bucket(second));
        assert_ne!(bucket(first), bucket(other));
        let mapped = IpAddr::V6(Ipv6Addr::new(0, 0, 0, 0, 0, 0xffff, 0xc000, 0x0204));
        assert_eq!(bucket(mapped), "192.0.2.4");
    }
    #[test]
    fn rejects_ambiguous_trusted_headers_and_ignores_forged_untrusted_headers()
    -> Result<(), axum::http::header::InvalidHeaderValue> {
        let proxy = IpAddr::from([10, 20, 0, 2]);
        let visitor = IpAddr::from([192, 0, 2, 4]);
        let mut headers = HeaderMap::new();
        assert!(client(proxy, &headers, &[proxy]).is_err());
        headers.insert("x-forwarded-for", "192.0.2.4".parse()?);
        assert_eq!(client(proxy, &headers, &[proxy]).ok(), Some(visitor));
        assert_eq!(client(proxy, &headers, &[]).ok(), Some(proxy));
        headers.insert("x-forwarded-for", "192.0.2.4, 10.20.0.3".parse()?);
        assert!(client(proxy, &headers, &[proxy]).is_err());
        headers.insert("x-forwarded-for", "192.0.2.4".parse()?);
        headers.append("x-forwarded-for", "192.0.2.5".parse()?);
        assert!(client(proxy, &headers, &[proxy]).is_err());
        Ok(())
    }
}

//! Server-side request forgery guard: only public unicast addresses, checked after DNS
//! resolution; the client then connects to exactly the addresses checked here.
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

/// Marker found in the error chain when a host resolves to a refused address.
#[derive(Debug)]
pub(super) struct Refused;
impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("address refused")
    }
}
impl std::error::Error for Refused {}

fn v4(ip: Ipv4Addr, local: bool) -> bool {
    let [a, b, c, _] = ip.octets();
    if ip.is_loopback() {
        return local;
    }
    !(ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || ip.is_documentation()
        || a == 0
        || (a == 100 && (64..128).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (18..20).contains(&b))
        || a >= 240)
}

fn v6(ip: Ipv6Addr, local: bool) -> bool {
    if ip.is_loopback() {
        return local;
    }
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return v4(mapped, local);
    }
    let s = ip.segments();
    !(ip.is_unspecified()
        || ip.is_multicast()
        || (s[0] & 0xfe00) == 0xfc00
        || (s[0] & 0xffc0) == 0xfe80
        || (s[0] & 0xffc0) == 0xfec0
        || (s[0] == 0x2001 && s[1] == 0x0db8)
        || (s[0] == 0x0064 && s[1] == 0xff9b)
        || s[..6].iter().all(|x| *x == 0))
}

/// `local` admits loopback only (local test recipes); private ranges stay refused.
pub(crate) fn permitted(ip: IpAddr, local: bool) -> bool {
    match ip {
        IpAddr::V4(ip) => v4(ip, local),
        IpAddr::V6(ip) => v6(ip, local),
    }
}

pub(super) struct Guard {
    pub local: bool,
}
impl Resolve for Guard {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        let local = self.local;
        Box::pin(async move {
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await?
                .take(16)
                .collect();
            if addrs.is_empty() || addrs.iter().any(|a| !permitted(a.ip(), local)) {
                return Err(Box::new(Refused) as Box<dyn std::error::Error + Send + Sync>);
            }
            Ok(Box::new(addrs.into_iter()) as Addrs)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::permitted;
    #[test]
    fn refuses_internal_ranges_and_admits_public_addresses() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "255.255.255.255",
            "224.0.0.1",
            "::1",
            "::",
            "fd00::1",
            "fe80::1",
            "::ffff:10.0.0.1",
            "::ffff:127.0.0.1",
            "64:ff9b::a00:1",
            "2001:db8::1",
        ] {
            assert!(
                !permitted(ip.parse().unwrap_or([0u8; 4].into()), false),
                "{ip}"
            );
        }
        for ip in ["93.184.216.34", "1.1.1.1", "2606:4700:4700::1111"] {
            assert!(
                permitted(ip.parse().unwrap_or([0u8; 4].into()), false),
                "{ip}"
            );
        }
        // Local recipes admit loopback, never private ranges.
        assert!(permitted(
            "127.0.0.1".parse().unwrap_or([0u8; 4].into()),
            true
        ));
        assert!(permitted("::1".parse().unwrap_or([0u8; 4].into()), true));
        assert!(!permitted(
            "10.0.0.1".parse().unwrap_or([127, 0, 0, 1].into()),
            true
        ));
        assert!(!permitted(
            "169.254.169.254".parse().unwrap_or([127, 0, 0, 1].into()),
            true
        ));
    }
}

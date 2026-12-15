//! Peers whose `X-Forwarded-For` is believed: fixed addresses, and the current addresses
//! of the proxies the operator names.
use std::{net::IpAddr, time::Duration};
use tokio::{sync::watch, task::JoinHandle};

const REFRESH: Duration = Duration::from_secs(5);
const STARTING: Duration = Duration::from_secs(1);

#[derive(Clone)]
pub struct TrustedProxies {
    fixed: Vec<IpAddr>,
    named: watch::Receiver<Vec<IpAddr>>,
}
impl TrustedProxies {
    pub fn fixed(fixed: Vec<IpAddr>) -> Self {
        Self {
            fixed,
            named: watch::channel(Vec::new()).1,
        }
    }
    /// Follows the names until shutdown: a container changes address when it is recreated.
    /// A name that no longer resolves is no longer trusted.
    pub fn follow(
        fixed: Vec<IpAddr>,
        names: Vec<String>,
        mut shutdown: watch::Receiver<bool>,
    ) -> (Self, Option<JoinHandle<()>>) {
        if names.is_empty() {
            return (Self::fixed(fixed), None);
        }
        let (sender, named) = watch::channel(Vec::new());
        let task = tokio::spawn(async move {
            loop {
                let mut found = Vec::new();
                for name in &names {
                    if let Ok(addresses) = tokio::net::lookup_host((name.as_str(), 0)).await {
                        found.extend(addresses.map(|address| address.ip()));
                    }
                }
                // The proxy starts after the Core: look again soon until it is there.
                let pause = if found.is_empty() { STARTING } else { REFRESH };
                sender.send_replace(found);
                tokio::select! {
                    _ = tokio::time::sleep(pause) => {}
                    _ = shutdown.changed() => return,
                }
            }
        });
        (Self { fixed, named }, Some(task))
    }
    pub fn current(&self) -> Vec<IpAddr> {
        let mut all = self.fixed.clone();
        all.extend(self.named.borrow().iter());
        all
    }
}

#[cfg(test)]
mod tests {
    use super::TrustedProxies;
    use std::{net::IpAddr, time::Duration};
    use tokio::sync::watch;
    #[tokio::test]
    async fn a_named_proxy_is_trusted_once_resolved_beside_the_fixed_ones() {
        let fixed = IpAddr::from([10, 20, 0, 2]);
        let (shutdown, receiver) = watch::channel(false);
        let (proxies, task) =
            TrustedProxies::follow(vec![fixed], vec!["localhost".into()], receiver);
        let mut named = proxies.named.clone();
        let resolved =
            tokio::time::timeout(Duration::from_secs(5), named.wait_for(|v| !v.is_empty())).await;
        assert!(matches!(resolved, Ok(Ok(_))));
        assert!(proxies.current().contains(&fixed));
        assert!(proxies.current().iter().any(IpAddr::is_loopback));
        shutdown.send_replace(true);
        if let Some(task) = task {
            assert!(task.await.is_ok());
        }
    }
}

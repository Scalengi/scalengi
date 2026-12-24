//! Process entry shared by the Core binary and the binaries composing extensions.
use crate::{composition::State, error::Result, extension::Extension, http};
use std::sync::Arc;

/// Security events and chain heads stay in the output whatever the level chosen for the
/// rest, unless `RUST_LOG` names their target.
fn security_filter(chosen: &str, default: &str) -> String {
    let filter = if chosen.trim().is_empty() {
        default
    } else {
        chosen
    };
    if filter.contains("scalengi_security") {
        filter.to_owned()
    } else {
        format!("{filter},scalengi_security=info")
    }
}

/// The filter of the output; one that cannot be read gives way to the default.
fn log_filter(chosen: &str, default: &str) -> tracing_subscriber::EnvFilter {
    tracing_subscriber::EnvFilter::try_new(security_filter(chosen, default))
        .unwrap_or_else(|_| security_filter("", default).into())
}

/// Logging, `--healthcheck`, `migrate` and `verify-audit`, shared by every binary. Returns
/// whether one of the commands was handled, in which case the process must not serve.
async fn prelude(
    extensions: &[Arc<dyn Extension>],
    log_targets: &[&str],
    default_port: &str,
) -> bool {
    let default_filter = std::iter::once("scalengi_core_api=info".to_owned())
        .chain(log_targets.iter().map(|target| format!("{target}=info")))
        .collect::<Vec<_>>()
        .join(",");
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(log_filter(
            &std::env::var("RUST_LOG").unwrap_or_default(),
            &default_filter,
        ))
        .with_target(false)
        .init();
    if std::env::args().any(|v| v == "--healthcheck") {
        let port = std::env::var("PORT").unwrap_or_else(|_| default_port.into());
        let result = async {
            let client = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(3))
                .build()?;
            client
                .get(format!("http://127.0.0.1:{port}/health/ready"))
                .send()
                .await?
                .error_for_status()?;
            Ok::<(), reqwest::Error>(())
        }
        .await;
        if result.is_err() {
            std::process::exit(1);
        }
        return true;
    }
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments
        .first()
        .is_some_and(|command| command == "migrate")
    {
        if let Err(message) = crate::infrastructure::migrations::run(extensions, &arguments).await {
            eprintln!("{message}");
            std::process::exit(1);
        }
        return true;
    }
    if arguments
        .first()
        .is_some_and(|command| command == "verify-audit")
    {
        if let Err(message) = crate::infrastructure::integrity::run(&arguments[1..]).await {
            eprintln!("{message}");
            std::process::exit(1);
        }
        return true;
    }
    false
}

/// `log_targets` adds the extension crates to the default log filter.
pub async fn main(extensions: Vec<Arc<dyn Extension>>, log_targets: &[&str]) {
    if prelude(&extensions, log_targets, "4000").await {
        return;
    }
    if let Err(error) = run(extensions).await {
        // Stable codes are safe to expose; upstream URLs, bindings and details are omitted.
        tracing::error!(code = error.code, "Core startup/runtime failed");
        std::process::exit(1);
    }
}

/// Entry of a standalone extension service, reached only by the Core gateway (ADR 0031).
pub async fn serve(extension: Arc<dyn Extension>, log_targets: &[&str]) {
    if prelude(std::slice::from_ref(&extension), log_targets, "4100").await {
        return;
    }
    if let Err(error) = run_service(extension).await {
        tracing::error!(code = error.code, "Extension startup/runtime failed");
        std::process::exit(1);
    }
}

async fn run_service(extension: Arc<dyn Extension>) -> Result<()> {
    let service = crate::composition::Service::from_environment(extension).await?;
    let listener = tokio::net::TcpListener::bind(service.bind_address())
        .await
        .map_err(|_| crate::error::Error::internal())?;
    let actual = listener
        .local_addr()
        .map_err(|_| crate::error::Error::internal())?
        .port();
    println!("SCALENGI_READY {actual}");
    tracing::info!(port = actual, "Extension service listening");
    let shutdown = service.shutdown.clone();
    axum::serve(listener, http::extension_service::router(service.clone()))
        .with_graceful_shutdown(async move {
            shutdown_signal().await;
            shutdown.send_replace(true);
        })
        .await
        .map_err(|_| crate::error::Error::internal())?;
    service.close().await;
    Ok(())
}

async fn run(extensions: Vec<Arc<dyn Extension>>) -> Result<()> {
    let state = State::with_extensions(extensions).await?;
    let listener = tokio::net::TcpListener::bind(state.bind_address())
        .await
        .map_err(|_| crate::error::Error::internal())?;
    let actual = listener
        .local_addr()
        .map_err(|_| crate::error::Error::internal())?
        .port();
    println!("SCALENGI_READY {actual}");
    tracing::info!(port = actual, "Rust Core API listening");
    let app = http::router(state.clone())?;
    let shutdown = state.shutdown.clone();
    serve_bounded(listener, app, HEADER_READ_TIMEOUT, async move {
        shutdown_signal().await;
        shutdown.send_replace(true);
    })
    .await;
    state.close().await;
    Ok(())
}

/// Most connections served at once; the next ones wait in the listen backlog.
const MAX_CONNECTIONS: usize = 2048;
/// A request head (or the next one on a kept-alive connection) must arrive within this
/// delay, so a silent or half-sent connection is closed.
const HEADER_READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);
/// Largest buffered request head.
const MAX_HEAD_BYTES: usize = 64 * 1024;

/// HTTP/1.1 server with explicit limits, which `axum::serve` does not expose. Each request
/// carries the peer address as `ConnectInfo`, like `into_make_service_with_connect_info`.
async fn serve_bounded(
    listener: tokio::net::TcpListener,
    app: axum::Router,
    header_read_timeout: std::time::Duration,
    signal: impl std::future::Future<Output = ()>,
) {
    use hyper_util::rt::{TokioIo, TokioTimer};
    let slots = Arc::new(tokio::sync::Semaphore::new(MAX_CONNECTIONS));
    let graceful = hyper_util::server::graceful::GracefulShutdown::new();
    let mut builder = hyper::server::conn::http1::Builder::new();
    builder
        .timer(TokioTimer::new())
        .header_read_timeout(header_read_timeout)
        .max_buf_size(MAX_HEAD_BYTES);
    tokio::pin!(signal);
    loop {
        let permit = tokio::select! {
            permit = slots.clone().acquire_owned() => match permit {
                Ok(permit) => permit,
                Err(_) => break,
            },
            () = &mut signal => break,
        };
        let (stream, peer) = tokio::select! {
            accepted = listener.accept() => match accepted {
                Ok(accepted) => accepted,
                // Out of descriptors or a reset before accept: retry after a short pause.
                Err(_) => {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    continue;
                }
            },
            () = &mut signal => break,
        };
        let _ = stream.set_nodelay(true);
        let service = hyper_util::service::TowerToHyperService::new(WithPeer {
            app: app.clone(),
            peer,
        });
        // No protocol upgrade: live collaboration uses plain streamed responses.
        let connection = builder.serve_connection(TokioIo::new(stream), service);
        let connection = graceful.watch(connection);
        tokio::spawn(async move {
            let _ = connection.await;
            drop(permit);
        });
    }
    drop(listener);
    // Lets the requests in flight finish, as axum's graceful shutdown did.
    graceful.shutdown().await;
}

/// The router with the peer address added to each request.
#[derive(Clone)]
struct WithPeer {
    app: axum::Router,
    peer: std::net::SocketAddr,
}

impl tower_service::Service<hyper::Request<hyper::body::Incoming>> for WithPeer {
    type Response = axum::response::Response;
    type Error = std::convert::Infallible;
    type Future =
        <axum::Router as tower_service::Service<hyper::Request<hyper::body::Incoming>>>::Future;
    fn poll_ready(
        &mut self,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::result::Result<(), Self::Error>> {
        tower_service::Service::<hyper::Request<hyper::body::Incoming>>::poll_ready(
            &mut self.app,
            cx,
        )
    }
    fn call(&mut self, mut request: hyper::Request<hyper::body::Incoming>) -> Self::Future {
        request
            .extensions_mut()
            .insert(axum::extract::ConnectInfo(self.peer));
        self.app.call(request)
    }
}

async fn shutdown_signal() {
    #[cfg(unix)]
    match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
        Ok(mut signal) => {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {},
                _ = signal.recv() => {},
            }
        }
        Err(_) => {
            let _ = tokio::signal::ctrl_c().await;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn security_events_are_kept_unless_the_operator_says_otherwise() {
        let filter = |chosen| super::security_filter(chosen, "scalengi_core_api=info");
        assert_eq!(filter("warn"), "warn,scalengi_security=info");
        assert_eq!(filter(""), "scalengi_core_api=info,scalengi_security=info");
        assert_eq!(
            filter("warn,scalengi_security=off"),
            "warn,scalengi_security=off"
        );
        let unreadable = super::log_filter("info,foo=notalevel", "scalengi_core_api=info");
        assert!(unreadable.to_string().contains("scalengi_security=info"));
    }

    type Outcome<T = ()> = std::result::Result<T, Box<dyn std::error::Error>>;

    async fn server() -> Outcome<(std::net::SocketAddr, tokio::sync::oneshot::Sender<()>)> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let app = axum::Router::new().route(
            "/",
            axum::routing::get(
                |axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<
                    std::net::SocketAddr,
                >| async move { peer.ip().to_string() },
            ),
        );
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        tokio::spawn(super::serve_bounded(
            listener,
            app,
            std::time::Duration::from_millis(300),
            async move {
                let _ = stopped.await;
            },
        ));
        Ok((address, stop))
    }

    async fn closed_within(stream: &mut tokio::net::TcpStream, limit: std::time::Duration) -> bool {
        let mut buffer = [0u8; 4096];
        let deadline = tokio::time::Instant::now() + limit;
        loop {
            match tokio::time::timeout_at(deadline, stream.read(&mut buffer)).await {
                Ok(Ok(0)) | Ok(Err(_)) => return true,
                Ok(Ok(_)) => continue,
                Err(_) => return false,
            }
        }
    }

    /// Silent, half-sent and idle kept-alive connections are closed.
    #[tokio::test]
    async fn silent_half_sent_and_idle_connections_are_closed() -> Outcome {
        let (address, _stop) = server().await?;
        let limit = std::time::Duration::from_secs(3);
        let mut silent = tokio::net::TcpStream::connect(address).await?;
        assert!(
            closed_within(&mut silent, limit).await,
            "silent connection kept"
        );
        let mut half = tokio::net::TcpStream::connect(address).await?;
        half.write_all(b"GET / HTTP/1.1\r\nHost: x\r\nX-Slow: ")
            .await?;
        assert!(closed_within(&mut half, limit).await, "half-sent head kept");
        let mut idle = tokio::net::TcpStream::connect(address).await?;
        idle.write_all(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n").await?;
        let mut answer = [0u8; 512];
        let read = idle.read(&mut answer).await?;
        let text = String::from_utf8_lossy(&answer[..read]);
        assert!(text.starts_with("HTTP/1.1 200"), "{text}");
        assert!(text.ends_with("127.0.0.1"), "peer address missing: {text}");
        assert!(
            closed_within(&mut idle, limit).await,
            "idle kept-alive connection kept"
        );
        Ok(())
    }
}

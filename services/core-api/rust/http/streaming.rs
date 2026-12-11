use crate::{
    composition::State,
    context::{EditorContext, Session},
    error::{Error, Result},
};
use axum::{
    http::HeaderMap,
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
};
use std::{convert::Infallible, time::Duration};
use tokio_stream::wrappers::ReceiverStream;

/// Live streams one account may hold at the same time. The process serves
/// 200 in all; a single account, even a reader on one session, used to take every one.
const PER_ACCOUNT: usize = 16;

static ACCOUNTS: super::share::Shares = super::share::Shares::new(PER_ACCOUNT);
pub async fn open(
    state: State,
    headers: HeaderMap,
    session: Session,
    room: EditorContext,
    mut after: u64,
) -> Result<Response> {
    if headers
        .get("origin")
        .is_some_and(|v| v.to_str().ok() != state.origin.as_deref())
        || headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) == Some("cross-site")
    {
        return Err(Error::new(403, "CSRF_REJECTED"));
    }
    let own = ACCOUNTS
        .take(session.user.id)
        .ok_or_else(|| Error::new(429, "COLLABORATION_CAPACITY"))?;
    let permit = state
        .streams
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::new(429, "COLLABORATION_CAPACITY"))?;
    let published_reading = headers
        .get("x-scalengi-reading")
        .is_some_and(|value| value.as_bytes() == b"published");
    let mut subscription = state.service()?.subscribe(room).await?;
    let initial = state
        .service()?
        .frame(&session, room, after, published_reading)
        .await?;
    let (sender, receiver) = tokio::sync::mpsc::channel(4);
    let mut response =
        Sse::new(ReceiverStream::<std::result::Result<Event, Infallible>>::new(receiver))
            .keep_alive(KeepAlive::new().interval(Duration::from_secs(2)))
            .into_response();
    response.headers_mut().insert(
        "x-accel-buffering",
        axum::http::HeaderValue::from_static("no"),
    );
    super::workspace::cookies(&mut response, &session)?;
    tokio::spawn(async move {
        let _permit = permit;
        let _own = own;
        let mut shutdown = state.shutdown.subscribe();
        let mut current = session;
        let mut validated = std::time::Instant::now();
        let mut frame = initial;
        let mut last_encoded = String::new();
        loop {
            if *shutdown.borrow() {
                break;
            }
            if let Some(last) = frame["commits"]
                .as_array()
                .and_then(|a| a.last())
                .and_then(|v| v["revision"].as_u64())
            {
                after = last;
            }
            let encoded = match serde_json::to_string(&frame) {
                Ok(v) if v.len() <= 2_000_000 => v,
                _ => break,
            };
            if encoded != last_encoded
                && !matches!(
                    tokio::time::timeout(
                        Duration::from_secs(2),
                        sender.send(Ok(Event::default().event("frame").data(encoded.clone())))
                    )
                    .await,
                    Ok(Ok(()))
                )
            {
                break;
            }
            last_encoded = encoded;
            tokio::select! {
                _ = subscription.changed() => {
                    tokio::select! { _ = sender.closed() => break, _ = shutdown.changed() => break, _ = tokio::time::sleep(Duration::from_millis(80)) => {} }
                },
                _ = sender.closed() => break,
                _ = shutdown.changed() => break,
                _ = tokio::time::sleep(Duration::from_secs(1)) => {}
            }
            let next = async {
                if validated.elapsed() >= Duration::from_secs(1) {
                    current = state
                        .identity
                        .as_ref()
                        .ok_or_else(Error::internal)?
                        .session(super::workspace::raw_cookie(&headers))
                        .await?;
                    validated = std::time::Instant::now();
                }
                let value = state
                    .service()?
                    .frame(&current, room, after, published_reading)
                    .await?;
                Result::<_>::Ok(value)
            }
            .await;
            match next {
                Ok(value) => frame = value,
                Err(e) => {
                    if [401, 403, 404].contains(&super::error::status(e.kind).as_u16()) {
                        let cleanup = match state.service() {
                            Ok(service) => service.release_owned_session(&current, room).await,
                            Err(error) => Err(error),
                        };
                        if cleanup.is_err() {
                            tracing::error!(
                                "Session cleanup failed; lease expiry remains authoritative"
                            );
                        }
                    }
                    let value =
                        serde_json::json!({"status":super::error::status(e.kind).as_u16(),"code":e.code}).to_string();
                    let _ = tokio::time::timeout(
                        Duration::from_secs(2),
                        sender.send(Ok(Event::default().event("failure").data(value))),
                    )
                    .await;
                    break;
                }
            }
        }
    });
    Ok(response)
}

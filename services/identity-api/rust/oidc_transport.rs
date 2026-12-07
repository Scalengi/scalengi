//! Bounded OIDC code-flow adapter. OAuth2 owns the exchange; AWS-LC owns cryptography.
//! Only RS256 is accepted (the previous verifier's default). No JWT-controlled key URLs.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use jsonwebtoken::{
    decode, decode_header,
    jwk::{AlgorithmParameters, JwkSet, KeyAlgorithm, KeyOperations, PublicKeyUse},
    Algorithm, DecodingKey, Validation,
};
use oauth2::{
    basic::{
        BasicErrorResponse, BasicRevocationErrorResponse, BasicTokenIntrospectionResponse,
        BasicTokenType,
    },
    reqwest, AuthType, AuthUrl, Client, ClientId, ClientSecret, EndpointNotSet, EndpointSet,
    ExtraTokenFields, HttpRequest, HttpResponse, RedirectUrl, StandardRevocableToken,
    StandardTokenResponse, TokenUrl,
};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::time::Duration;

use crate::{config::OidcConfig, security::constant_time_value_matches};

const MAX_RESPONSE_BYTES: usize = 256 * 1024;
const MAX_ID_TOKEN_BYTES: usize = 32 * 1024;

// Do not derive Debug: token exchanges carry credentials that must never reach logs.
#[derive(Clone, Deserialize, Serialize)]
pub struct IdTokenFields {
    pub id_token: Option<String>,
}
impl std::fmt::Debug for IdTokenFields {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("IdTokenFields([redacted])")
    }
}
impl ExtraTokenFields for IdTokenFields {}

pub type OidcClient = Client<
    BasicErrorResponse,
    StandardTokenResponse<IdTokenFields, BasicTokenType>,
    BasicTokenIntrospectionResponse,
    StandardRevocableToken,
    BasicRevocationErrorResponse,
    EndpointSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointNotSet,
    EndpointSet,
>;

#[derive(Clone)]
pub struct OidcTransport {
    pub client: OidcClient,
    pub http_client: reqwest::Client,
    issuer: String,
    client_id: String,
    jwks_uri: String,
}

impl<'c> oauth2::AsyncHttpClient<'c> for OidcTransport {
    type Error = std::io::Error;
    type Future = std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<HttpResponse, Self::Error>> + Send + 'c>,
    >;
    fn call(&'c self, request: HttpRequest) -> Self::Future {
        Box::pin(self.request(request))
    }
}

#[derive(Deserialize)]
struct Discovery {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
    id_token_signing_alg_values_supported: Vec<String>,
    response_types_supported: Vec<String>,
    token_endpoint_auth_methods_supported: Option<Vec<String>>,
}

#[derive(Clone, Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Many(Vec<String>),
}
impl Audience {
    fn values(&self) -> &[String] {
        match self {
            Self::One(value) => std::slice::from_ref(value),
            Self::Many(values) => values,
        }
    }
}

#[derive(Clone, Deserialize)]
pub struct IdClaims {
    pub sub: String,
    aud: Audience,
    iat: i64,
    nonce: String,
    azp: Option<String>,
    at_hash: Option<String>,
    pub email: Option<String>,
    pub email_verified: Option<bool>,
    pub name: Option<String>,
    pub preferred_username: Option<String>,
    tid: Option<String>,
}

impl OidcTransport {
    pub async fn discover(config: &OidcConfig) -> Result<Self, String> {
        let http_client = reqwest::ClientBuilder::new()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|_| "client HTTP OIDC indisponible")?;
        let issuer =
            reqwest::Url::parse(&config.issuer_url).map_err(|_| "émetteur OIDC invalide")?;
        if issuer.query().is_some() {
            return Err("émetteur OIDC avec query interdit".into());
        }
        let discovery_url = format!(
            "{}/.well-known/openid-configuration",
            config.issuer_url.trim_end_matches('/')
        );
        let metadata: Discovery = get_json(&http_client, &discovery_url).await?;
        if metadata.issuer != config.issuer_url {
            return Err("émetteur de découverte OIDC différent".into());
        }
        if !metadata
            .response_types_supported
            .iter()
            .any(|v| v == "code")
            || !metadata
                .id_token_signing_alg_values_supported
                .iter()
                .any(|v| v == "RS256")
        {
            return Err("le fournisseur OIDC doit supporter code et RS256".into());
        }
        for endpoint in [
            &metadata.authorization_endpoint,
            &metadata.token_endpoint,
            &metadata.jwks_uri,
        ] {
            super::oidc::validate_endpoint_url("endpoint OIDC", endpoint)?;
            // A remote provider cannot redirect server-side requests into local development endpoints.
            let url = reqwest::Url::parse(endpoint).map_err(|_| "endpoint OIDC invalide")?;
            if issuer.scheme() == "https" && url.scheme() != "https" {
                return Err("endpoint OIDC HTTPS requis".into());
            }
        }
        let methods = metadata.token_endpoint_auth_methods_supported.as_deref();
        let auth_type = if methods.is_none_or(|m| m.iter().any(|v| v == "client_secret_basic")) {
            AuthType::BasicAuth
        } else if methods.is_some_and(|m| m.iter().any(|v| v == "client_secret_post")) {
            AuthType::RequestBody
        } else {
            return Err("authentification du client OIDC non supportée".into());
        };
        // Validate initial key material; subsequent callbacks fetch current keys, allowing rotation.
        let _: JwkSet = get_json(&http_client, &metadata.jwks_uri).await?;
        Self::new(
            config,
            metadata.authorization_endpoint,
            metadata.token_endpoint,
            metadata.jwks_uri,
            http_client,
            auth_type,
        )
    }

    fn new(
        config: &OidcConfig,
        auth: String,
        token: String,
        jwks_uri: String,
        http_client: reqwest::Client,
        auth_type: AuthType,
    ) -> Result<Self, String> {
        let client = Client::new(ClientId::new(config.client_id.clone()))
            .set_client_secret(ClientSecret::new(config.client_secret.clone()))
            .set_auth_uri(AuthUrl::new(auth).map_err(|_| "authorization endpoint invalide")?)
            .set_token_uri(TokenUrl::new(token).map_err(|_| "token endpoint invalide")?)
            .set_redirect_uri(
                RedirectUrl::new(config.redirect_url.clone())
                    .map_err(|_| "redirect URI invalide")?,
            )
            .set_auth_type(auth_type);
        Ok(Self {
            client,
            http_client,
            issuer: config.issuer_url.clone(),
            client_id: config.client_id.clone(),
            jwks_uri,
        })
    }

    pub async fn request(&self, request: HttpRequest) -> Result<HttpResponse, std::io::Error> {
        let (parts, body) = request.into_parts();
        let response = self
            .http_client
            .request(parts.method, parts.uri.to_string())
            .headers(parts.headers)
            .body(body)
            .send()
            .await
            .map_err(|_| std::io::Error::other("OIDC transport failed"))?;
        let status = response.status();
        let headers = response.headers().clone();
        let body = bounded_body(response)
            .await
            .map_err(std::io::Error::other)?;
        let mut result = HttpResponse::new(body);
        *result.status_mut() = status;
        *result.headers_mut() = headers;
        Ok(result)
    }

    pub async fn verify(
        &self,
        token: &str,
        nonce: &str,
        access_token: &str,
    ) -> Result<IdClaims, String> {
        if token.len() > MAX_ID_TOKEN_BYTES {
            return Err("ID token trop volumineux".into());
        }
        let keys: JwkSet = get_json(&self.http_client, &self.jwks_uri).await?;
        verify_token(
            token,
            &keys,
            &self.issuer,
            &self.client_id,
            nonce,
            access_token,
        )
    }

    #[cfg(test)]
    pub fn for_test(config: &OidcConfig) -> Self {
        Self::new(
            config,
            "https://id.example.com/authorize".into(),
            "https://id.example.com/token".into(),
            "https://id.example.com/jwks".into(),
            reqwest::Client::new(),
            AuthType::BasicAuth,
        )
        .expect("test OIDC transport")
    }
}

async fn bounded_body(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|len| len > MAX_RESPONSE_BYTES as u64)
    {
        return Err("réponse OIDC trop volumineuse".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "lecture OIDC impossible")?
    {
        if bytes.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err("réponse OIDC trop volumineuse".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

async fn get_json<T: DeserializeOwned>(client: &reqwest::Client, url: &str) -> Result<T, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "requête OIDC impossible")?;
    if response.status() != reqwest::StatusCode::OK {
        return Err("réponse HTTP OIDC refusée".into());
    }
    serde_json::from_slice(&bounded_body(response).await?).map_err(|_| "JSON OIDC invalide".into())
}

fn verify_token(
    token: &str,
    keys: &JwkSet,
    issuer: &str,
    client_id: &str,
    nonce: &str,
    access_token: &str,
) -> Result<IdClaims, String> {
    let header = decode_header(token).map_err(|_| "en-tête JWT invalide")?;
    if header.alg != Algorithm::RS256 {
        return Err("seul RS256 est autorisé".into());
    }
    if header.typ.as_deref().is_some_and(|typ| {
        !matches!(
            typ.to_ascii_lowercase().as_str(),
            "jwt" | "application/jwt" | "jose" | "application/jose"
        )
    }) {
        return Err("type JOSE non autorisé pour une identité".into());
    }
    // Reject critical extensions: this adapter implements none. Never trust jku/x5u URLs.
    let raw_header = token.split('.').next().ok_or("en-tête JWT manquant")?;
    let raw_header: serde_json::Value = serde_json::from_slice(
        &URL_SAFE_NO_PAD
            .decode(raw_header)
            .map_err(|_| "en-tête JWT invalide")?,
    )
    .map_err(|_| "en-tête JWT invalide")?;
    if raw_header.get("crit").is_some() || raw_header.get("b64").is_some() {
        return Err("extension JOSE non supportée".into());
    }
    let mut candidates = keys.keys.iter().filter(|key| {
        matches!(key.algorithm, AlgorithmParameters::RSA(_))
            && header
                .kid
                .as_ref()
                .is_none_or(|kid| key.common.key_id.as_ref() == Some(kid))
            && key
                .common
                .key_algorithm
                .is_none_or(|alg| alg == KeyAlgorithm::RS256)
            && key
                .common
                .public_key_use
                .as_ref()
                .is_none_or(|usage| *usage == PublicKeyUse::Signature)
            && key
                .common
                .key_operations
                .as_ref()
                .is_none_or(|ops| ops.contains(&KeyOperations::Verify))
    });
    let key = candidates.next().ok_or("clé de signature inconnue")?;
    if candidates.next().is_some() {
        return Err("clé de signature ambiguë".into());
    }
    let mut validation = Validation::new(Algorithm::RS256);
    validation.set_issuer(&[issuer]);
    validation.set_audience(&[client_id]);
    validation.set_required_spec_claims(&["iss", "sub", "aud", "exp", "iat"]);
    validation.leeway = 30;
    validation.validate_nbf = true;
    let claims = decode::<IdClaims>(
        token,
        &DecodingKey::from_jwk(key).map_err(|_| "clé RSA invalide")?,
        &validation,
    )
    .map_err(|_| "signature ou claims OIDC invalides")?
    .claims;
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    if let Some(tenant) = super::oidc::entra_tenant(issuer) {
        if claims.tid.as_deref() != Some(tenant.as_str()) {
            return Err("tenant Microsoft Entra différent".into());
        }
    }
    if claims.sub.is_empty()
        || claims.iat > now + 30
        || !constant_time_value_matches(nonce, &claims.nonce)
    {
        return Err("subject, iat ou nonce OIDC invalide".into());
    }
    // Unknown additional audiences fail closed, matching the previous verifier; azp must be ours.
    if claims.aud.values().is_empty()
        || claims.aud.values().iter().any(|v| v != client_id)
        || claims.azp.as_deref().is_some_and(|v| v != client_id)
        || (claims.aud.values().len() > 1 && claims.azp.is_none())
    {
        return Err("audience ou azp OIDC invalide".into());
    }
    if let Some(expected) = &claims.at_hash {
        let digest = Sha256::digest(access_token.as_bytes());
        let actual = URL_SAFE_NO_PAD.encode(&digest[..digest.len() / 2]);
        if !constant_time_value_matches(expected, &actual) {
            return Err("at_hash OIDC invalide".into());
        }
    }
    Ok(claims)
}

#[cfg(test)]
#[path = "oidc_transport_tests.rs"]
mod tests;

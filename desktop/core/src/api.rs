//! Cloudy JSON API client for the sync engine (bearer device token, same endpoints as the mobile apps).

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use bytes::Bytes;
use futures::StreamExt;
use rand::Rng;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

use crate::error::{Error, Result};
use crate::throttle::{DOWNLOAD_LIMIT, UPLOAD_LIMIT};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNode {
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_dir: bool,
    #[serde(default)]
    pub size: u64,
    #[serde(default)]
    pub etag: String,
    #[serde(default)]
    pub mtime: String,
    #[serde(default)]
    pub parent_id: Option<i64>,
    /// SHA-256 of the content (servers from 1.16; null while the server is still computing it, absent for folders).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

/// What the last chunk of an upload answers: the whole node (servers from 1.16), or only its id.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Uploaded {
    pub id: i64,
    pub name: Option<String>,
    pub etag: Option<String>,
    pub mtime: Option<String>,
    pub size: Option<u64>,
    pub is_dir: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct BatchLimits {
    pub files: u64,
    pub bytes: u64,
}

/// The signed-in user. `id` is the username; `avatar` the profile picture's version (null: none).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Me {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub root_id: i64,
    #[serde(default)]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used: Option<f64>,
    #[serde(default)]
    pub quota_bytes: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upload_batch: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Login {
    pub token: String,
    pub user: Me,
}

/// One file of a batch upload, its bytes read already.
#[derive(Debug, Clone)]
pub struct BatchEntry {
    pub parent_id: i64,
    pub name: String,
    pub data: Bytes,
}

/// What became of one file of a batch: its node, or why the server refused it (that file alone).
#[derive(Debug, Clone)]
pub enum BatchResult {
    Node(RemoteNode),
    Refused { status: u16, error: String },
}

/// A folder and its items (`GET /api/nodes/:id`).
#[derive(Debug, Clone, Default, Deserialize)]
pub struct Listing {
    pub node: RemoteNode,
    #[serde(default)]
    pub children: Option<Vec<RemoteNode>>,
}

/// Server address as typed by the user → origin without trailing slash ("cloud.example.com" → https://…).
/// Plain http:// would send the password and the device token in the clear: only on the local network.
pub fn normalize_server(input: &str) -> Result<String> {
    let mut s = input.trim().trim_end_matches('/').to_string();
    let lower = s.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        s = format!("https://{s}");
    }
    let u = url::Url::parse(&s).map_err(|_| Error::Other("Invalid URL".into()))?;
    let host = u
        .host_str()
        .ok_or_else(|| Error::Other("Invalid URL".into()))?;
    if u.scheme() == "http" && !is_private_host(host) {
        return Err(Error::Other("HTTPS_REQUIRED".into()));
    }
    let host_port = match u.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.to_string(),
    };
    Ok(format!(
        "{}://{}{}",
        u.scheme(),
        host_port,
        u.path().trim_end_matches('/')
    ))
}

/// localhost, .local/.lan/.home.arpa names and private IPv4/IPv6 ranges (like the iPhone app's local-network rule).
pub fn is_private_host(host: &str) -> bool {
    let h = host.to_lowercase();
    let h = h.trim_start_matches('[').trim_end_matches(']');
    if h == "localhost" || h.ends_with(".local") || h.ends_with(".lan") || h.ends_with(".home.arpa")
    {
        return true;
    }
    let parts: Vec<&str> = h.split('.').collect();
    if parts.len() == 4
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    {
        let n: Vec<u64> = parts
            .iter()
            .map(|p| p.parse().unwrap_or(u64::MAX))
            .collect();
        let (a, b) = (n[0], n[1]);
        return a == 10
            || a == 127
            || (a == 192 && b == 168)
            || (a == 172 && (16..=31).contains(&b))
            || (a == 169 && b == 254)
            || (a == 100 && (64..=127).contains(&b));
    }
    // fc00::/7 and fe80::/10, as addresses: a name such as "fdrive.example.com" is not one.
    h.parse::<std::net::Ipv6Addr>().is_ok_and(|ip| {
        let first = ip.segments()[0];
        ip.is_loopback() || first & 0xfe00 == 0xfc00 || first & 0xffc0 == 0xfe80
    })
}

/// What a redirect becomes: an error that says so. It is never followed: a 307 or 308 would send the password on to
/// whatever address the answer names. Only the origin of that address is shown.
fn redirected(server: &str, res: &reqwest::Response) -> Error {
    let to = res
        .headers()
        .get("location")
        .and_then(|l| l.to_str().ok())
        .and_then(|l| res.url().join(l).ok())
        .map(|u| u.origin().ascii_serialization())
        .filter(|o| o.starts_with("http") && !server.starts_with(o.as_str()));
    let what = match to {
        Some(o) => format!("The server address sends Cloudy on to {o}"),
        None => "The server address sends Cloudy on to another page".to_string(),
    };
    Error::api(
        res.status().as_u16(),
        format!(
            "{what}. Cloudy does not follow it. Check the server address, or sign in to this Wi-Fi first."
        ),
    )
}

/// Worth sending a chunk again: no answer, a busy/failing server (not "storage full"), an offset mismatch or a chunk
/// still in progress.
fn retryable(e: &Error) -> bool {
    match e {
        Error::Network(_) => true,
        Error::Api {
            status,
            message,
            body,
        } => {
            (*status >= 500 && *status != 507)
                || *status == 429
                || (*status == 409
                    && (body.get("received").is_some_and(|v| v.is_number())
                        || message.to_lowercase().contains("in progress")))
        }
        _ => false,
    }
}

/// JSON calls and upload chunks give up after this long; downloads and live events after this long without data.
const JSON_TIMEOUT: Duration = Duration::from_secs(120);
const CHUNK_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const IDLE_TIMEOUT: Duration = Duration::from_secs(120);
/// The largest upload chunk, whatever the server asks for: a chunk is held in memory (servers ask for 8 MB).
const MAX_CHUNK: u64 = 64 * 1024 * 1024;
/// The server sends a ping every 25 s.
pub const EVENTS_IDLE: Duration = Duration::from_secs(90);

fn timed_out() -> Error {
    Error::Network("The server did not answer in time".into())
}

fn cancelled() -> Error {
    Error::Cancelled("Cancelled".into())
}

async fn sleep(d: Duration, cancel: Option<&CancellationToken>) -> Result<()> {
    match cancel {
        Some(c) => tokio::select! {
            _ = tokio::time::sleep(d) => Ok(()),
            _ = c.cancelled() => Err(cancelled()),
        },
        None => {
            tokio::time::sleep(d).await;
            Ok(())
        }
    }
}

/// `fut`, given up after `limit` or when `cancel` fires.
async fn bounded<T>(
    fut: impl Future<Output = Result<T>>,
    limit: Option<Duration>,
    cancel: Option<&CancellationToken>,
) -> Result<T> {
    let timed = async {
        match limit {
            Some(l) => tokio::time::timeout(l, fut)
                .await
                .unwrap_or_else(|_| Err(timed_out())),
            None => fut.await,
        }
    };
    match cancel {
        Some(c) => tokio::select! {
            r = timed => r,
            _ = c.cancelled() => Err(cancelled()),
        },
        None => timed.await,
    }
}

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;
pub type Progress = Arc<dyn Fn(u64) + Send + Sync>;

/// What a test hook does with one request (see [`Hooks::request`]).
#[derive(Debug, Clone)]
pub enum Fake {
    /// Send it as usual.
    Pass,
    /// Answer it here, without the server.
    Respond(u16, String),
    /// Send it, then act as if the answer was lost (a network error).
    LoseAnswer,
    /// Fail it as a network error without sending it.
    Fail,
}

pub type DownloadHook = Arc<
    dyn Fn(
            Arc<Api>,
            i64,
            std::path::PathBuf,
            Option<CancellationToken>,
            Option<Progress>,
        ) -> BoxFut<'static, Result<()>>
        + Send
        + Sync,
>;
pub type UploadHook = Arc<
    dyn Fn(
            Arc<Api>,
            i64,
            String,
            std::path::PathBuf,
            u64,
            Option<CancellationToken>,
            Option<Progress>,
        ) -> BoxFut<'static, Result<Uploaded>>
        + Send
        + Sync,
>;
pub type BatchHook = Arc<
    dyn Fn(
            Arc<Api>,
            Vec<BatchEntry>,
            Option<CancellationToken>,
        ) -> BoxFut<'static, Result<Vec<BatchResult>>>
        + Send
        + Sync,
>;
pub type NodeHook = Arc<dyn Fn(Arc<Api>, i64) -> BoxFut<'static, Result<Listing>> + Send + Sync>;
pub type TrashHook = Arc<dyn Fn(Arc<Api>, i64) -> BoxFut<'static, Result<()>> + Send + Sync>;
pub type LimitsHook =
    Arc<dyn Fn(Arc<Api>) -> BoxFut<'static, Result<Option<BatchLimits>>> + Send + Sync>;
pub type RequestHook = Arc<dyn Fn(&Method, &str) -> Fake + Send + Sync>;

/// Replacements for single API calls, for tests (the TypeScript tests replaced the methods on the object). A hook
/// gets the `Api` and may call the `*_direct` method to do the real thing.
#[derive(Default, Clone)]
pub struct Hooks {
    pub download: Option<DownloadHook>,
    pub upload: Option<UploadHook>,
    pub upload_batch: Option<BatchHook>,
    pub node: Option<NodeHook>,
    pub trash: Option<TrashHook>,
    pub batch_limits: Option<LimitsHook>,
    pub request: Option<RequestHook>,
}

enum Resp {
    Real(reqwest::Response),
    Fake(u16, Bytes),
}

impl Resp {
    fn status(&self) -> u16 {
        match self {
            Resp::Real(r) => r.status().as_u16(),
            Resp::Fake(s, _) => *s,
        }
    }
    async fn bytes(self) -> Result<Bytes> {
        match self {
            Resp::Real(r) => Ok(r.bytes().await?),
            Resp::Fake(_, b) => Ok(b),
        }
    }
    fn stream(self) -> futures::stream::BoxStream<'static, Result<Bytes>> {
        match self {
            Resp::Real(r) => r.bytes_stream().map(|c| c.map_err(Error::from)).boxed(),
            Resp::Fake(_, b) => futures::stream::once(async move { Ok(b) }).boxed(),
        }
    }
}

/// The bytes per upload request (every byte sent is read into memory first): what the server asks for, at most
/// `MAX_CHUNK` and never more than the file. A server that asks for none at all is refused.
fn chunk_len(asked: i64, size: u64) -> Result<usize> {
    match u64::try_from(asked) {
        Ok(n) if n > 0 => Ok(n.min(MAX_CHUNK).min(size.max(1)) as usize),
        _ => Err(Error::Other(
            "The server gave no usable chunk size for the upload".into(),
        )),
    }
}

pub const USER_AGENT: &str = "Cloudy Desktop";

pub struct Api {
    pub server: String,
    token: RwLock<String>,
    pub user_agent: String,
    client: reqwest::Client,
    /// The server's batch limits, asked at most every 10 minutes (a server updated while the app runs gains them).
    batch: Mutex<Option<(Option<BatchLimits>, Instant)>>,
    pub hooks: RwLock<Hooks>,
}

/// Redirects are never followed (see [`redirected`]); Cloudy's own API has none.
fn client(user_agent: &str) -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(user_agent.to_string())
        .connect_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("an HTTP client")
}

impl Api {
    pub fn new(server: &str, token: &str) -> Arc<Api> {
        Api::with_agent(server, token, USER_AGENT)
    }

    pub fn with_agent(server: &str, token: &str, user_agent: &str) -> Arc<Api> {
        Arc::new(Api {
            server: server.to_string(),
            token: RwLock::new(token.to_string()),
            user_agent: user_agent.to_string(),
            client: client(user_agent),
            batch: Mutex::new(None),
            hooks: RwLock::new(Hooks::default()),
        })
    }

    pub fn token(&self) -> String {
        self.token.read().unwrap().clone()
    }

    pub fn set_token(&self, t: &str) {
        *self.token.write().unwrap() = t.to_string();
    }

    fn hooks(&self) -> Hooks {
        self.hooks.read().unwrap().clone()
    }

    /// Exchanges a username and password (and 2FA code) for a device token.
    pub async fn login(
        server: &str,
        user: &str,
        password: &str,
        code: Option<&str>,
        device_name: &str,
    ) -> Result<Login> {
        let api = Api::new(server, "");
        let mut body = json!({ "user": user, "password": password, "deviceName": device_name });
        if let Some(c) = code {
            body["code"] = Value::from(c);
        }
        api.json(Method::POST, "/api/auth/token", Some(body), None)
            .await
    }

    /// Is a Cloudy server there? Its version (GET /status needs no sign-in). Fails when it does not answer like one.
    pub async fn server_version(
        server: &str,
        cancel: Option<&CancellationToken>,
    ) -> Result<String> {
        let c = client(USER_AGENT);
        let fut = async {
            let res = c
                .get(format!("{server}/status"))
                .send()
                .await
                .map_err(|_| Error::Other("NOT_CLOUDY".into()))?;
            if res.status().is_redirection() {
                return Err(redirected(server, &res));
            }
            let ok = res.status().is_success();
            let body: Option<Value> = res.json().await.ok();
            match body {
                Some(b) if ok && b.get("ok").and_then(Value::as_bool) == Some(true) => {
                    match b.get("version").and_then(Value::as_str) {
                        Some(v) => Ok(v.chars().take(32).collect()),
                        None => Err(Error::Other("NOT_CLOUDY".into())),
                    }
                }
                _ => Err(Error::Other("NOT_CLOUDY".into())),
            }
        };
        bounded(fut, Some(JSON_TIMEOUT), cancel).await
    }

    fn headers(&self, extra: &[(&str, String)]) -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert("x-cloudy-request", HeaderValue::from_static("1"));
        let t = self.token();
        if !t.is_empty()
            && let Ok(v) = HeaderValue::from_str(&format!("Bearer {t}"))
        {
            h.insert("authorization", v);
        }
        for (k, v) in extra {
            if let (Ok(k), Ok(v)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(v),
            ) {
                h.insert(k, v);
            }
        }
        h
    }

    /// Sends one request; an error status becomes `Error::Api` with the server's `{error}` text.
    async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Bytes>,
        headers: &[(&str, String)],
    ) -> Result<Resp> {
        let fake = self
            .hooks()
            .request
            .map(|h| h(&method, path))
            .unwrap_or(Fake::Pass);
        let res = match fake {
            Fake::Respond(status, text) => Resp::Fake(status, Bytes::from(text)),
            Fake::Fail => return Err(Error::Network("fetch failed".into())),
            Fake::Pass | Fake::LoseAnswer => {
                let mut rb = self
                    .client
                    .request(method, format!("{}{}", self.server, path))
                    .headers(self.headers(headers));
                if let Some(b) = body {
                    rb = rb.body(b);
                }
                let r = rb.send().await?;
                if matches!(fake, Fake::LoseAnswer) {
                    let _ = r.bytes().await;
                    return Err(Error::Network("fetch failed".into()));
                }
                if r.status().is_redirection() {
                    return Err(redirected(&self.server, &r));
                }
                Resp::Real(r)
            }
        };
        let status = res.status();
        if !(200..300).contains(&status) {
            let data: Value = res
                .bytes()
                .await
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .unwrap_or(json!({}));
            let msg = data
                .get("error")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            // Signed out, no access, gone: only Cloudy can say so. Without its own words something else answers at the
            // address (a Wi-Fi sign-in page, a router, a proxy), which is the same as no answer.
            if msg.is_none() && matches!(status, 401 | 403 | 404) {
                return Err(Error::Network(format!(
                    "Something other than Cloudy answers at the server address (HTTP {status}). Sign in to this Wi-Fi first, or check the server address."
                )));
            }
            return Err(Error::Api {
                status,
                message: msg.unwrap_or_else(|| format!("HTTP {status}")),
                body: data,
            });
        }
        Ok(res)
    }

    /// `request` + reading the JSON answer, given up after `limit` (a server or network that hangs must not stall a
    /// sync forever).
    async fn call<T: serde::de::DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Bytes>,
        headers: &[(&str, String)],
        cancel: Option<&CancellationToken>,
        limit: Duration,
    ) -> Result<T> {
        let fut = async {
            let res = self.request(method, path, body, headers).await?;
            let status = res.status();
            let bytes = res.bytes().await?;
            if status == StatusCode::NO_CONTENT.as_u16() || bytes.is_empty() {
                return Ok(serde_json::from_value(Value::Null)?);
            }
            serde_json::from_slice(&bytes)
                .map_err(|e| Error::Other(format!("Unexpected answer from the server: {e}")))
        };
        bounded(fut, Some(limit), cancel).await
    }

    pub async fn json<T: serde::de::DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        cancel: Option<&CancellationToken>,
    ) -> Result<T> {
        match body {
            Some(b) => {
                let bytes = Bytes::from(serde_json::to_vec(&b)?);
                self.call(
                    method,
                    path,
                    Some(bytes),
                    &[("content-type", "application/json".into())],
                    cancel,
                    JSON_TIMEOUT,
                )
                .await
            }
            None => {
                self.call(method, path, None, &[], cancel, JSON_TIMEOUT)
                    .await
            }
        }
    }

    pub async fn me(&self) -> Result<Me> {
        self.json(Method::GET, "/api/me", None, None).await
    }

    /// The server's batch limits, asked at most every 10 minutes.
    pub async fn batch_limits(
        self: &Arc<Self>,
        cancel: Option<&CancellationToken>,
    ) -> Result<Option<BatchLimits>> {
        if let Some(h) = self.hooks().batch_limits {
            return h(self.clone()).await;
        }
        self.batch_limits_direct(cancel).await
    }

    pub async fn batch_limits_direct(
        &self,
        cancel: Option<&CancellationToken>,
    ) -> Result<Option<BatchLimits>> {
        if let Some((limits, at)) = *self.batch.lock().unwrap()
            && at.elapsed() < Duration::from_secs(600)
        {
            return Ok(limits);
        }
        let me: Value = self
            .call(Method::GET, "/api/me", None, &[], cancel, JSON_TIMEOUT)
            .await?;
        let b = me.get("uploadBatch");
        let num = |k: &str| {
            b.and_then(|b| b.get(k))
                .and_then(Value::as_u64)
                .filter(|n| *n > 0 && *n < (1u64 << 53))
        };
        let limits = match (num("files"), num("bytes")) {
            (Some(files), Some(bytes)) => Some(BatchLimits { files, bytes }),
            _ => None,
        };
        *self.batch.lock().unwrap() = Some((limits, Instant::now()));
        Ok(limits)
    }

    /// Many small files in one request: a JSON manifest, a newline, then the files' bytes back to back. Each file is
    /// stored or refused on its own (results in the same order). A server without the route (404) is remembered as
    /// having no batches until the limits are asked again.
    pub async fn upload_batch(
        self: &Arc<Self>,
        entries: Vec<BatchEntry>,
        cancel: Option<CancellationToken>,
    ) -> Result<Vec<BatchResult>> {
        if let Some(h) = self.hooks().upload_batch {
            return h(self.clone(), entries, cancel).await;
        }
        self.upload_batch_direct(entries, cancel).await
    }

    pub async fn upload_batch_direct(
        &self,
        entries: Vec<BatchEntry>,
        cancel: Option<CancellationToken>,
    ) -> Result<Vec<BatchResult>> {
        let cancel = cancel.as_ref();
        // The batch's id: when an answer is lost on the way back, the same batch is sent again and a server that
        // stored it already answers with what it stored.
        let mut id = [0u8; 18];
        rand::rng().fill_bytes(&mut id);
        let batch = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(id);
        let files: Vec<Value> = entries
            .iter()
            .map(|e| json!({ "parentId": e.parent_id, "name": e.name, "size": e.data.len() }))
            .collect();
        let manifest = serde_json::to_string(&json!({ "batch": batch, "files": files }))?;
        let mut body = Vec::with_capacity(
            manifest.len() + 1 + entries.iter().map(|e| e.data.len()).sum::<usize>(),
        );
        body.extend_from_slice(manifest.as_bytes());
        body.push(b'\n');
        for e in &entries {
            body.extend_from_slice(&e.data);
        }
        let body = Bytes::from(body);
        let turn = UPLOAD_LIMIT
            .take_turn(body.len() as u64, cancel)
            .await
            .map_err(|_| cancelled())?;
        // Cancelled on the way: the rest of its turn goes back to the others.
        let give_back = || {
            if let Some(t) = &turn
                && cancel.is_some_and(|c| c.is_cancelled())
            {
                UPLOAD_LIMIT.give_back(t);
            }
        };
        let mut attempt = 0;
        loop {
            let r: Result<Value> = self
                .call(
                    Method::POST,
                    "/api/uploads/batch",
                    Some(body.clone()),
                    &[("content-type", "application/octet-stream".into())],
                    cancel,
                    CHUNK_TIMEOUT,
                )
                .await;
            let r = r.and_then(|v| {
                let list = v
                    .get("results")
                    .and_then(Value::as_array)
                    .filter(|a| a.len() == entries.len());
                let Some(list) = list else {
                    return Err(Error::api(502, "Unexpected answer to a batch upload"));
                };
                list.iter()
                    .map(|x| {
                        if let Some(n) = x.get("node") {
                            Ok(BatchResult::Node(serde_json::from_value(n.clone())?))
                        } else {
                            Ok(BatchResult::Refused {
                                status: x.get("status").and_then(Value::as_u64).unwrap_or(0) as u16,
                                error: x
                                    .get("error")
                                    .and_then(Value::as_str)
                                    .unwrap_or("Not stored")
                                    .to_string(),
                            })
                        }
                    })
                    .collect()
            });
            match r {
                Ok(v) => return Ok(v),
                Err(e) => {
                    if matches!(e.status(), Some(404 | 405)) {
                        *self.batch.lock().unwrap() = Some((None, Instant::now()));
                    }
                    if cancel.is_some_and(|c| c.is_cancelled()) || attempt >= 2 || !retryable(&e) {
                        give_back();
                        return Err(e);
                    }
                    if let Err(e) = sleep(Duration::from_millis(1000 << attempt), cancel).await {
                        give_back();
                        return Err(e);
                    }
                    attempt += 1;
                }
            }
        }
    }

    /// A profile picture's bytes (None: none); `version` is the user's `avatar`.
    pub async fn avatar(&self, user: &str, version: &str) -> Result<Option<Bytes>> {
        let enc = |s: &str| {
            url::form_urlencoded::byte_serialize(s.as_bytes())
                .collect::<String>()
                .replace('+', "%20")
        };
        let path = format!("/api/users/{}/avatar?v={}", enc(user), enc(version));
        let fut = async {
            match self.request(Method::GET, &path, None, &[]).await {
                Ok(res) => {
                    let data = res.bytes().await?;
                    Ok((data.len() <= 4 * 1024 * 1024).then_some(data))
                }
                Err(e) if e.status() == Some(404) => Ok(None),
                Err(e) => Err(e),
            }
        };
        bounded(fut, Some(JSON_TIMEOUT), None).await
    }

    /// Stores a JPEG as the signed-in user's profile picture; answers its version.
    pub async fn set_avatar(&self, jpeg: Vec<u8>) -> Result<Value> {
        self.call(
            Method::PUT,
            "/api/me/avatar",
            Some(Bytes::from(jpeg)),
            &[("content-type", "image/jpeg".into())],
            None,
            JSON_TIMEOUT,
        )
        .await
    }

    pub async fn remove_avatar(&self) -> Result<()> {
        let _: Value = self
            .json(Method::DELETE, "/api/me/avatar", None, None)
            .await?;
        Ok(())
    }

    pub async fn revoke(&self) -> Result<()> {
        let _: Value = self
            .json(Method::POST, "/api/auth/revoke", None, None)
            .await?;
        Ok(())
    }

    pub async fn node(self: &Arc<Self>, id: i64) -> Result<Listing> {
        if let Some(h) = self.hooks().node {
            return h(self.clone(), id).await;
        }
        self.node_direct(id).await
    }

    pub async fn node_direct(&self, id: i64) -> Result<Listing> {
        self.json(Method::GET, &format!("/api/nodes/{id}"), None, None)
            .await
    }

    pub async fn mkdir(&self, parent_id: i64, name: &str) -> Result<RemoteNode> {
        self.json(
            Method::POST,
            &format!("/api/nodes/{parent_id}/folders"),
            Some(json!({ "name": name })),
            None,
        )
        .await
    }

    pub async fn move_node(&self, id: i64, parent_id: i64, name: &str) -> Result<RemoteNode> {
        self.json(
            Method::PATCH,
            &format!("/api/nodes/{id}"),
            Some(json!({ "parentId": parent_id, "name": name })),
            None,
        )
        .await
    }

    pub async fn trash(self: &Arc<Self>, id: i64) -> Result<()> {
        if let Some(h) = self.hooks().trash {
            return h(self.clone(), id).await;
        }
        let _: Value = self
            .json(Method::DELETE, &format!("/api/nodes/{id}"), None, None)
            .await?;
        Ok(())
    }

    /// Streams a file to `dest`; a connection that stops sending data for `IDLE_TIMEOUT` fails instead of hanging, and
    /// so does one that sends more than `size`, the size the server announced.
    pub async fn download(
        self: &Arc<Self>,
        id: i64,
        dest: &Path,
        size: Option<u64>,
        cancel: Option<CancellationToken>,
        progress: Option<Progress>,
    ) -> Result<()> {
        if let Some(h) = self.hooks().download {
            return h(self.clone(), id, dest.to_path_buf(), cancel, progress).await;
        }
        self.fetch(id, dest, size, cancel, progress).await
    }

    pub async fn download_direct(
        &self,
        id: i64,
        dest: &Path,
        cancel: Option<CancellationToken>,
        progress: Option<Progress>,
    ) -> Result<()> {
        self.fetch(id, dest, None, cancel, progress).await
    }

    async fn fetch(
        &self,
        id: i64,
        dest: &Path,
        size: Option<u64>,
        cancel: Option<CancellationToken>,
        progress: Option<Progress>,
    ) -> Result<()> {
        let cancel = cancel.as_ref();
        let res = bounded(
            self.request(Method::GET, &format!("/api/nodes/{id}/download"), None, &[]),
            Some(IDLE_TIMEOUT),
            cancel,
        )
        .await?;
        let mut file = tokio::fs::File::create(dest).await?;
        let mut got = 0u64;
        if let Some(p) = &progress {
            p(0);
        }
        let mut stream = res.stream();
        loop {
            let next = bounded(
                async { Ok(stream.next().await) },
                Some(IDLE_TIMEOUT),
                cancel,
            )
            .await?;
            let Some(chunk) = next else { break };
            let chunk = chunk?;
            if size.is_some_and(|s| got + chunk.len() as u64 > s) {
                return Err(Error::Other(
                    "The server sent more than the size of the file. It is tried again.".into(),
                ));
            }
            // under a speed limit, the next bytes are read only when it is their turn (TCP then slows the server down)
            DOWNLOAD_LIMIT
                .take(chunk.len() as u64, cancel)
                .await
                .map_err(|_| cancelled())?;
            file.write_all(&chunk).await?;
            got += chunk.len() as u64;
            if let Some(p) = &progress {
                p(got);
            }
        }
        file.flush().await?;
        file.sync_all().await.ok();
        Ok(())
    }

    /// Chunked upload; replaces a file with the same name, keeping the old one as a version. A chunk that fails on the
    /// way (dropped connection, server restart) is retried a few times from the offset the server actually stored.
    pub async fn upload(
        self: &Arc<Self>,
        parent_id: i64,
        name: &str,
        file: &Path,
        size: u64,
        cancel: Option<CancellationToken>,
        progress: Option<Progress>,
    ) -> Result<Uploaded> {
        if let Some(h) = self.hooks().upload {
            return h(
                self.clone(),
                parent_id,
                name.to_string(),
                file.to_path_buf(),
                size,
                cancel,
                progress,
            )
            .await;
        }
        self.upload_direct(parent_id, name, file, size, cancel, progress)
            .await
    }

    pub async fn upload_direct(
        &self,
        parent_id: i64,
        name: &str,
        file: &Path,
        size: u64,
        cancel: Option<CancellationToken>,
        progress: Option<Progress>,
    ) -> Result<Uploaded> {
        let cancel = cancel.as_ref();
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Started {
            id: Value,
            chunk_size: i64,
        }
        let up: Started = self
            .json(
                Method::POST,
                "/api/uploads",
                Some(json!({ "parentId": parent_id, "name": name, "size": size })),
                cancel,
            )
            .await?;
        let up_id = match &up.id {
            Value::String(s) => s.clone(),
            v => v.to_string(),
        };
        if let Some(p) = &progress {
            p(0);
        }
        let r = self
            .send_chunks(&up_id, up.chunk_size, file, size, cancel, progress.as_ref())
            .await;
        if r.is_err() {
            // Best effort and short: the server also expires abandoned uploads after a day.
            let _: Result<Value> = self
                .call(
                    Method::DELETE,
                    &format!("/api/uploads/{up_id}"),
                    None,
                    &[],
                    None,
                    Duration::from_secs(10),
                )
                .await;
        }
        r
    }

    async fn send_chunks(
        &self,
        up_id: &str,
        chunk_size: i64,
        file: &Path,
        size: u64,
        cancel: Option<&CancellationToken>,
        progress: Option<&Progress>,
    ) -> Result<Uploaded> {
        let buf_len = chunk_len(chunk_size, size)?;
        let mut fh = tokio::fs::File::open(file).await?;
        let mut offset = 0u64;
        let mut best = 0u64; // the most the server ever had: only going past it is progress
        let mut failures = 0u32;
        let mut buf = vec![0u8; buf_len];
        #[derive(Deserialize)]
        struct Chunk {
            received: u64,
            done: bool,
            node: Option<Uploaded>,
        }
        loop {
            // under a speed limit: about a second's worth per request, so progress moves smoothly
            let want = (UPLOAD_LIMIT.piece(buf.len() as u64)).min(size - offset.min(size)) as usize;
            fh.seek(std::io::SeekFrom::Start(offset)).await?;
            let mut read = 0;
            while read < want {
                let n = fh.read(&mut buf[read..want]).await?;
                if n == 0 {
                    break;
                }
                read += n;
            }
            if read == 0 && offset < size {
                return Err(Error::Other("File got shorter while uploading".into()));
            }
            UPLOAD_LIMIT
                .take(read as u64, cancel)
                .await
                .map_err(|_| cancelled())?;
            let r: Result<Chunk> = self
                .call(
                    Method::PUT,
                    &format!("/api/uploads/{up_id}"),
                    Some(Bytes::copy_from_slice(&buf[..read])),
                    &[
                        ("upload-offset", offset.to_string()),
                        ("content-type", "application/octet-stream".into()),
                    ],
                    cancel,
                    CHUNK_TIMEOUT,
                )
                .await;
            match r {
                Ok(c) => {
                    if c.done {
                        if let Some(p) = progress {
                            p(c.received);
                        }
                        return c
                            .node
                            .ok_or_else(|| Error::api(502, "Unexpected answer to an upload"));
                    }
                    // It took the chunk but has no more than before (or more than there is): this would never end.
                    if c.received <= offset || c.received > size {
                        return Err(Error::Other(
                            "The upload made no progress: the server did not keep what was sent. It is tried again."
                                .into(),
                        ));
                    }
                    offset = c.received;
                    if offset > best {
                        best = offset;
                        failures = 0;
                    }
                    if let Some(p) = progress {
                        p(offset);
                    }
                }
                Err(e) => {
                    // The server may have stored none, part or all of the chunk: carry on from what it has (404: the
                    // upload is gone).
                    let mut err = e;
                    loop {
                        failures += 1;
                        if cancel.is_some_and(|c| c.is_cancelled())
                            || !retryable(&err)
                            || failures > 4
                        {
                            return Err(err);
                        }
                        sleep(Duration::from_millis(500 << failures), cancel).await?;
                        let st: Result<Value> = self
                            .json(Method::GET, &format!("/api/uploads/{up_id}"), None, cancel)
                            .await;
                        match st {
                            Ok(v) => {
                                offset =
                                    v.get("received").and_then(Value::as_u64).unwrap_or(offset);
                                break;
                            }
                            Err(e2) => err = e2,
                        }
                    }
                }
            }
        }
    }

    /// Server-Sent Events (`/api/events`): calls `on_change` for every change event until `cancel` fires or the
    /// stream ends. A stream that goes silent for `idle` is ended too, so the caller reconnects.
    pub async fn events(
        &self,
        on_change: impl Fn(),
        cancel: &CancellationToken,
        idle: Duration,
    ) -> Result<()> {
        let res = bounded(
            self.request(
                Method::GET,
                "/api/events",
                None,
                &[("accept", "text/event-stream".into())],
            ),
            Some(idle),
            Some(cancel),
        )
        .await?;
        let mut stream = res.stream();
        let mut buf: Vec<u8> = Vec::new();
        loop {
            let next = bounded(async { Ok(stream.next().await) }, Some(idle), Some(cancel)).await?;
            let Some(chunk) = next else { return Ok(()) };
            buf.extend_from_slice(&chunk?);
            while let Some(i) = buf.windows(2).position(|w| w == b"\n\n") {
                let block = String::from_utf8_lossy(&buf[..i]).to_string();
                buf.drain(..i + 2);
                if block.lines().any(|l| l == "event: change") {
                    on_change();
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_real_local_addresses_may_use_plain_http() {
        for h in [
            "localhost",
            "nas.local",
            "nas.lan",
            "nas.home.arpa",
            "10.0.0.1",
            "192.168.1.5",
            "172.16.0.1",
            "169.254.1.1",
            "100.64.0.1",
            "127.0.0.1",
            "::1",
            "[::1]",
            "fd00::1",
            "[fd00::1]",
            "fc00::1",
            "fe80::1",
            "febf::1",
        ] {
            assert!(is_private_host(h), "{h}");
        }
        for h in [
            "fdrive.example.com",
            "fc-bayern.example",
            "fd",
            "fe80.example.com",
            "fec0::1",
            "2001:db8::1",
            "[2001:db8::fd00]",
            "172.32.0.1",
            "8.8.8.8",
            "example.com",
        ] {
            assert!(!is_private_host(h), "{h}");
        }
        assert_eq!(
            normalize_server("http://[fd00::1]:8080").unwrap(),
            "http://[fd00::1]:8080"
        );
        assert_eq!(
            normalize_server("http://[fe80::1]/").unwrap(),
            "http://[fe80::1]"
        );
        for s in [
            "http://fdrive.example.com",
            "http://fc-bayern.example:8080",
            "http://[2001:db8::1]",
        ] {
            assert_eq!(
                normalize_server(s).unwrap_err().message(),
                "HTTPS_REQUIRED",
                "{s}"
            );
        }
    }

    #[test]
    fn a_chunk_is_never_empty_and_never_larger_than_the_limit_or_the_file() {
        let mb = 1024 * 1024;
        assert_eq!(chunk_len(8 * mb, 5 * 1024 * mb as u64).unwrap(), 8 << 20);
        assert_eq!(chunk_len(i64::MAX, u64::MAX).unwrap() as u64, MAX_CHUNK);
        assert_eq!(chunk_len(8 * mb, 5).unwrap(), 5);
        assert_eq!(chunk_len(8 * mb, 0).unwrap(), 1);
        assert!(chunk_len(0, 5).is_err());
        assert!(chunk_len(-1, 5).is_err());
    }

    /// Without this switch the app can end by itself at a connection, seen on Windows in virtual machines
    /// (aws/aws-lc-rs issue 1072). It is in `desktop/.cargo/config.toml`; without that file it would be lost silently.
    #[test]
    fn random_numbers_come_from_the_operating_system() {
        assert_eq!(option_env!("AWS_LC_SYS_NO_JITTER_ENTROPY"), Some("1"));
    }
}

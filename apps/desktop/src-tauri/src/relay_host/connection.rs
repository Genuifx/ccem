//! The host socket: one IO thread per configured relay. It owns the socket
//! and every per-connection E2EE channel, so sealing and opening happen in
//! exactly one place and both counters stay strictly ordered. RPCs run on
//! worker threads and hand plaintext responses back through `Outbound`.

use super::e2ee::{self, compute_host_proof, host_accept_hello, unb64, unb64_fixed, Hello, KeyPair, SecureChannel};
use super::pairing::PairingCheck;
use super::settings::websocket_url;
use super::notifier::{PushNotifier, SessionSnapshot};
use super::{subscriptions::Subscriptions, ConnectionState, RelayHostManager};
use crate::control_api::Principal;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, TryRecvError};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tungstenite::client::IntoClientRequest;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::protocol::CloseFrame;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Error as WsError, Message, WebSocket};

type Socket = WebSocket<MaybeTlsStream<TcpStream>>;

const READ_TIMEOUT: Duration = Duration::from_millis(50);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const PING_INTERVAL: Duration = Duration::from_secs(20);
const DEAD_PEER_TIMEOUT: Duration = Duration::from_secs(60);
const SUPERSEDED_BACKOFF: Duration = Duration::from_secs(60);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
const MAX_INBOUND_SEALED_CHARS: usize = 720 * 1024;

pub const CLOSE_PROTOCOL: u16 = 4400;
pub const CLOSE_BAD_CREDENTIALS: u16 = 4401;
pub const CLOSE_REVOKED: u16 = 4403;
pub const CLOSE_SUPERSEDED: u16 = 4409;

pub enum Outbound {
    Response { conn_id: String, message: Value },
    InviteCreate { reply: Sender<Result<(String, i64), String>> },
    Revoke { device_id: String },
}

enum Pending {
    Push,
    Invite(Sender<Result<(String, i64), String>>),
    Commit { conn_id: String, device_id: String, label: String, public_key: String },
    Revoke(String),
}

struct DeviceConn {
    device_id: String,
    kind: String,
    channel: Option<SecureChannel>,
    device_public_key: Option<String>,
    authed: bool,
    label: String,
}

/// Why a session with the relay ended, which decides the retry policy.
enum SessionEnd {
    Stopped,
    Retry(String),
    Superseded,
    Fatal(String),
}

pub fn run(manager: Arc<RelayHostManager>, app: AppHandle, stop: Arc<AtomicBool>, rx: Receiver<Outbound>, tx: Sender<Outbound>) {
    let mut attempt: u32 = 0;
    while !stop.load(Ordering::SeqCst) {
        let Some(settings) = manager.settings_snapshot() else { return };
        let (Some(origin), Some(token)) = (settings.relay_origin.clone(), settings.owner_token.clone()) else { return };
        manager.set_state(if attempt == 0 { ConnectionState::Connecting } else { ConnectionState::Reconnecting }, None);
        let end = match connect(&origin, &token, &settings.host_key, &settings.label, &settings.route) {
            Ok(socket) => {
                let mut session = Session::new(&manager, &app, &settings.host_key, &origin, &tx, socket);
                let end = session.run(&stop, &rx);
                if session.reached_online {
                    attempt = 0;
                }
                end
            }
            Err(end) => end,
        };
        let delay = match end {
            SessionEnd::Stopped => return,
            SessionEnd::Fatal(reason) => {
                manager.set_state(ConnectionState::Error, Some(reason));
                return;
            }
            SessionEnd::Superseded => {
                manager.set_state(ConnectionState::Superseded, Some("RELAY_SUPERSEDED".into()));
                SUPERSEDED_BACKOFF
            }
            SessionEnd::Retry(reason) => {
                attempt = attempt.saturating_add(1);
                manager.set_state(ConnectionState::Reconnecting, Some(reason));
                Duration::from_millis(500 * 2u64.saturating_pow(attempt.min(6))).min(MAX_BACKOFF)
            }
        };
        let deadline = Instant::now() + delay;
        while Instant::now() < deadline {
            if stop.load(Ordering::SeqCst) {
                return;
            }
            // Fail fast for UI requests while offline instead of hanging.
            while let Ok(outbound) = rx.try_recv() {
                if let Outbound::InviteCreate { reply } = outbound {
                    let _ = reply.send(Err("RELAY_OFFLINE".into()));
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn connect(origin: &str, token: &str, host_key: &KeyPair, label: &str, route: &super::route::RelayRoute) -> Result<Socket, SessionEnd> {
    let url = websocket_url(origin, "/v1/host");
    let mut request = url.as_str().into_client_request().map_err(|_| SessionEnd::Fatal("RELAY_URL_INVALID".into()))?;
    let headers = request.headers_mut();
    let header = |value: String| value.parse().map_err(|_| SessionEnd::Fatal("RELAY_HEADER_INVALID".into()));
    headers.insert("authorization", header(format!("Bearer {token}"))?);
    headers.insert("x-ccem-host-key", header(e2ee::b64(&host_key.public))?);
    headers.insert("x-ccem-host-label", header(urlencoding::encode(label).into_owned())?);
    headers.insert("x-ccem-relay-protocol", header("1".into())?);
    let result = if route.is_direct() {
        tungstenite::connect(request)
    } else {
        let stream = route.dial(origin, HANDSHAKE_TIMEOUT).map_err(|code| match code {
            "RELAY_PROXY_AUTH" => SessionEnd::Fatal(code.into()),
            _ => SessionEnd::Retry(code.into()),
        })?;
        tungstenite::client_tls(request, stream).map_err(|err| match err {
            tungstenite::HandshakeError::Failure(error) => error,
            tungstenite::HandshakeError::Interrupted(_) => WsError::Io(std::io::ErrorKind::TimedOut.into()),
        })
    };
    match result {
        Ok((socket, _)) => {
            set_read_timeout(&socket);
            Ok(socket)
        }
        Err(WsError::Http(response)) => match response.status().as_u16() {
            401 => Err(SessionEnd::Fatal("RELAY_BAD_TOKEN".into())),
            426 => Err(SessionEnd::Fatal("RELAY_PROTOCOL_MISMATCH".into())),
            404 => Err(SessionEnd::Fatal("RELAY_NOT_ENABLED".into())),
            status => Err(SessionEnd::Retry(format!("RELAY_HTTP_{status}"))),
        },
        Err(WsError::Tls(_)) => Err(SessionEnd::Retry("RELAY_TLS_ERROR".into())),
        Err(_) => Err(SessionEnd::Retry("RELAY_UNREACHABLE".into())),
    }
}

fn set_read_timeout(socket: &Socket) {
    let _ = match socket.get_ref() {
        MaybeTlsStream::Plain(stream) => stream.set_read_timeout(Some(READ_TIMEOUT)),
        MaybeTlsStream::NativeTls(stream) => stream.get_ref().set_read_timeout(Some(READ_TIMEOUT)),
        #[allow(unreachable_patterns)]
        _ => Ok(()),
    };
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

struct Session<'a> {
    manager: &'a Arc<RelayHostManager>,
    app: &'a AppHandle,
    host_key: &'a KeyPair,
    origin: &'a str,
    tx: &'a Sender<Outbound>,
    socket: Socket,
    conns: HashMap<String, DeviceConn>,
    pending: HashMap<String, Pending>,
    subscriptions: Subscriptions,
    notifier: PushNotifier,
    next_req: u64,
    last_received: Instant,
    last_ping: Instant,
    reached_online: bool,
}

impl<'a> Session<'a> {
    fn new(manager: &'a Arc<RelayHostManager>, app: &'a AppHandle, host_key: &'a KeyPair, origin: &'a str, tx: &'a Sender<Outbound>, socket: Socket) -> Self {
        Self {
            manager,
            app,
            host_key,
            origin,
            tx,
            socket,
            conns: HashMap::new(),
            pending: HashMap::new(),
            subscriptions: Subscriptions::default(),
            notifier: PushNotifier::default(),
            next_req: 1,
            last_received: Instant::now(),
            last_ping: Instant::now(),
            reached_online: false,
        }
    }

    fn send(&mut self, frame: Value) -> Result<(), SessionEnd> {
        self.socket
            .send(Message::Text(frame.to_string().into()))
            .map_err(|_| SessionEnd::Retry("RELAY_WRITE_FAILED".into()))
    }

    fn request(&mut self, mut frame: Value, pending: Pending) -> Result<(), SessionEnd> {
        let req_id = format!("h{}", self.next_req);
        self.next_req += 1;
        frame["reqId"] = json!(req_id);
        self.pending.insert(req_id, pending);
        self.send(frame)
    }

    fn sealed(&mut self, conn_id: &str, message: &Value) -> Result<(), SessionEnd> {
        let Some(conn) = self.conns.get_mut(conn_id) else { return Ok(()) };
        let Some(channel) = conn.channel.as_mut() else { return Ok(()) };
        match channel.seal(message) {
            Ok(d) => self.send(json!({ "t": "data", "connId": conn_id, "d": d })),
            Err(_) => self.close_conn(conn_id, CLOSE_PROTOCOL),
        }
    }

    fn close_conn(&mut self, conn_id: &str, code: u16) -> Result<(), SessionEnd> {
        self.conns.remove(conn_id);
        self.subscriptions.remove_conn(conn_id);
        self.publish_devices();
        self.send(json!({ "t": "close", "connId": conn_id, "code": code }))
    }

    fn publish_devices(&self) {
        let online = self
            .conns
            .values()
            .filter(|c| c.authed)
            .map(|c| c.device_id.clone())
            .collect::<Vec<_>>();
        self.manager.set_online_devices(online);
    }

    /// Ok(Some(text)) for a text frame, Ok(None) on timeout/other frames.
    fn read(&mut self) -> Result<Option<String>, SessionEnd> {
        match self.socket.read() {
            Ok(Message::Text(text)) => {
                self.last_received = Instant::now();
                Ok(Some(text.to_string()))
            }
            Ok(Message::Close(frame)) => Err(close_reason(frame)),
            Ok(_) => {
                self.last_received = Instant::now();
                Ok(None)
            }
            Err(WsError::Io(error)) if matches!(error.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => Ok(None),
            Err(WsError::ConnectionClosed) | Err(WsError::AlreadyClosed) => Err(SessionEnd::Retry("RELAY_CLOSED".into())),
            Err(_) => Err(SessionEnd::Retry("RELAY_READ_FAILED".into())),
        }
    }

    fn handshake(&mut self, stop: &AtomicBool) -> Result<(), SessionEnd> {
        let deadline = Instant::now() + HANDSHAKE_TIMEOUT;
        let mut proved = false;
        while Instant::now() < deadline {
            if stop.load(Ordering::SeqCst) {
                return Err(SessionEnd::Stopped);
            }
            let Some(text) = self.read()? else { continue };
            let frame: Value = serde_json::from_str(&text).map_err(|_| SessionEnd::Retry("RELAY_BAD_FRAME".into()))?;
            match frame["t"].as_str() {
                Some("challenge") if !proved => {
                    let relay_eph = unb64_fixed::<32>(frame["relayEph"].as_str().unwrap_or(""), "relayEph")
                        .map_err(|_| SessionEnd::Retry("RELAY_BAD_CHALLENGE".into()))?;
                    let nonce = unb64(frame["nonce"].as_str().unwrap_or("")).map_err(|_| SessionEnd::Retry("RELAY_BAD_CHALLENGE".into()))?;
                    let proof = compute_host_proof(self.host_key, &relay_eph, &nonce, self.origin)
                        .map_err(|_| SessionEnd::Retry("RELAY_BAD_CHALLENGE".into()))?;
                    self.send(json!({ "t": "proof", "proof": proof }))?;
                    proved = true;
                }
                Some("hello-ack") if proved => return Ok(()),
                _ => {}
            }
        }
        Err(SessionEnd::Retry("RELAY_HANDSHAKE_TIMEOUT".into()))
    }

    fn run(&mut self, stop: &AtomicBool, rx: &Receiver<Outbound>) -> SessionEnd {
        if let Err(end) = self.handshake(stop) {
            return end;
        }
        self.reached_online = true;
        self.manager.set_state(ConnectionState::Online, None);
        if let Err(end) = self.flush_revoke_outbox() {
            return end;
        }
        loop {
            if stop.load(Ordering::SeqCst) {
                let _ = self.socket.close(None);
                let _ = self.socket.flush();
                return SessionEnd::Stopped;
            }
            match self.read() {
                Ok(Some(text)) => {
                    if let Err(end) = self.on_frame(&text) {
                        return end;
                    }
                }
                Ok(None) => {}
                Err(end) => return end,
            }
            loop {
                match rx.try_recv() {
                    Ok(outbound) => {
                        if let Err(end) = self.on_outbound(outbound) {
                            return end;
                        }
                    }
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => return SessionEnd::Stopped,
                }
            }
            if let Err(end) = self.pump_subscriptions() {
                return end;
            }
            if let Err(end) = self.pump_push() {
                return end;
            }
            if self.last_received.elapsed() > DEAD_PEER_TIMEOUT {
                return SessionEnd::Retry("RELAY_TIMEOUT".into());
            }
            if self.last_ping.elapsed() > PING_INTERVAL {
                self.last_ping = Instant::now();
                if let Err(end) = self.send(json!({ "t": "ping" })) {
                    return end;
                }
            }
        }
    }

    fn flush_revoke_outbox(&mut self) -> Result<(), SessionEnd> {
        for device_id in self.manager.revoke_outbox() {
            self.request(json!({ "t": "device-revoke", "deviceId": device_id }), Pending::Revoke(device_id.clone()))?;
        }
        Ok(())
    }

    fn on_outbound(&mut self, outbound: Outbound) -> Result<(), SessionEnd> {
        match outbound {
            Outbound::Response { conn_id, message } => self.sealed(&conn_id, &message),
            Outbound::InviteCreate { reply } => self.request(json!({ "t": "invite-create" }), Pending::Invite(reply)),
            Outbound::Revoke { device_id } => {
                let conn_ids = self
                    .conns
                    .iter()
                    .filter(|(_, c)| c.device_id == device_id)
                    .map(|(id, _)| id.clone())
                    .collect::<Vec<_>>();
                for conn_id in conn_ids {
                    self.close_conn(&conn_id, CLOSE_REVOKED)?;
                }
                self.request(json!({ "t": "device-revoke", "deviceId": device_id }), Pending::Revoke(device_id))
            }
        }
    }

    fn on_frame(&mut self, text: &str) -> Result<(), SessionEnd> {
        let Ok(frame) = serde_json::from_str::<Value>(text) else { return Ok(()) };
        match frame["t"].as_str().unwrap_or("") {
            "open" => {
                let conn_id = frame["connId"].as_str().unwrap_or("").to_string();
                let device_id = frame["deviceId"].as_str().unwrap_or("").to_string();
                if conn_id.is_empty() || device_id.is_empty() {
                    return Ok(());
                }
                self.conns.insert(conn_id, DeviceConn {
                    device_id,
                    kind: frame["kind"].as_str().unwrap_or("").to_string(),
                    channel: None,
                    device_public_key: None,
                    authed: false,
                    label: String::new(),
                });
                Ok(())
            }
            "closed" => {
                if let Some(conn_id) = frame["connId"].as_str() {
                    self.conns.remove(conn_id);
                    self.subscriptions.remove_conn(conn_id);
                    self.publish_devices();
                }
                Ok(())
            }
            "data" => {
                let conn_id = frame["connId"].as_str().unwrap_or("").to_string();
                self.on_data(&conn_id, &frame["d"])
            }
            "invite-created" | "result" => self.on_result(&frame),
            "ping" => self.send(json!({ "t": "pong" })),
            _ => Ok(()),
        }
    }

    fn on_result(&mut self, frame: &Value) -> Result<(), SessionEnd> {
        let Some(pending) = frame["reqId"].as_str().and_then(|id| self.pending.remove(id)) else { return Ok(()) };
        let ok = frame["ok"].as_bool().unwrap_or(frame["t"] == "invite-created");
        match pending {
            Pending::Push => Ok(()),
            Pending::Invite(reply) => {
                let token = frame["token"].as_str().map(str::to_string);
                let expires = frame["expiresAt"].as_i64();
                let _ = reply.send(match (token, expires) {
                    (Some(token), Some(expires)) => Ok((token, expires)),
                    _ => Err("RELAY_INVITE_FAILED".into()),
                });
                Ok(())
            }
            Pending::Revoke(device_id) => {
                if ok {
                    self.manager.revoke_delivered(&device_id);
                }
                Ok(())
            }
            Pending::Commit { conn_id, device_id, label, public_key } => {
                if !ok {
                    return self.sealed(&conn_id, &json!({ "type": "auth-error", "code": "PAIR_COMMIT_FAILED" }));
                }
                if let Err(error) = self.manager.add_device(&device_id, &label, &public_key) {
                    eprintln!("[relay] failed to persist paired device: {error}");
                    return self.close_conn(&conn_id, CLOSE_PROTOCOL);
                }
                self.manager.clear_pairing();
                if let Some(conn) = self.conns.get_mut(&conn_id) {
                    conn.authed = true;
                    conn.label = label;
                }
                self.publish_devices();
                let ok = self.auth_ok();
                self.sealed(&conn_id, &ok)
            }
        }
    }

    fn auth_ok(&self) -> Value {
        json!({
            "type": "auth-ok",
            "hostLabel": self.manager.host_label(),
            "hostVersion": env!("CARGO_PKG_VERSION"),
            "capabilities": ["events.subscribe"],
        })
    }

    fn on_data(&mut self, conn_id: &str, d: &Value) -> Result<(), SessionEnd> {
        let Some(conn) = self.conns.get_mut(conn_id) else { return Ok(()) };
        if conn.channel.is_none() {
            let Ok(hello) = serde_json::from_value::<Hello>(d.clone()) else {
                return self.close_conn(conn_id, CLOSE_PROTOCOL);
            };
            let accepted = match host_accept_hello(self.host_key, &hello, KeyPair::generate(), e2ee::random_bytes::<32>()) {
                Ok(accepted) => accepted,
                Err(_) => return self.close_conn(conn_id, CLOSE_PROTOCOL),
            };
            conn.channel = Some(accepted.channel);
            conn.device_public_key = Some(e2ee::b64(&accepted.device_public_key));
            let ready = serde_json::to_value(&accepted.ready).unwrap_or(Value::Null);
            return self.send(json!({ "t": "data", "connId": conn_id, "d": ready }));
        }
        let sealed = d.as_str().unwrap_or("");
        if sealed.len() > MAX_INBOUND_SEALED_CHARS {
            return self.close_conn(conn_id, CLOSE_PROTOCOL);
        }
        let message = match conn.channel.as_mut().map(|channel| channel.open(sealed)) {
            Some(Ok(message)) => message,
            _ => return self.close_conn(conn_id, CLOSE_PROTOCOL),
        };
        if !conn.authed {
            return self.on_auth(conn_id, message);
        }
        let device_id = conn.device_id.clone();
        let label = conn.label.clone();
        if let Some(reply) = self.subscriptions.handle(conn_id, &message) {
            return self.sealed(conn_id, &reply);
        }
        let principal = Principal::MobileDevice { device_id, label, allow_yolo: self.manager.allow_yolo() };
        let manager = Arc::clone(self.manager);
        let app = self.app.clone();
        let tx = self.tx.clone();
        let conn_id = conn_id.to_string();
        std::thread::spawn(move || {
            if let Some(response) = super::rpc::handle_request(&app, &manager.idempotency, &principal, message) {
                let _ = tx.send(Outbound::Response { conn_id, message: response });
            }
        });
        Ok(())
    }

    fn on_auth(&mut self, conn_id: &str, message: Value) -> Result<(), SessionEnd> {
        let conn = self.conns.get(conn_id).expect("caller checked conn");
        let (device_id, kind, public_key) = (conn.device_id.clone(), conn.kind.clone(), conn.device_public_key.clone().unwrap_or_default());
        if message["type"] != "auth" {
            return self.close_conn(conn_id, CLOSE_PROTOCOL);
        }
        match (message["mode"].as_str(), kind.as_str()) {
            (Some("pair"), "invite") => {
                let code = message["pairingCode"].as_str().unwrap_or("");
                let label = message["label"].as_str().unwrap_or("").trim().chars().take(60).collect::<String>();
                match self.manager.check_pairing_code(code, now_ms()) {
                    PairingCheck::Ok => self.request(
                        json!({ "t": "pair-commit", "connId": conn_id, "deviceId": device_id }),
                        Pending::Commit {
                            conn_id: conn_id.to_string(),
                            device_id,
                            label: if label.is_empty() { "Device".into() } else { label },
                            public_key,
                        },
                    ),
                    other => {
                        let code = match other {
                            PairingCheck::Exhausted => "PAIRING_EXHAUSTED",
                            PairingCheck::NoOffer => "PAIRING_EXPIRED",
                            _ => "BAD_PAIRING_CODE",
                        };
                        self.sealed(conn_id, &json!({ "type": "auth-error", "code": code }))?;
                        self.close_conn(conn_id, CLOSE_BAD_CREDENTIALS)
                    }
                }
            }
            (Some("resume"), "resume") => {
                match self.manager.device_public_key(&device_id) {
                    Some(registered) if e2ee::constant_time_eq(&registered, &public_key) => {
                        self.manager.touch_device(&device_id);
                        let label = self.manager.device_label(&device_id).unwrap_or_default();
                        if let Some(conn) = self.conns.get_mut(conn_id) {
                            conn.authed = true;
                            conn.label = label;
                        }
                        self.publish_devices();
                        let ok = self.auth_ok();
                        self.sealed(conn_id, &ok)
                    }
                    _ => {
                        let revoked = self.manager.is_device_revoked(&device_id);
                        let code = if revoked { "DEVICE_REVOKED" } else { "UNKNOWN_DEVICE" };
                        self.sealed(conn_id, &json!({ "type": "auth-error", "code": code }))?;
                        self.close_conn(conn_id, if revoked { CLOSE_REVOKED } else { CLOSE_BAD_CREDENTIALS })
                    }
                }
            }
            _ => {
                self.sealed(conn_id, &json!({ "type": "auth-error", "code": "BAD_AUTH_MODE" }))?;
                self.close_conn(conn_id, CLOSE_BAD_CREDENTIALS)
            }
        }
    }

    /// Wake paired devices that are not connected right now when a session
    /// needs attention, completes or fails. Connected devices already see it.
    fn pump_push(&mut self) -> Result<(), SessionEnd> {
        let now = Instant::now();
        if !self.notifier.due(now) {
            return Ok(());
        }
        let Some(native) = self.manager.native_runtime() else { return Ok(()) };
        let snapshots = native
            .list_sessions()
            .into_iter()
            .filter(|s| s.is_active)
            .map(|s| SessionSnapshot {
                attention_kind: native.attention_summary(&s.runtime_id).ok().and_then(|a| a.attention_kind()),
                has_error: s.last_error.is_some(),
                status: s.status,
                runtime_id: s.runtime_id,
            })
            .collect();
        let categories = self.notifier.observe(snapshots, now);
        if categories.is_empty() {
            return Ok(());
        }
        let connected = self.conns.values().filter(|c| c.authed).map(|c| c.device_id.clone()).collect::<Vec<_>>();
        let targets = self
            .manager
            .active_device_ids()
            .into_iter()
            .filter(|id| !connected.contains(id))
            .collect::<Vec<_>>();
        if targets.is_empty() {
            return Ok(());
        }
        let host_label = self.manager.host_label();
        // One push per category per tick is enough to wake the phone.
        let mut seen = Vec::new();
        for category in categories {
            if seen.contains(&category) {
                continue;
            }
            seen.push(category);
            self.request(
                json!({ "t": "push", "deviceIds": targets, "category": category.as_str(), "hostLabel": host_label }),
                Pending::Push,
            )?;
        }
        Ok(())
    }

    fn pump_subscriptions(&mut self) -> Result<(), SessionEnd> {
        let Some(native) = self.manager.native_runtime() else { return Ok(()) };
        for (conn_id, notification) in self.subscriptions.poll(&native) {
            self.sealed(&conn_id, &notification)?;
        }
        Ok(())
    }
}

fn close_reason(frame: Option<CloseFrame>) -> SessionEnd {
    let code: u16 = frame.map(|f| u16::from(f.code)).unwrap_or(u16::from(CloseCode::Normal));
    match code {
        CLOSE_SUPERSEDED => SessionEnd::Superseded,
        CLOSE_BAD_CREDENTIALS => SessionEnd::Fatal("RELAY_PROOF_REJECTED".into()),
        other => SessionEnd::Retry(format!("RELAY_CLOSED_{other}")),
    }
}

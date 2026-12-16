//! Device ↔ desktop end-to-end encryption (relay protocol v1, plan §6.3).
//!
//! Mirrors `packages/relay-protocol/src/e2ee.js`; both sides are checked
//! against `packages/relay-protocol/test-vectors/e2ee-v1.json`.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};

pub const PROTOCOL_VERSION: u8 = 1;
pub const TRANSCRIPT_LABEL: &str = "ccem-relay-e2ee/v1";
pub const KEY_INFO: &str = "ccem/v1/keys";
pub const HOST_PROOF_LABEL: &str = "ccem-relay-host-proof/v1";
pub const NONCE_BYTES: usize = 32;

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn unb64(value: &str) -> Result<Vec<u8>, String> {
    URL_SAFE_NO_PAD
        .decode(value)
        .map_err(|_| "invalid base64url".to_string())
}

pub fn unb64_fixed<const N: usize>(value: &str, label: &str) -> Result<[u8; N], String> {
    let bytes = unb64(value)?;
    bytes
        .try_into()
        .map_err(|_| format!("{label} must be {N} bytes"))
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    rand::thread_rng().fill_bytes(&mut out);
    out
}

pub fn random_token(len: usize) -> String {
    let mut out = vec![0u8; len];
    rand::thread_rng().fill_bytes(&mut out);
    b64(&out)
}

/// Long-lived or ephemeral X25519 key pair.
#[derive(Clone)]
pub struct KeyPair {
    pub secret: StaticSecret,
    pub public: [u8; 32],
}

impl KeyPair {
    pub fn from_secret(secret: [u8; 32]) -> Self {
        let secret = StaticSecret::from(secret);
        let public = PublicKey::from(&secret).to_bytes();
        Self { secret, public }
    }

    pub fn generate() -> Self {
        Self::from_secret(random_bytes::<32>())
    }

    pub fn secret_bytes(&self) -> [u8; 32] {
        self.secret.to_bytes()
    }
}

/// hostId = base64url(sha256(HS.pub)[0..16]).
pub fn host_id_from_public_key(public: &[u8; 32]) -> String {
    let digest = Sha256::digest(public);
    b64(&digest[..16])
}

fn dh(secret: &StaticSecret, public: &[u8; 32]) -> Result<[u8; 32], String> {
    let shared = secret.diffie_hellman(&PublicKey::from(*public));
    if !shared.was_contributory() {
        return Err("E2EE_LOW_ORDER_POINT".to_string());
    }
    Ok(shared.to_bytes())
}

pub struct TranscriptInput<'a> {
    pub host_id: &'a str,
    pub host_static: &'a [u8; 32],
    pub device_static: &'a [u8; 32],
    pub device_ephemeral: &'a [u8; 32],
    pub host_ephemeral: &'a [u8; 32],
    pub device_nonce: &'a [u8; NONCE_BYTES],
    pub host_nonce: &'a [u8; NONCE_BYTES],
}

pub fn transcript_hash(input: &TranscriptInput<'_>) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(TRANSCRIPT_LABEL.as_bytes());
    hasher.update(input.host_id.as_bytes());
    hasher.update(input.host_static);
    hasher.update(input.device_static);
    hasher.update(input.device_ephemeral);
    hasher.update(input.host_ephemeral);
    hasher.update(input.device_nonce);
    hasher.update(input.host_nonce);
    hasher.finalize().into()
}

/// Returns (device→host key, host→device key).
pub fn derive_keys(dh1: &[u8; 32], dh2: &[u8; 32], dh3: &[u8; 32], th: &[u8; 32]) -> ([u8; 32], [u8; 32]) {
    let mut ikm = [0u8; 96];
    ikm[..32].copy_from_slice(dh1);
    ikm[32..64].copy_from_slice(dh2);
    ikm[64..].copy_from_slice(dh3);
    let hk = Hkdf::<Sha256>::new(Some(th), &ikm);
    let mut okm = [0u8; 64];
    hk.expand(KEY_INFO.as_bytes(), &mut okm)
        .expect("64 bytes is a valid HKDF-SHA256 length");
    let mut d2h = [0u8; 32];
    let mut h2d = [0u8; 32];
    d2h.copy_from_slice(&okm[..32]);
    h2d.copy_from_slice(&okm[32..]);
    (d2h, h2d)
}

fn counter_nonce(counter: u64) -> XNonce {
    let mut nonce = [0u8; 24];
    nonce[16..].copy_from_slice(&counter.to_be_bytes());
    XNonce::from(nonce)
}

/// One established channel. Counters are implicit and strictly sequential, so
/// any replay, reorder, drop or bit flip fails authentication and poisons the
/// channel (the transport is ordered; a gap can only mean tampering).
pub struct SecureChannel {
    th: [u8; 32],
    send: XChaCha20Poly1305,
    receive: XChaCha20Poly1305,
    send_counter: u64,
    receive_counter: u64,
    failed: bool,
}

impl SecureChannel {
    pub fn new(th: [u8; 32], send_key: [u8; 32], receive_key: [u8; 32]) -> Self {
        Self {
            th,
            send: XChaCha20Poly1305::new((&send_key).into()),
            receive: XChaCha20Poly1305::new((&receive_key).into()),
            send_counter: 0,
            receive_counter: 0,
            failed: false,
        }
    }

    pub fn transcript_hash(&self) -> &[u8; 32] {
        &self.th
    }

    pub fn seal_bytes(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, String> {
        if self.failed {
            return Err("E2EE_CHANNEL_FAILED".to_string());
        }
        let nonce = counter_nonce(self.send_counter);
        self.send_counter += 1;
        self.send
            .encrypt(&nonce, Payload { msg: plaintext, aad: &self.th })
            .map_err(|_| "E2EE_ENCRYPT_FAILED".to_string())
    }

    pub fn open_bytes(&mut self, ciphertext: &[u8]) -> Result<Vec<u8>, String> {
        if self.failed {
            return Err("E2EE_CHANNEL_FAILED".to_string());
        }
        let nonce = counter_nonce(self.receive_counter);
        match self.receive.decrypt(&nonce, Payload { msg: ciphertext, aad: &self.th }) {
            Ok(plaintext) => {
                self.receive_counter += 1;
                Ok(plaintext)
            }
            Err(_) => {
                self.failed = true;
                Err("E2EE_DECRYPT_FAILED".to_string())
            }
        }
    }

    pub fn seal(&mut self, message: &Value) -> Result<String, String> {
        let plaintext = serde_json::to_vec(message).map_err(|error| error.to_string())?;
        Ok(b64(&self.seal_bytes(&plaintext)?))
    }

    pub fn open(&mut self, sealed: &str) -> Result<Value, String> {
        let ciphertext = unb64(sealed).map_err(|_| {
            self.failed = true;
            "E2EE_DECRYPT_FAILED".to_string()
        })?;
        let plaintext = self.open_bytes(&ciphertext)?;
        serde_json::from_slice(&plaintext).map_err(|error| format!("E2EE_BAD_JSON: {error}"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Hello {
    pub t: String,
    pub v: u8,
    pub de: String,
    pub ds: String,
    pub n: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Ready {
    pub t: String,
    pub v: u8,
    pub he: String,
    pub n: String,
}

pub struct AcceptedHello {
    pub ready: Ready,
    pub device_public_key: [u8; 32],
    pub channel: SecureChannel,
}

/// Host side of the handshake: answer a device hello.
pub fn host_accept_hello(
    host_static: &KeyPair,
    hello: &Hello,
    host_ephemeral: KeyPair,
    host_nonce: [u8; NONCE_BYTES],
) -> Result<AcceptedHello, String> {
    if hello.t != "hello" || hello.v != PROTOCOL_VERSION {
        return Err("E2EE_BAD_HELLO".to_string());
    }
    let device_ephemeral = unb64_fixed::<32>(&hello.de, "de")?;
    let device_static = unb64_fixed::<32>(&hello.ds, "ds")?;
    let device_nonce = unb64_fixed::<NONCE_BYTES>(&hello.n, "n")?;
    let host_id = host_id_from_public_key(&host_static.public);
    let th = transcript_hash(&TranscriptInput {
        host_id: &host_id,
        host_static: &host_static.public,
        device_static: &device_static,
        device_ephemeral: &device_ephemeral,
        host_ephemeral: &host_ephemeral.public,
        device_nonce: &device_nonce,
        host_nonce: &host_nonce,
    });
    let dh1 = dh(&host_static.secret, &device_ephemeral)?;
    let dh2 = dh(&host_ephemeral.secret, &device_ephemeral)?;
    let dh3 = dh(&host_ephemeral.secret, &device_static)?;
    let (d2h, h2d) = derive_keys(&dh1, &dh2, &dh3, &th);
    Ok(AcceptedHello {
        ready: Ready {
            t: "ready".to_string(),
            v: PROTOCOL_VERSION,
            he: b64(&host_ephemeral.public),
            n: b64(&host_nonce),
        },
        device_public_key: device_static,
        channel: SecureChannel::new(th, h2d, d2h),
    })
}

/// HMAC-SHA256(X25519(HS, relayEph), label ‖ nonce ‖ relayOrigin).
pub fn compute_host_proof(
    host_static: &KeyPair,
    relay_ephemeral_public: &[u8; 32],
    nonce: &[u8],
    relay_origin: &str,
) -> Result<String, String> {
    let shared = dh(&host_static.secret, relay_ephemeral_public)?;
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&shared).map_err(|error| error.to_string())?;
    mac.update(HOST_PROOF_LABEL.as_bytes());
    mac.update(nonce);
    mac.update(relay_origin.as_bytes());
    Ok(b64(&mac.finalize().into_bytes()))
}

/// Constant-time string comparison for pairing codes.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> Value {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/relay-protocol/test-vectors/e2ee-v1.json"
        );
        serde_json::from_str(&std::fs::read_to_string(path).expect("read vectors")).expect("parse vectors")
    }

    fn key(v: &Value, name: &str) -> KeyPair {
        KeyPair::from_secret(unb64_fixed::<32>(v["inputs"][name].as_str().unwrap(), name).unwrap())
    }

    fn accept_vector_hello(v: &Value) -> AcceptedHello {
        let hello: Hello = serde_json::from_value(v["expected"]["hello"].clone()).unwrap();
        host_accept_hello(
            &key(v, "hostStaticSecret"),
            &hello,
            key(v, "hostEphemeralSecret"),
            unb64_fixed::<32>(v["inputs"]["hostNonce"].as_str().unwrap(), "n").unwrap(),
        )
        .expect("accept hello")
    }

    #[test]
    fn host_identity_and_proof_match_ts_vectors() {
        let v = vectors();
        let host = key(&v, "hostStaticSecret");
        let expected = &v["expected"];
        assert_eq!(b64(&host.public), expected["hostStaticPublic"].as_str().unwrap());
        assert_eq!(host_id_from_public_key(&host.public), expected["hostId"].as_str().unwrap());
        let relay = key(&v, "relayEphemeralSecret");
        assert_eq!(b64(&relay.public), expected["relayEphemeralPublic"].as_str().unwrap());
        let nonce = unb64(v["inputs"]["proofNonce"].as_str().unwrap()).unwrap();
        let proof = compute_host_proof(&host, &relay.public, &nonce, v["inputs"]["relayOrigin"].as_str().unwrap()).unwrap();
        assert_eq!(proof, expected["hostProof"].as_str().unwrap());
    }

    #[test]
    fn handshake_matches_ts_vectors_and_interoperates() {
        let v = vectors();
        let expected = &v["expected"];
        let mut accepted = accept_vector_hello(&v);
        let ready: Ready = serde_json::from_value(expected["ready"].clone()).unwrap();
        assert_eq!(accepted.ready, ready);
        assert_eq!(b64(accepted.channel.transcript_hash()), expected["transcriptHash"].as_str().unwrap());
        assert_eq!(
            b64(&accepted.device_public_key),
            expected["hello"]["ds"].as_str().unwrap()
        );
        // Device → host: decrypt the TS-sealed frames in order.
        for frame in expected["deviceToHost"].as_array().unwrap() {
            let opened = accepted.channel.open(frame["sealed"].as_str().unwrap()).unwrap();
            let plaintext: Value = serde_json::from_str(frame["plaintext"].as_str().unwrap()).unwrap();
            assert_eq!(opened, plaintext);
        }
        // Host → device: our sealing is byte-identical to the TS output.
        for frame in expected["hostToDevice"].as_array().unwrap() {
            let plaintext = frame["plaintext"].as_str().unwrap().as_bytes();
            let sealed = b64(&accepted.channel.seal_bytes(plaintext).unwrap());
            assert_eq!(sealed, frame["sealed"].as_str().unwrap());
        }
    }

    #[test]
    fn replay_tamper_and_skip_are_rejected() {
        let v = vectors();
        let frames = v["expected"]["deviceToHost"].as_array().unwrap().clone();
        let first = frames[0]["sealed"].as_str().unwrap().to_string();
        let second = frames[1]["sealed"].as_str().unwrap().to_string();

        let mut replay = accept_vector_hello(&v);
        replay.channel.open(&first).unwrap();
        assert_eq!(replay.channel.open(&first).unwrap_err(), "E2EE_DECRYPT_FAILED");
        assert_eq!(replay.channel.open(&second).unwrap_err(), "E2EE_CHANNEL_FAILED");

        let mut skip = accept_vector_hello(&v);
        assert_eq!(skip.channel.open(&second).unwrap_err(), "E2EE_DECRYPT_FAILED");

        let mut tamper = accept_vector_hello(&v);
        let mut bytes = unb64(&first).unwrap();
        bytes[2] ^= 0x01;
        assert_eq!(tamper.channel.open(&b64(&bytes)).unwrap_err(), "E2EE_DECRYPT_FAILED");
    }

    #[test]
    fn low_order_device_key_is_rejected() {
        let v = vectors();
        let mut hello: Hello = serde_json::from_value(v["expected"]["hello"].clone()).unwrap();
        hello.de = b64(&[0u8; 32]);
        let result = host_accept_hello(&key(&v, "hostStaticSecret"), &hello, KeyPair::generate(), [0u8; 32]);
        assert_eq!(result.err().as_deref(), Some("E2EE_LOW_ORDER_POINT"));
    }

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq("abc", "abc"));
        assert!(!constant_time_eq("abc", "abd"));
        assert!(!constant_time_eq("abc", "abcd"));
    }
}

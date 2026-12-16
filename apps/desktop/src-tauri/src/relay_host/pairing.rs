//! One active pairing offer at a time. The pairing code never leaves the
//! desktop except inside the QR link fragment, and is single-use.

use super::e2ee::{constant_time_eq, random_token};
use serde::Serialize;
use serde_json::json;

pub const MAX_PAIRING_FAILURES: u32 = 5;

#[derive(Debug, Clone)]
pub struct ActivePairing {
    pub invite_token: String,
    pub pairing_code: String,
    pub expires_at_ms: i64,
    pub link: String,
    pub failures: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingView {
    pub link: String,
    pub expires_at: i64,
}

pub enum PairingCheck {
    Ok,
    Mismatch,
    Exhausted,
    NoOffer,
}

impl ActivePairing {
    pub fn new(relay_origin: &str, host_id: &str, host_label: &str, host_public_key: &str, invite_token: String, expires_at_ms: i64) -> Self {
        let pairing_code = random_token(16);
        let offer = json!({
            "v": 1,
            "r": relay_origin,
            "h": host_id,
            "hl": host_label,
            "k": host_public_key,
            "i": invite_token,
            "c": pairing_code,
            "e": expires_at_ms,
        });
        let encoded = super::e2ee::b64(offer.to_string().as_bytes());
        Self {
            link: format!("{relay_origin}/app/#pair={encoded}"),
            invite_token,
            pairing_code,
            expires_at_ms,
            failures: 0,
        }
    }

    pub fn view(&self) -> PairingView {
        PairingView { link: self.link.clone(), expires_at: self.expires_at_ms }
    }

    pub fn expired(&self, now_ms: i64) -> bool {
        self.expires_at_ms <= now_ms
    }
}

/// Checks a submitted pairing code; failures are counted on the desktop
/// itself so a misbehaving relay cannot grant unlimited guesses.
pub fn check_code(slot: &mut Option<ActivePairing>, code: &str, now_ms: i64) -> PairingCheck {
    let Some(active) = slot.as_mut() else {
        return PairingCheck::NoOffer;
    };
    if active.expired(now_ms) {
        *slot = None;
        return PairingCheck::NoOffer;
    }
    if constant_time_eq(&active.pairing_code, code) {
        return PairingCheck::Ok;
    }
    active.failures += 1;
    if active.failures >= MAX_PAIRING_FAILURES {
        *slot = None;
        return PairingCheck::Exhausted;
    }
    PairingCheck::Mismatch
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_shape_and_single_offer_limits() {
        let pairing = ActivePairing::new("https://r.example.com", "HID", "Mac", "PK", "inv".into(), 10_000);
        assert!(pairing.link.starts_with("https://r.example.com/app/#pair="));
        assert!(!pairing.link.contains(&pairing.pairing_code), "code is inside the encoded fragment only");
        let code = pairing.pairing_code.clone();
        let mut slot = Some(pairing);
        assert!(matches!(check_code(&mut slot, &code, 1), PairingCheck::Ok));
        for _ in 0..(MAX_PAIRING_FAILURES - 1) {
            assert!(matches!(check_code(&mut slot, "nope", 1), PairingCheck::Mismatch));
        }
        assert!(matches!(check_code(&mut slot, "nope", 1), PairingCheck::Exhausted));
        assert!(slot.is_none());
        let mut expired = Some(ActivePairing::new("https://r", "H", "M", "K", "i".into(), 5));
        assert!(matches!(check_code(&mut expired, "x", 6), PairingCheck::NoOffer));
    }
}

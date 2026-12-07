//! Application secrets at rest: AES-256-GCM with a key from the environment.
//! A sealed value is `nonce (12 bytes) || ciphertext || tag (16 bytes)`; the associated
//! data binds it to its row, so a ciphertext copied elsewhere does not open.
use crate::error::{Error, Result};
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};

pub(crate) struct SecretBox {
    key: LessSafeKey,
}

fn base64(input: &str) -> Option<Vec<u8>> {
    let mut bits = 0u32;
    let mut count = 0;
    let mut out = Vec::new();
    let body = input.trim_end_matches('=');
    if input.len() - body.len() > 2 {
        return None;
    }
    for c in body.bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        bits = (bits << 6) | u32::from(value);
        count += 6;
        if count >= 8 {
            count -= 8;
            out.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    Some(out)
}

fn hex(input: &str) -> Option<Vec<u8>> {
    if !input.len().is_multiple_of(2) {
        return None;
    }
    (0..input.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(input.get(i..i + 2)?, 16).ok())
        .collect()
}

impl SecretBox {
    /// 32 bytes as 64 hexadecimal characters or standard base64.
    pub fn parse(value: &str) -> Result<Self> {
        let value = value.trim();
        let bytes = if value.len() == 64 {
            hex(value)
        } else {
            base64(value)
        }
        .filter(|bytes| bytes.len() == 32)
        .ok_or_else(Error::invalid)?;
        let key = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| Error::invalid())?;
        Ok(Self {
            key: LessSafeKey::new(key),
        })
    }
    pub fn seal(&self, associated: &[u8], plain: &[u8]) -> Result<Vec<u8>> {
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::fill(&mut nonce).map_err(|_| Error::internal())?;
        let mut data = plain.to_vec();
        self.key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(associated),
                &mut data,
            )
            .map_err(|_| Error::internal())?;
        let mut sealed = nonce.to_vec();
        sealed.extend(data);
        Ok(sealed)
    }
    pub fn open(&self, associated: &[u8], sealed: &[u8]) -> Result<Vec<u8>> {
        if sealed.len() < NONCE_LEN + 16 {
            return Err(Error::new(409, "ODATA_SECRET_UNREADABLE"));
        }
        let (nonce, data) = sealed.split_at(NONCE_LEN);
        let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| Error::internal())?;
        let mut data = data.to_vec();
        let plain = self
            .key
            .open_in_place(nonce, Aad::from(associated), &mut data)
            .map_err(|_| Error::new(409, "ODATA_SECRET_UNREADABLE"))?;
        Ok(plain.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::SecretBox;
    const KEY: &str = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    #[test]
    fn seals_and_opens_only_with_the_same_key_and_row() {
        let secrets = SecretBox::parse(KEY).unwrap_or_else(|_| panic!("key"));
        let sealed = secrets
            .seal(b"row-a", b"not-a-real-password")
            .unwrap_or_else(|_| panic!("seal"));
        assert_ne!(&sealed[12..sealed.len() - 16], b"not-a-real-password");
        assert_eq!(
            secrets.open(b"row-a", &sealed).ok().as_deref(),
            Some(&b"not-a-real-password"[..])
        );
        assert!(secrets.open(b"row-b", &sealed).is_err());
        // The same key written in base64 opens it; another key does not.
        let same = SecretBox::parse("ABEiM0RVZneImaq7zN3u/wARIjNEVWZ3iJmqu8zd7v8=")
            .unwrap_or_else(|_| panic!("base64 key"));
        assert!(same.open(b"row-a", &sealed).is_ok());
        let other =
            SecretBox::parse("ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100")
                .unwrap_or_else(|_| panic!("other key"));
        assert!(other.open(b"row-a", &sealed).is_err());
        // Two seals of the same value differ (random nonce).
        assert_ne!(
            secrets.seal(b"row-a", b"x").ok(),
            secrets.seal(b"row-a", b"x").ok()
        );
    }
    #[test]
    fn refuses_short_or_malformed_keys() {
        for key in [
            "",
            "abc",
            "zz112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
            "AAAA",
        ] {
            assert!(SecretBox::parse(key).is_err());
        }
    }
}

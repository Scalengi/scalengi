use super::*;

/// The code an authenticator application shows `offset` steps from now, from the secret on
/// screen. Also used by the HTTP tests.
pub fn code_now(shown: &str, offset: i64) -> String {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    code_at(&unbase32(shown), now / STEP_SECONDS + offset)
}

fn unbase32(text: &str) -> Vec<u8> {
    let mut bytes = Vec::new();
    let (mut bits, mut count) = (0u32, 0);
    for character in text.chars().filter(|character| *character != ' ') {
        let value = match character {
            'A'..='Z' => character as u32 - 'A' as u32,
            _ => character as u32 - '2' as u32 + 26,
        };
        bits = (bits << 5) | value;
        count += 5;
        if count >= 8 {
            count -= 8;
            bytes.push((bits >> count) as u8);
            bits &= (1 << count) - 1;
        }
    }
    bytes
}

#[test]
fn codes_match_the_reference_values_of_rfc_6238() {
    let secret = b"12345678901234567890";
    for (time, code) in [
        (59, "287082"),
        (1_111_111_109, "081804"),
        (1_111_111_111, "050471"),
        (1_234_567_890, "005924"),
        (2_000_000_000, "279037"),
        (20_000_000_000, "353130"),
    ] {
        assert_eq!(code_at(secret, time / STEP_SECONDS), code, "{time}");
    }
}

#[test]
fn a_code_works_once_and_only_around_its_time() {
    let (secret, now) = (b"12345678901234567890", 1_234_567_890);
    let step = now / STEP_SECONDS;
    for near in [-1, 0, 1] {
        let code = code_at(secret, step + near);
        assert_eq!(matching_step(secret, &code, now, 0), Some(step + near));
        assert_eq!(matching_step(secret, &code, now, step + near), None);
    }
    for far in [-2, 2] {
        assert_eq!(
            matching_step(secret, &code_at(secret, step + far), now, 0),
            None
        );
    }
}

#[test]
fn text_is_base_32_and_typed_codes_forgive_spaces_and_dashes() {
    assert_eq!(base32(b"foobar"), "MZXW6YTBOI");
    assert_eq!(base32(b"foob"), "MZXW6YQ");
    assert_eq!(unbase32("MZXW 6YTB OI"), b"foobar");
    assert_eq!(base32(&[255; SECRET_BYTES]).len(), 32);
    assert_eq!(base32(&[255; RECOVERY_BYTES]).len(), 16);
    assert_eq!(grouped("ABCDEFGHIJ", "-"), "ABCD-EFGH-IJ");
    assert_eq!(typed(" abcd-efgh ij"), "ABCDEFGHIJ");
    assert_eq!(typed("123 456"), "123456");
}

#[test]
fn every_fifth_refusal_locks_twice_as_long_up_to_a_day() {
    let locks: Vec<_> = (1..=45).filter_map(lock_minutes).collect();
    assert_eq!(locks, [15, 30, 60, 120, 240, 480, 960, 1440, 1440]);
    assert_eq!(lock_minutes(0), None);
    assert_eq!(lock_minutes(5_000), Some(1440));
}

#[test]
fn a_secret_opens_only_for_its_account_and_with_its_key() {
    let key = Key::parse(TEST_KEY).unwrap();
    let sealed = key.seal("ada", b"secret").unwrap();
    assert!(!sealed.windows(6).any(|bytes| bytes == b"secret"));
    assert_ne!(sealed, key.seal("ada", b"secret").unwrap());
    assert_eq!(key.open("ada", &sealed).unwrap(), b"secret");
    assert!(key.open("bob", &sealed).is_none());
    assert!(key.open("ada", &sealed[..10]).is_none());
    let other = Key::parse(&"ab".repeat(32)).unwrap();
    assert!(other.open("ada", &sealed).is_none());
    for bad in ["", "ab", &"zz".repeat(32), &"a".repeat(63)] {
        assert!(Key::parse(bad).is_none(), "{bad}");
    }
}

#[test]
fn the_address_names_the_instance_and_the_account() {
    assert_eq!(issuer(&["http://localhost:8080".into()]), "Scalengi");
    let issuer = issuer(&["https://scalengi.example.org".into()]);
    assert_eq!(issuer, "Scalengi scalengi.example.org");
    let uri = enrolment_uri(&issuer, "ada+a@example.com", "ABCD").unwrap();
    assert_eq!(
        uri,
        "otpauth://totp/Scalengi%20scalengi.example.org:ada%2Ba@example.com?secret=ABCD\
         &issuer=Scalengi%20scalengi.example.org&algorithm=SHA1&digits=6&period=30"
    );
    let qr = qr_code(&uri).unwrap();
    assert!(qr.size >= 21);
    // The corner of the first finder pattern.
    assert!(qr.path.starts_with("M0 0h1v1h-1z"));
}

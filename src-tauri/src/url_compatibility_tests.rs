//! 公開URL依存の更新を、製品の入力制限・保存・HTTP要求で検証する。
use super::*;
use crate::{machine_settings::MachineSettings, transcription_server};
use reqwest::Url;

#[test]
fn allowed_server_urls_survive_settings_save_and_reopen() {
    let root = std::env::temp_dir().join(crate::domain::id());
    let path = root.join("settings.json");
    let mut state = MachineSettings::load(path.clone(), root.join("asr"));
    for (asr, gateway) in [
        ("http://localhost:8769", "http://localhost:4318"),
        ("http://127.0.0.1:8769/", "http://127.0.0.1:4318/"),
        ("http://[::1]:8769", "http://[::1]:4318/gateway"),
        ("https://192.0.2.1:9443", "https://192.0.2.1:9443/gateway/"),
        (
            "https://server.example.test",
            "https://server.example.test/部門/%20",
        ),
        ("https://例え.テスト/", "https://例え.テスト/gateway"),
    ] {
        let mut settings = state.settings.clone();
        settings.asr_server_url = asr.into();
        settings.service_url = gateway.into();
        state.save(settings.clone()).unwrap();
        assert_eq!(
            MachineSettings::load(path.clone(), root.join("asr")).settings,
            settings
        );
        let parsed = transcription_server::parse_url(asr).unwrap();
        assert_eq!(parsed.join("/api/health").unwrap().path(), "/api/health");
    }
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn rejected_server_urls_do_not_overwrite_saved_settings() {
    let root = std::env::temp_dir().join(crate::domain::id());
    let path = root.join("settings.json");
    let mut state = MachineSettings::load(path.clone(), root.join("asr"));
    state.save(state.settings.clone()).unwrap();
    let before = std::fs::read(&path).unwrap();
    let mut credential_url = Url::parse("http://example.test").unwrap();
    credential_url.set_username("user").unwrap();
    credential_url.set_password(Some("fixture")).unwrap();
    for value in [
        "file://host/C:/foo",
        "ftp://example.test",
        "ws://example.test",
        "tauri://localhost/",
        "scriptsync-audio://localhost/fixture",
        "blob:https://example.test",
        "blob:blob:https://example.test",
        credential_url.as_str(),
        "https://example.test?token=fixture",
        "https://example.test#fixture",
    ] {
        assert!(validate_url(value).is_err(), "{value}");
        assert!(transcription_server::parse_url(value).is_err(), "{value}");
        let mut settings = state.settings.clone();
        settings.service_url = value.into();
        assert!(state.save(settings).is_err(), "{value}");
        let mut settings = state.settings.clone();
        settings.asr_server_url = value.into();
        assert!(state.save(settings).is_err(), "{value}");
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }
    assert!(transcription_server::parse_url("https://example.test/path").is_err());
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn nested_blob_origin_is_opaque_on_a_normal_windows_thread_stack() {
    // RUSTSEC-2026-0592。修正版のみで実行し、再帰によるプロセス停止を検出する。
    std::thread::Builder::new()
        .stack_size(2 * 1024 * 1024)
        .spawn(|| {
            let nested = format!("{}https://example.test/", "blob:".repeat(10_000));
            assert!(!Url::parse(&nested).unwrap().origin().is_tuple());
            assert!(validate_url(&nested).is_err());
            assert!(transcription_server::parse_url(&nested).is_err());
            for value in [
                "blob:ftp://example.test",
                "blob:ws://example.test",
                "blob:wss://example.test",
            ] {
                assert!(!Url::parse(value).unwrap().origin().is_tuple());
            }
            assert_eq!(
                Url::parse("blob:https://example.test/a")
                    .unwrap()
                    .origin()
                    .ascii_serialization(),
                "https://example.test"
            );
            assert_eq!(
                Url::parse("http://localhost:4318/path")
                    .unwrap()
                    .origin()
                    .ascii_serialization(),
                "http://localhost:4318"
            );
        })
        .unwrap()
        .join()
        .unwrap();
}

#[test]
fn gateway_keeps_configured_path_and_encoded_segments_in_http_requests() {
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
    };
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        for expected in [
            "/gateway/v1/text-improve",
            "/%E9%83%A8%E9%96%80/%20/v1/text-improve",
            "/gateway%5Epath/v1/text-improve",
            "/gateway%5Epath/v1/text-improve",
        ] {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut reader = BufReader::new(&mut stream);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert_eq!(line.trim_end(), format!("GET {expected} HTTP/1.1"));
            let mut authorized = false;
            loop {
                line.clear();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                authorized |= line
                    .trim()
                    .eq_ignore_ascii_case("authorization: Bearer synthetic-url-token");
            }
            assert!(authorized);
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            )
            .unwrap();
        }
    });
    for suffix in ["/gateway/", "/部門/%20", "/gateway^path", "/gateway%5Epath"] {
        let settings = Settings {
            service_url: format!("http://{address}{suffix}"),
            ..Settings::default()
        };
        assert_eq!(
            request_authenticated(&settings, "/v1/text-improve", None, "synthetic-url-token")
                .unwrap(),
            b"{}"
        );
    }
    server.join().unwrap();
}

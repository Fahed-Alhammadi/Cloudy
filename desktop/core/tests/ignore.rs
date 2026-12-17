//! Ignore rules (Settings → Sync) and the shared speed limiter. Port of test/ignore.test.ts.

use std::sync::Arc;
use std::time::{Duration, Instant};

use cloudy_core::ignore::{clean_rule, clean_rule_str, compile_rules};
use cloudy_core::throttle::Limiter;
use serde_json::json;
use tokio_util::sync::CancellationToken;

#[test]
fn a_rule_is_a_name_or_a_pattern_never_a_path_or_one_that_leaves_out_everything() {
    assert_eq!(clean_rule_str(" *.log ").as_deref(), Some("*.log"));
    assert_eq!(
        clean_rule_str("node_modules/").as_deref(),
        Some("node_modules/")
    );
    for bad in ["", "/", "a/b", "a\\b", "..", ".", "*", "**", "*?", "*/"] {
        assert_eq!(clean_rule_str(bad), None, "{bad}");
    }
    assert_eq!(clean_rule(&json!(42)), None);
    assert_eq!(clean_rule(&json!(null)), None);
    assert_eq!(clean_rule_str(&"x".repeat(201)), None);
}

#[test]
fn rules_match_names_any_case_any_unicode_form_a_trailing_slash_only_matches_folders() {
    let r = compile_rules(
        &[
            "*.tmp",
            "node_modules/",
            "build-?",
            "Café.txt",
            "a+b(1).txt",
        ]
        .map(String::from),
    );
    assert_eq!(r.matches("report.TMP", false), Some("*.tmp"));
    assert_eq!(r.matches("report.tmp.txt", false), None);
    assert_eq!(r.matches("node_modules", true), Some("node_modules/"));
    assert_eq!(
        r.matches("node_modules", false),
        None,
        "a file of that name is synced"
    );
    assert_eq!(r.matches("build-1", true), Some("build-?"));
    assert_eq!(r.matches("build-12", true), None);
    assert_eq!(r.matches("cafe\u{301}.txt", false), Some("Café.txt"));
    assert_eq!(
        r.matches("a+b(1).txt", false),
        Some("a+b(1).txt"),
        "regex characters are plain text"
    );
    assert_eq!(r.matches("aab(1).txt", false), None);
    assert!(r.covers("web/node_modules/react/index.js"));
    assert!(r.covers("web/notes.tmp"));
    assert!(!r.covers("web/src/index.js"));
    assert!(!compile_rules(&[]).covers("anything"));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_limiter_spreads_bytes_over_time_shares_one_line_and_lets_go_at_once_when_the_limit_is_lifted()
 {
    let l = Arc::new(Limiter::new());
    let t0 = Instant::now();
    let (a, b) = futures::future::join(l.take(1 << 20, None), l.take(1 << 20, None)).await;
    assert!(a.is_ok() && b.is_ok());
    assert!(t0.elapsed() < Duration::from_millis(50));
    l.set((4 << 20) as f64);
    let t0 = Instant::now();
    assert!(
        futures::future::join_all((0..4).map(|_| l.take(1 << 20, None)))
            .await
            .iter()
            .all(|r| r.is_ok())
    );
    let took = t0.elapsed().as_millis();
    assert!((650..1200).contains(&took), "took {took} ms");
    assert_eq!(l.piece(8 << 20), 4 << 20, "pieces of about a second");
    l.set(1024.0); // 1 KiB/s: a 1 MiB turn would take 17 minutes…
    let first = {
        let l = l.clone();
        tokio::spawn(async move { l.take(1 << 20, None).await })
    };
    let waiting = {
        let l = l.clone();
        tokio::spawn(async move { l.take(1 << 20, None).await })
    };
    tokio::time::sleep(Duration::from_millis(20)).await;
    let t0 = Instant::now();
    l.set(0.0); // …but the limit is lifted
    waiting.await.unwrap().unwrap();
    assert!(t0.elapsed() < Duration::from_millis(400));
    first.await.unwrap().unwrap();
    let cancel = CancellationToken::new();
    l.set(1024.0);
    let _ = tokio::time::timeout(Duration::from_millis(1), l.take(1 << 20, None)).await;
    let aborted = {
        let l = l.clone();
        let c = cancel.clone();
        tokio::spawn(async move { l.take(1 << 20, Some(&c)).await })
    };
    tokio::time::sleep(Duration::from_millis(20)).await;
    cancel.cancel();
    assert!(aborted.await.unwrap().is_err());
}

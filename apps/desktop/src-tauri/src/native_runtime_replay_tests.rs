use super::tests::manager_with_handle;
use crate::native_event_log::NativeEventLog;
use rusqlite::Connection;
use std::time::Instant;

// Run with cargo test --locked --release --lib benchmark_native_replay -- --ignored --nocapture.
// Use real, file-backed runtime reads. Fixture creation and warm-up are outside the samples.
#[test]
#[ignore = "manual latency benchmark"]
fn benchmark_native_replay() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("state.sqlite");
    let id = "native-00000000000000000000000000000000";
    let mut manager = manager_with_handle(id);
    manager.event_log = NativeEventLog::new(path.clone());
    assert!(!manager.event_log.has_events(id).unwrap());
    let writer = Connection::open(path).unwrap();

    let mut previous = 0;
    for n in [601_u64, 15_868, 234_629] {
        writer
            .execute(
                r#"WITH RECURSIVE events(seq) AS (
                 VALUES(?1) UNION ALL SELECT seq+1 FROM events WHERE seq < ?2
               )
               INSERT INTO native_session_events
               SELECT ?3, seq, '2026-01-01T00:00:00Z', '{"type":"assistant_chunk","text":"x"}',
                      '2026-01-01T00:00:00Z' FROM events"#,
                (previous + 1, n, id),
            )
            .unwrap();
        previous = n;

        for delta in [0, 1] {
            let cursor = Some(n - delta);
            measure("page", n, delta, || {
                let page = manager.replay_event_page(id, cursor, None, 2000).unwrap();
                assert_eq!(page.oldest_available_seq, Some(1));
                assert_eq!(page.snapshot_newest_seq, Some(n));
                assert_eq!(page.events.len(), delta as usize);
                assert!(!page.gap_detected && !page.has_more);
            });
            measure("batch", n, delta, || {
                let batch = manager
                    .replay_events_limited(id, cursor, Some(100))
                    .unwrap();
                assert_eq!(batch.oldest_available_seq, Some(1));
                assert_eq!(batch.newest_available_seq, Some(n));
                assert_eq!(batch.events.len(), delta as usize);
                assert!(!batch.gap_detected && !batch.truncated);
            });
        }
    }
}

fn measure(label: &str, n: u64, delta: u64, mut read: impl FnMut()) {
    read();
    let mut samples = [0_u128; 31];
    for elapsed in &mut samples {
        let start = Instant::now();
        read();
        *elapsed = start.elapsed().as_nanos();
    }
    samples.sort_unstable();
    println!(
        "{label} n={n} delta={delta} p50={}ns p95={}ns",
        samples[15], samples[29]
    );
}

use automerge::sync::{self, SyncDoc};
use automerge::AutoCommit;
use otso_automerge::*;
use serde_json::json;

fn draft(body: &str) -> serde_json::Value {
    json!({ "id": "0A1B2C3D-0000-4000-8000-000000000001", "type": "article", "title": "Trip notes", "body": body,
            "meta": { "tags": ["travel", "notes"], "slug": "trip", "html": false, "fields": { "rating": "5" },
                      "legs": [{ "origin": "NYP", "destination": "BOS" }],
                      "attachments": [{ "file": "media/a-abcdef12.jpg", "type": "image/jpeg", "alt": "A view" }] } })
}

#[test]
fn round_trips_and_only_writes_changes() {
    let mut doc = AutoCommit::new();
    assert!(write(&mut doc, &draft("Day one 😀"), 1000).unwrap());
    let back = read(&mut doc).unwrap();
    assert_eq!(back["body"], "Day one 😀");
    assert_eq!(back["meta"], draft("")["meta"]);
    assert_eq!(back["created"], 1000);
    assert!(!write(&mut doc, &draft("Day one 😀"), 2000).unwrap());
    assert_eq!(read(&mut doc).unwrap()["modified"], 1000);
}

#[test]
fn concurrent_typing_merges() {
    let mut a = AutoCommit::new();
    write(&mut a, &draft("Hello 😀 world"), 1).unwrap();
    let mut b = a.fork();
    write(&mut a, &draft("Oh, Hello 😀 world"), 2).unwrap();
    write(&mut b, &draft("Hello 😀 world!"), 3).unwrap();
    a.merge(&mut b).unwrap();
    assert_eq!(read(&mut a).unwrap()["body"], "Oh, Hello 😀 world!");
}

#[test]
fn an_unchanged_write_keeps_a_deletion_and_an_edit_revives() {
    let mut doc = AutoCommit::new();
    write(&mut doc, &draft("Hello"), 1).unwrap();
    delete(&mut doc, 2).unwrap();
    assert!(!write(&mut doc, &draft("Hello"), 3).unwrap());
    assert!(is_deleted(&doc));
    assert!(write(&mut doc, &draft("Hello again"), 4).unwrap());
    assert!(!is_deleted(&doc));
    delete(&mut doc, 5).unwrap();
    revive(&mut doc, 6).unwrap();
    assert!(!is_deleted(&doc));
    assert_eq!(read(&mut doc).unwrap()["body"], "Hello again");
}

#[test]
fn two_peers_sync_to_the_same_draft() {
    let mut a = AutoCommit::new();
    write(&mut a, &draft("From the phone"), 1).unwrap();
    let mut b = AutoCommit::new();
    let (mut sa, mut sb) = (sync::State::new(), sync::State::new());
    for _ in 0..10 {
        if let Some(m) = a.sync().generate_sync_message(&mut sa) { b.sync().receive_sync_message(&mut sb, m).unwrap(); }
        if let Some(m) = b.sync().generate_sync_message(&mut sb) { a.sync().receive_sync_message(&mut sa, m).unwrap(); }
    }
    assert_eq!(read(&mut b).unwrap()["body"], "From the phone");
    assert!(in_sync(&mut a, &sa));
    assert_eq!(heads(&mut a), heads(&mut b));
}

#[test]
fn different_fields_edited_on_two_devices_both_stay() {
    let mut a = AutoCommit::new();
    let base = json!({"id": "D1", "type": "event", "title": "", "body": "", "meta": {"fields": {"start": "9", "end": "10"}}});
    write(&mut a, &base, 1).unwrap();
    let mut b = a.fork();
    write(&mut a, &json!({"id": "D1", "type": "event", "title": "", "body": "", "meta": {"fields": {"start": "8", "end": "10"}}}), 2).unwrap();
    write(&mut b, &json!({"id": "D1", "type": "event", "title": "", "body": "", "meta": {"fields": {"start": "9", "end": "11"}}}), 3).unwrap();
    a.merge(&mut b).unwrap();
    let read = read(&mut a).unwrap();
    assert_eq!(read["meta"]["fields"]["start"], "8");
    assert_eq!(read["meta"]["fields"]["end"], "11");
}

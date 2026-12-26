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

fn pictures(list: serde_json::Value) -> serde_json::Value {
    json!({"id": "D2", "type": "note", "title": "", "body": "", "meta": {"attachments": list}})
}

#[test]
fn pictures_changed_on_two_devices_both_stay() {
    let mut a = AutoCommit::new();
    write(&mut a, &pictures(json!([{"file": "media/a.jpg", "type": "image/jpeg"}, {"file": "media/b.jpg", "type": "image/jpeg"}])), 1).unwrap();
    let mut b = a.fork();
    // One device describes the first picture and adds a drawing; the other describes the second and adds its own.
    write(&mut a, &pictures(json!([{"file": "media/a.jpg", "type": "image/jpeg", "alt": "Sea"}, {"file": "media/b.jpg", "type": "image/jpeg"},
                                   {"file": "media/c.png", "type": "image/png"}])), 2).unwrap();
    write(&mut b, &pictures(json!([{"file": "media/a.jpg", "type": "image/jpeg"}, {"file": "media/b.jpg", "type": "image/jpeg", "alt": "Hill"},
                                   {"file": "media/d.png", "type": "image/png"}])), 3).unwrap();
    a.merge(&mut b).unwrap();
    let list = read(&mut a).unwrap()["meta"]["attachments"].clone();
    let files: Vec<&str> = list.as_array().unwrap().iter().map(|p| p["file"].as_str().unwrap()).collect();
    assert_eq!(&files[..2], ["media/a.jpg", "media/b.jpg"]);
    assert!(files.contains(&"media/c.png") && files.contains(&"media/d.png") && files.len() == 4);
    assert_eq!(list[0]["alt"], "Sea");
    assert_eq!(list[1]["alt"], "Hill");
}

#[test]
fn pictures_removed_and_reordered_write_in_place() {
    let mut a = AutoCommit::new();
    write(&mut a, &pictures(json!([{"file": "media/a.jpg"}, {"file": "media/b.jpg"}, {"file": "media/c.jpg"}])), 1).unwrap();
    let wanted = json!([{"file": "media/c.jpg", "alt": "C"}, {"file": "media/a.jpg"}]);
    write(&mut a, &pictures(wanted.clone()), 2).unwrap();
    assert_eq!(read(&mut a).unwrap()["meta"]["attachments"], wanted);
    // Writing the same again changes nothing.
    let heads = a.get_heads();
    write(&mut a, &pictures(wanted), 3).unwrap();
    assert_eq!(a.get_heads(), heads);
}

#[test]
fn the_same_move_on_two_devices_leaves_one_of_each_picture() {
    let mut a = AutoCommit::new();
    write(&mut a, &pictures(json!([{"file": "media/a.jpg"}, {"file": "media/b.jpg"}])), 1).unwrap();
    let mut b = a.fork();
    let moved = json!([{"file": "media/b.jpg"}, {"file": "media/a.jpg"}]);
    write(&mut a, &pictures(moved.clone()), 2).unwrap();
    write(&mut b, &pictures(moved.clone()), 3).unwrap();
    a.merge(&mut b).unwrap();
    let read_back = read(&mut a).unwrap();
    assert_eq!(read_back["meta"]["attachments"], moved);
    // Writing what was read tidies the extra entry out of the document too.
    write(&mut a, &read_back, 4).unwrap();
    let meta = a.get(automerge::ROOT, "meta").unwrap().unwrap().1;
    let list = a.get(&meta, "attachments").unwrap().unwrap().1;
    use automerge::ReadDoc;
    assert_eq!(a.length(&list), 2);
}

#[test]
fn a_version_written_just_before_another_stays_in_the_history() {
    let mut doc = AutoCommit::new();
    write(&mut doc, &draft("Mine"), 1000).unwrap();
    let mine = doc.get_heads();
    write(&mut doc, &draft("Theirs"), 1000).unwrap();
    assert_eq!(doc.get_changes(&[]).len(), 2);
    let mut then = doc.fork_at(&mine).unwrap();
    assert_eq!(read(&mut then).unwrap()["body"], "Mine");
    assert_eq!(read(&mut doc).unwrap()["body"], "Theirs");
}

#[test]
fn a_cursor_stays_on_its_character_as_others_type() {
    let mut a = AutoCommit::new();
    write(&mut a, &draft("Hello 😀 world"), 1).unwrap();
    let mut b = a.fork();
    // The caret just before "world" (code point 8, after the emoji).
    let at = cursor(&a, 8).unwrap();
    assert_eq!(cursor_index(&a, Some(&at), None), Some(8));
    // Someone else types in front of it: it moves with the word.
    write(&mut b, &draft("Oh, Hello 😀 world"), 2).unwrap();
    a.merge(&mut b).unwrap();
    assert_eq!(cursor_index(&a, Some(&at), Some(8)), Some(12));
    // At the very end there is no character: only the index places it, within the text.
    assert_eq!(cursor(&a, 17), None);
    assert_eq!(cursor_index(&a, None, Some(99)), Some(17));
    // A cursor this document doesn't know yet falls back to the index.
    let mut c = AutoCommit::new();
    write(&mut c, &draft("Other words"), 1).unwrap();
    let theirs = cursor(&c, 3).unwrap();
    assert_eq!(cursor_index(&a, Some(&theirs), Some(5)), Some(5));
    assert_eq!(cursor_index(&a, Some("not a cursor"), None), None);
}

#[test]
fn a_move_is_not_an_edit() {
    let mut doc = AutoCommit::new();
    write(&mut doc, &draft("Hello"), 1000).unwrap();
    // Until it is moved, a draft is where it was made.
    assert_eq!(read(&mut doc).unwrap()["position"], 1000.0);
    let mut moved = draft("Hello");
    moved["position"] = json!(1000.0);
    assert!(!write(&mut doc, &moved, 2000).unwrap());
    moved["position"] = json!(1796498008123.0626);
    assert!(write(&mut doc, &moved, 3000).unwrap());
    let back = read(&mut doc).unwrap();
    assert_eq!(back["position"], 1796498008123.0626);
    assert_eq!(back["modified"], 1000);
    // Through text and back, as the C API passes it, the position stays the same number.
    let again: serde_json::Value = serde_json::from_str(&back.to_string()).unwrap();
    assert!(!write(&mut doc, &again, 4000).unwrap());
    // A copy that has no position doesn't clear it.
    assert!(!write(&mut doc, &draft("Hello"), 5000).unwrap());
    assert_eq!(position(&doc), Some(1796498008123.0626));
}

#[test]
fn typing_and_moving_at_once_both_stay() {
    let mut a = AutoCommit::new();
    write(&mut a, &draft("One"), 1).unwrap();
    let mut b = a.fork();
    write(&mut a, &draft("One two"), 2).unwrap();
    let mut moved = draft("One");
    moved["position"] = json!(9000.5);
    write(&mut b, &moved, 3).unwrap();
    a.merge(&mut b).unwrap();
    let back = read(&mut a).unwrap();
    assert_eq!(back["body"], "One two");
    assert_eq!(back["position"], 9000.5);
}

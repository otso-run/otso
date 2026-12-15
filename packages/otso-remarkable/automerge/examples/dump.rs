// Writes a sample draft to the path given, for checking the layout against the hub's JavaScript.
fn main() {
    let path = std::env::args().nth(1).expect("path");
    let mut doc = automerge::AutoCommit::new();
    let draft = serde_json::json!({ "id": "0A1B2C3D-0000-4000-8000-000000000001", "type": "article", "title": "Trip 😀", "body": "Day one\n\nDay two",
        "meta": { "tags": ["travel"], "html": true, "fields": { "rating": "5" } } });
    otso_automerge::write(&mut doc, &draft, 1000).unwrap();
    std::fs::write(path, doc.save()).unwrap();
}

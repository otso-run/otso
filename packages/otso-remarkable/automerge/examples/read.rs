// Prints the draft in an Automerge file, for checking documents other clients wrote.
fn main() {
    let path = std::env::args().nth(1).expect("path");
    let mut doc = automerge::AutoCommit::load(&std::fs::read(path).unwrap()).unwrap();
    println!("{}", otso_automerge::read(&mut doc).map(|d| d.to_string()).unwrap_or_default());
}

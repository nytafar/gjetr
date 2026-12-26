//! What keeps the core free to go under another shell: it has no platform in it.
use std::fs;
use std::path::Path;

#[test]
fn the_core_depends_on_nothing_but_json() {
    let toml = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml")).unwrap();
    let deps = toml.split_once("[dependencies]").unwrap().1;
    let names: Vec<_> = deps.lines().take_while(|l| !l.starts_with('[')).filter_map(|l| l.split_once('=')).map(|(n, _)| n.trim()).collect();
    assert_eq!(names, ["serde_json"]);
}

#[test]
fn the_core_opens_nothing_and_reads_no_clock() {
    for f in fs::read_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("src")).unwrap() {
        let path = f.unwrap().path();
        let code = fs::read_to_string(&path).unwrap();
        let code = code.split("#[cfg(test)]").next().unwrap();
        for word in ["std::net", "std::thread", "std::fs", "std::env", "std::process", "Instant::now", "SystemTime", "unsafe "] {
            assert!(!code.contains(word), "{}: {word}", path.display());
        }
    }
}

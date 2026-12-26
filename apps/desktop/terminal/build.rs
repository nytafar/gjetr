fn main() {
    if std::env::var_os("CARGO_FEATURE_GTKGHOSTTY").is_none() {
        return;
    }
    // `setup.sh` puts gtkghostty in a prefix of its own and `run.sh` points pkg-config there.
    let lib = pkg_config::Config::new().atleast_version("0").probe("gtkghostty").expect("gtkghostty: run ./setup.sh first");
    for dir in lib.link_paths {
        println!("cargo:rustc-link-arg=-Wl,-rpath,{}", dir.display());
    }
}

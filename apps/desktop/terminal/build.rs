fn main() {
    if std::env::var_os("CARGO_FEATURE_GTKGHOSTTY").is_none() {
        return;
    }
    // `setup.sh` builds gtkghostty as an archive in a prefix of its own and points pkg-config there.
    pkg_config::Config::new().atleast_version("0").probe("gtkghostty").expect("gtkghostty: run ./setup.sh first");
}

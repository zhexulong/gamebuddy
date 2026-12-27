fn main() {
    let features = std::env::var("CARGO_CFG_TARGET_FEATURE").unwrap_or_default();
    if features.split(',').any(|feature| feature == "crt-static") {
        return;
    }
    for arg in [
        "/NODEFAULTLIB:vcruntime.lib",
        "/NODEFAULTLIB:msvcrt.lib",
        "/DEFAULTLIB:libvcruntime.lib",
        "/DEFAULTLIB:libcmt.lib",
        "/DEFAULTLIB:oldnames.lib",
    ] {
        println!("cargo:rustc-link-arg={arg}");
    }
}

use std::fs;
use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-env-changed=GAMEBUDDY_SETUP_PAYLOAD");
    let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR is set by Cargo"));
    let generated = match std::env::var_os("GAMEBUDDY_SETUP_PAYLOAD") {
        Some(value) if !value.is_empty() => {
            let payload_path = PathBuf::from(&value);
            let absolute = fs::canonicalize(&payload_path)
                .unwrap_or_else(|_| panic!("GAMEBUDDY_SETUP_PAYLOAD does not exist"));
            if !absolute.is_file() {
                panic!("GAMEBUDDY_SETUP_PAYLOAD does not name a file");
            }
            println!("cargo:rerun-if-changed={}", absolute.display());
            let literal = absolute.to_string_lossy().replace('\\', "\\\\");
            format!(
                "pub static EMBEDDED_PAYLOAD: Option<&'static [u8]> = Some(include_bytes!(\"{}\"));",
                literal
            )
        }
        _ => String::from("pub static EMBEDDED_PAYLOAD: Option<&'static [u8]> = None;"),
    };
    fs::write(out_dir.join("embedded_payload.rs"), generated)
        .expect("write generated embedded payload binding");
}

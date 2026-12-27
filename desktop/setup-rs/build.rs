use std::error::Error;
use std::fs;
use std::path::PathBuf;

fn main() -> Result<(), Box<dyn Error>> {
    println!("cargo:rerun-if-env-changed=GAMEBUDDY_SETUP_PAYLOAD");
    let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").ok_or("OUT_DIR is set by Cargo")?);
    let generated = match std::env::var_os("GAMEBUDDY_SETUP_PAYLOAD") {
        Some(value) if !value.is_empty() => {
            let payload_path = PathBuf::from(&value);
            let absolute = fs::canonicalize(&payload_path)
                .map_err(|error| format!("GAMEBUDDY_SETUP_PAYLOAD does not exist: {error}"))?;
            if !absolute.is_file() {
                return Err("GAMEBUDDY_SETUP_PAYLOAD does not name a file".into());
            }
            println!("cargo:rerun-if-changed={}", absolute.display());
            let literal = absolute.to_string_lossy().replace('\\', "\\\\");
            format!(
                "pub(super) static EMBEDDED_PAYLOAD: Option<&'static [u8]> = Some(include_bytes!(\"{}\"));",
                literal
            )
        }
        _ => String::from("pub(super) static EMBEDDED_PAYLOAD: Option<&'static [u8]> = None;"),
    };
    fs::write(out_dir.join("embedded_payload.rs"), generated)?;
    Ok(())
}

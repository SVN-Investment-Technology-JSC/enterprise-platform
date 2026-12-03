// - Dựng lại khi CI đổi số phiên bản (`ASSISTANT_VERSION`, xem `src/model.rs`).
// - Windows (MSVC): nhúng `assets/app.manifest` (DPI PerMonitorV2, Windows 10/11, Common Controls 6) bằng trình liên kết, không cần rc.exe.
fn main() {
    println!("cargo:rerun-if-env-changed=ASSISTANT_VERSION");
    println!("cargo:rerun-if-changed=assets/app.manifest");
    let target = std::env::var("TARGET").unwrap_or_default();
    if target.ends_with("windows-msvc") {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default()).join("assets").join("app.manifest");
        println!("cargo:rustc-link-arg-bins=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-bins=/MANIFESTINPUT:{}", manifest.display());
    }
}

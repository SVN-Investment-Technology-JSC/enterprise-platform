// Dựng lại khi CI đổi số phiên bản (`ASSISTANT_VERSION`, xem `src/model.rs`).
fn main() {
    println!("cargo:rerun-if-env-changed=ASSISTANT_VERSION");
}

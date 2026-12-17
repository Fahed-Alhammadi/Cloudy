// The license texts shown in Settings → About come from legal/ (git-ignored): app/scripts/notices.mjs writes them
// before a package is built. A development build without them gets Cloudy's own license and a note instead; a
// release build without the real third-party list fails here, so no package ships without it.
use std::path::Path;

fn main() {
    let legal = Path::new("legal");
    let third = legal.join("third-party.txt");
    let release = std::env::var("PROFILE").as_deref() == Ok("release");
    let stub = "Not generated in this development build: run app/scripts/notices.mjs.\n";
    if !third.exists() || (release && std::fs::read_to_string(&third).is_ok_and(|t| t == stub)) {
        if release {
            panic!("legal/third-party.txt is missing: run `node app/scripts/notices.mjs` first");
        }
        std::fs::create_dir_all(legal).expect("legal/");
        std::fs::write(&third, stub).expect("legal/third-party.txt");
    }
    if !legal.join("LICENSE.txt").exists() {
        std::fs::copy("../../../LICENSE", legal.join("LICENSE.txt")).expect("LICENSE");
    }
    println!("cargo:rerun-if-changed=legal");
    tauri_build::build()
}

fn main() {
    #[cfg(target_os = "macos")]
    compile_swift_speech_bridge();

    tauri_build::build()
}

#[cfg(target_os = "macos")]
fn compile_swift_speech_bridge() {
    use std::env;
    use std::path::PathBuf;
    use std::process::Command;

    println!("cargo:rerun-if-changed=swift/SpeechBridge.swift");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let lib_path = out_dir.join("libspeech_bridge.a");
    let swift_file = PathBuf::from("swift/SpeechBridge.swift");

    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".to_string());
    let swift_arch = match arch.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => other,
    };
    let target_triple = format!("{}-apple-macosx11.0", swift_arch);

    let status = Command::new("swiftc")
        .args([
            "-emit-library",
            "-static",
            "-O",
            "-target",
            &target_triple,
            "-o",
            lib_path.to_str().unwrap(),
            swift_file.to_str().unwrap(),
        ])
        .status()
        .expect("Failed to invoke swiftc. Please install Xcode Command Line Tools.");

    assert!(status.success(), "swiftc failed to compile SpeechBridge.swift");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=speech_bridge");
    println!("cargo:rustc-link-lib=framework=Speech");
    println!("cargo:rustc-link-lib=framework=AVFoundation");
    println!("cargo:rustc-link-lib=framework=Foundation");

    // Link Swift SDK & toolchain compatibility libraries (for swiftCompatibility56 etc.)
    if let Ok(output) = Command::new("xcrun").args(["--show-sdk-path"]).output() {
        if output.status.success() {
            let sdk = String::from_utf8_lossy(&output.stdout).trim().to_string();
            println!("cargo:rustc-link-search=native={}/usr/lib/swift", sdk);
        }
    }
    if let Ok(output) = Command::new("xcrun").args(["--find", "swiftc"]).output() {
        if output.status.success() {
            let swiftc_path = PathBuf::from(String::from_utf8_lossy(&output.stdout).trim());
            if let Some(toolchain_usr) = swiftc_path.parent().and_then(|p| p.parent()) {
                let swift_macosx = toolchain_usr.join("lib/swift/macosx");
                if swift_macosx.exists() {
                    println!("cargo:rustc-link-search=native={}", swift_macosx.display());
                }
            }
        }
    }
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
}

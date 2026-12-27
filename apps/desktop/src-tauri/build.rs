fn main() {
    println!("cargo:rerun-if-env-changed=CCEM_HERMES_RUNTIME_MANIFEST_URL");
    println!("cargo:rerun-if-env-changed=CCEM_HERMES_RUNTIME_PUBLIC_KEY");
    println!("cargo:rerun-if-changed=hermes-runtime-source.json");
    println!("cargo:rerun-if-env-changed=CCEM_OFFICIAL_APPLE_TEAM_ID");
    println!("cargo:rerun-if-env-changed=APPLE_SIGNING_IDENTITY");
    if let Ok(team_identifier) = std::env::var("CCEM_OFFICIAL_APPLE_TEAM_ID") {
        let team_identifier = team_identifier.trim();
        if team_identifier.len() != 10
            || !team_identifier
                .bytes()
                .all(|value| value.is_ascii_uppercase() || value.is_ascii_digit())
        {
            panic!("CCEM_OFFICIAL_APPLE_TEAM_ID must be a 10-character Apple Team ID");
        }
        println!("cargo:rustc-env=CCEM_OFFICIAL_APPLE_TEAM_ID={team_identifier}");
    }
    if let Ok(signing_identity) = std::env::var("APPLE_SIGNING_IDENTITY") {
        let signing_identity = signing_identity.trim();
        if !signing_identity.starts_with("Developer ID Application: ")
            || signing_identity.bytes().any(|value| value < b' ')
        {
            panic!("APPLE_SIGNING_IDENTITY must be a Developer ID Application identity");
        }
        println!("cargo:rustc-env=CCEM_APPLE_SIGNING_IDENTITY={signing_identity}");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_swift("native/tray", "CCEMTray", "ccem_tray");
        build_swift("native/pet", "CCEMPet", "ccem_pet");
    }
    let windows_msvc = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    let tauri_attributes = if windows_msvc {
        tauri_build::Attributes::new()
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest())
    } else {
        tauri_build::Attributes::new()
    };
    tauri_build::try_build(tauri_attributes).expect("failed to run Tauri build script");

    if windows_msvc {
        let manifest = std::path::Path::new(
            &std::env::var("CARGO_MANIFEST_DIR").expect("Cargo manifest directory"),
        )
        .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        // `rustc-link-arg-tests` skips the `[lib]` unit-test harness. Use one linker
        // manifest for every Windows MSVC executable, including that harness.
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
    }
}

/// Compile the Swift files in `dir` into a static library: the SwiftUI menu bar
/// panel and the desktop cat.
///
/// The target stays at the app's minimum macOS even though the panel itself
/// needs macOS 14: the compiler then insists on availability checks and links
/// newer symbols weakly, so the app still starts on older systems.
fn build_swift(dir: &str, module: &str, library: &str) {
    use std::{path::PathBuf, process::Command};

    println!("cargo:rerun-if-changed={dir}");
    let run = |command: &mut Command| {
        let output = command
            .output()
            .unwrap_or_else(|error| panic!("Xcode command line tools are required: {error}"));
        assert!(
            output.status.success(),
            "{command:?} failed:\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    };
    let arch = match std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() {
        Ok("aarch64") => "arm64",
        _ => "x86_64",
    };
    let sdk = run(Command::new("xcrun").args(["--sdk", "macosx", "--show-sdk-path"]));
    let swiftc = PathBuf::from(run(Command::new("xcrun").args(["--find", "swiftc"])));
    let out = PathBuf::from(std::env::var("OUT_DIR").expect("Cargo output directory"));
    let mut sources: Vec<_> = std::fs::read_dir(dir)
        .unwrap_or_else(|error| panic!("{dir}: {error}"))
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| path.extension().is_some_and(|extension| extension == "swift"))
        .collect();
    sources.sort();
    run(Command::new(&swiftc)
        .args(["-emit-library", "-static", "-parse-as-library", "-O", "-whole-module-optimization"])
        .args(["-swift-version", "5", "-module-name", module, "-sdk", &sdk])
        .args(["-target", &format!("{arch}-apple-macosx10.15")])
        .args(&sources)
        .arg("-o")
        .arg(out.join(format!("lib{library}.a"))));

    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static={library}");
    // The Swift runtime ships with macOS; these are its link stubs and the
    // small compatibility archives for older systems.
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    if let Some(toolchain) = swiftc.parent().and_then(|bin| bin.parent()) {
        println!("cargo:rustc-link-search=native={}/lib/swift/macosx", toolchain.display());
    }
}

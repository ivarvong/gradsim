fn main() {
    if std::env::var_os("CARGO_FEATURE_FRAMEBUFFER").is_some() {
        return;
    }
    println!("cargo:rerun-if-changed=platform.c");
    let lib = pkg_config::Config::new().probe("sdl3").unwrap();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=metal.m");
        cc::Build::new()
            .includes(&lib.include_paths)
            .file("metal.m")
            .flag("-fobjc-arc")
            .compile("metal_scene");
        for fw in ["Metal", "Foundation", "QuartzCore"] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }
    }
    cc::Build::new()
        .includes(lib.include_paths)
        .file("platform.c")
        .compile("platform");
}

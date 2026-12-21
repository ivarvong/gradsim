# SwitchOS 0.1

An ARM64 Linux handheld prototype for QEMU's virt board. Double-click
`SwitchOS.command` on this Mac, or run `./run` from this directory after building.
Focus the QEMU window for keyboard controls. The launching terminal is a separate
root shell. The VM has no network, shared directories or persistent disk.
Shutdown discards all changes in the guest.

| In the window | Keys |
| --- | --- |
| Home | Up and Down to select, Enter to launch |
| Horizon | Up and Down to move the sun, Esc to return |
| System | Live kernel, uptime and available memory. Esc to return |
| Power off | Enter again to confirm, Esc to cancel |

The serial shell also accepts `poweroff -f`. Exiting the shell restarts it.
For serial-only operation use `./run -display none`.

## Build and test on Apple Silicon

Use Python 3.10+, curl, BSD tar and Rust 1.96.1 with rustup.
From the switchos directory run

```sh
brew install qemu squashfs
rustup target add aarch64-unknown-linux-musl
python3 build.py
python3 test.py
./run
```

Rebuild after changing Rust code. The command file reuses existing output.
The test boots headlessly, checks PID 1 and service recovery, sends keyboard
events, captures the framebuffer to `out/{home,horizon,system}.png` and powers off.

## Inside the image

* `build.py` unpacks Alpine's ARM64 Linux 6.12.115 virt kernel, selects its
  matching modules and packs a newc initramfs with static BusyBox and Rust.
  The boot pair is `out/Image` and `out/root.cpio.gz`. Keep the cached inputs
  `out/linux`, `out/modloop` and `out/busy.apk` for offline rebuilds with a
  populated Cargo cache. Alpine's v3.22 mirror rotates. If it changes, restore
  these inputs or update the kernel, module directory and checksums together
  after verifying upstream packages. Review Linux and BusyBox GPL source
  distribution obligations before redistributing images.
* `src/main.rs` is PID 1. It mounts virtual filesystems, loads drivers, starts
  the launcher and shell, reaps children and restarts exited services.
* `src/ui.rs` draws a 1280x720 XRGB8888 surface directly via Linux fbdev and
  reads evdev event0. It uses software rendering and assumes the QEMU layout.
  Menu state is visible at `/run/screen`.

## Hardware boundary

These files boot QEMU only. They are not a console installer or SD card image.
A physical port still needs an identified model, a compatible board kernel,
device tree, firmware, and tested display, power and controller drivers.
The first milestone uses a RAM filesystem and a local root console for
development. Persistent updates, service isolation, Vulkan, a compositor,
SSH and physical Joy-Con support remain future work.

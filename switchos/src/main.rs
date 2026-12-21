use std::{fs, process::Command, thread::sleep, time::Duration};
fn busy(args: &[&str]) {
    let status = Command::new("/bin/busybox").args(args).status().unwrap();
    if !status.success() {
        eprintln!("failed {args:?}");
    }
}
fn main() {
    if std::env::args().nth(1).is_some() {
        ui::run();
        return;
    }
    assert_eq!(std::process::id(), 1);
    for (kind, dir) in [("devtmpfs", "/dev"), ("proc", "/proc"), ("sysfs", "/sys")] {
        busy(&["mount", "-t", kind, kind, dir]);
    }
    busy(&["--install", "-s", "/bin"]);
    busy(&["hostname", "switchos"]);
    for path in fs::read_to_string("/etc/modules").unwrap().lines() {
        busy(&["insmod", path]);
    }
    println!("SwitchOS 0.1  /  arm64  /  serial console");
    let mut ui = None;
    let mut shell = None;
    loop {
        if ui.is_none() {
            ui = Command::new("/init")
                .arg("home")
                .spawn()
                .ok()
                .map(|p| p.id());
        }
        if shell.is_none() {
            shell = Command::new("/bin/setsid")
                .args(["-c", "sh", "-i"])
                .stdin(fs::File::open("/dev/ttyAMA0").unwrap())
                .env("PATH", "/bin")
                .env("HOME", "/root")
                .env("PS1", "switchos # ")
                .spawn()
                .ok()
                .map(|p| p.id());
        }
        // Reap orphaned descendants as well as supervised services.
        let pid = unsafe { libc::waitpid(-1, std::ptr::null_mut(), libc::WNOHANG) };
        if pid > 0 {
            if Some(pid as u32) == ui {
                ui = None;
            }
            if Some(pid as u32) == shell {
                shell = None;
            }
        }
        sleep(Duration::from_millis(200));
    }
}
mod ui;

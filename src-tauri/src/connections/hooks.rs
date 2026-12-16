/// Per-connection shell commands run before connecting and after disconnecting
/// (e.g. starting a VPN or port-forward that the connection needs, and stopping
/// it again afterwards).
use dashmap::DashMap;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::watch;

/// How long a before-connecting or after-disconnecting command may run.
pub const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);

/// How long after-disconnecting commands may run when the app quits, so
/// quitting doesn't look hung.
pub const QUIT_TIMEOUT: Duration = Duration::from_secs(10);

/// How much of the command's output to include in an error message.
const OUTPUT_TAIL_CHARS: usize = 1000;

/// Returns the command if it has anything other than whitespace in it.
pub fn non_blank(cmd: Option<&str>) -> Option<&str> {
    cmd.map(str::trim).filter(|c| !c.is_empty())
}

/// The shell used to run commands, with the arguments that go before the command.
///
/// On Unix this is the user's login shell run as a login shell (`-l`), so PATH
/// additions from their profile (Homebrew etc.) apply even though a GUI app
/// starts with a minimal environment. It isn't run interactively (`-i`): an
/// interactive shell can try to take over the terminal and get stopped.
#[cfg(not(windows))]
fn shell_command(cmd: &str) -> (String, Command) {
    use std::path::Path;

    let shell = std::env::var("SHELL")
        .ok()
        .filter(|s| !s.is_empty() && Path::new(s).exists())
        .unwrap_or_else(|| {
            if Path::new("/bin/zsh").exists() {
                "/bin/zsh".to_owned()
            } else {
                "/bin/sh".to_owned()
            }
        });
    let mut command = Command::new(&shell);
    command.arg("-l").arg("-c").arg(cmd);
    // Its own process group, so a timed-out command can be killed along with
    // everything it started.
    command.process_group(0);
    (shell, command)
}

#[cfg(windows)]
fn shell_command(cmd: &str) -> (String, Command) {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let mut command = Command::new("cmd");
    // `cmd` doesn't parse its arguments with the usual quoting rules, so pass
    // the command through untouched.
    command.arg("/C").raw_arg(cmd);
    command.creation_flags(CREATE_NO_WINDOW);
    ("cmd".to_owned(), command)
}

/// Kills a timed-out command and anything it started.
async fn kill_tree(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        #[cfg(not(windows))]
        let _ = std::process::Command::new("kill")
            .arg("-KILL")
            .arg(format!("-{pid}"))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        #[cfg(windows)]
        let _ = std::process::Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
}

/// The last `OUTPUT_TAIL_CHARS` characters of `text`, trimmed.
fn tail(text: &str) -> String {
    let text = text.trim();
    let count = text.chars().count();
    if count <= OUTPUT_TAIL_CHARS {
        return text.to_owned();
    }
    let rest: String = text.chars().skip(count - OUTPUT_TAIL_CHARS).collect();
    format!("…{rest}")
}

/// Runs `cmd` in the user's shell and waits for it to finish, up to `timeout`.
///
/// Returns an error describing why it failed (exit code or timeout) followed
/// by the tail of its combined stdout/stderr.
///
/// Output goes to a temporary file rather than a pipe: commands like
/// `ssh -f` leave a background process holding the output open, which would
/// keep a pipe open (and us waiting) long after the command itself finished.
pub async fn run_shell_command(cmd: &str, timeout: Duration) -> Result<(), String> {
    let log_path =
        std::env::temp_dir().join(format!("rowmance-command-{}.log", uuid::Uuid::new_v4()));
    let log = std::fs::File::create(&log_path)
        .map_err(|e| format!("Could not create a file for the command's output: {e}"))?;
    let log_err = log
        .try_clone()
        .map_err(|e| format!("Could not create a file for the command's output: {e}"))?;

    let (shell, mut command) = shell_command(cmd);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::from(log))
        .stderr(Stdio::from(log_err));

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(e) => {
            let _ = std::fs::remove_file(&log_path);
            return Err(format!("Could not start {shell}: {e}"));
        }
    };

    let result = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => Err(match status.code() {
            Some(code) => format!("Command exited with code {code}"),
            None => "Command was terminated by a signal".to_owned(),
        }),
        Ok(Err(e)) => Err(format!("Could not wait for the command: {e}")),
        Err(_) => {
            kill_tree(&mut child).await;
            Err(format!(
                "Command timed out after {} seconds",
                timeout.as_secs()
            ))
        }
    };

    let output = std::fs::read(&log_path)
        .map(|bytes| tail(&String::from_utf8_lossy(&bytes)))
        .unwrap_or_default();
    let _ = std::fs::remove_file(&log_path);

    result.map_err(|msg| {
        if output.is_empty() {
            msg
        } else {
            format!("{msg}:\n{output}")
        }
    })
}

/// Tracks connections whose before-connecting command has run (or that had
/// none), along with the after-disconnecting command owed when they close.
///
/// A connection is "open" here from a successful connect until it is closed,
/// so reconnecting an already-open connection (e.g. after switching account)
/// doesn't run the before-command again.
#[derive(Debug, Default)]
pub struct ConnectionHooks {
    open: DashMap<String, Option<String>>,
    /// After-commands still running, by connection. The receiver sees `true`
    /// (or its sender dropped) once the command has finished.
    closing: Arc<DashMap<String, watch::Receiver<bool>>>,
}

impl ConnectionHooks {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Whether the connection is open (its before-command has already run).
    pub fn is_open(&self, id: &str) -> bool {
        self.open.contains_key(id)
    }

    /// Marks the connection as open, owing `after_command` when it closes.
    pub fn mark_open(&self, id: &str, after_command: Option<&str>) {
        self.open
            .insert(id.to_owned(), non_blank(after_command).map(str::to_owned));
    }

    /// Updates the after-command of an open connection (when its profile is
    /// edited while connected). Does nothing for a connection that isn't open.
    pub fn update_after_command(&self, id: &str, after_command: Option<&str>) {
        if let Some(mut entry) = self.open.get_mut(id) {
            *entry = non_blank(after_command).map(str::to_owned);
        }
    }

    /// Marks the connection closed and returns the after-command it owes, if any.
    pub fn take_after_command(&self, id: &str) -> Option<String> {
        self.open.remove(id).and_then(|(_, cmd)| cmd)
    }

    /// Marks the connection closed and runs its after-command in the
    /// background, logging a failure. The returned handle can be awaited to
    /// wait for the command; dropping it doesn't stop the command.
    pub fn close(&self, id: &str) -> Option<tokio::task::JoinHandle<()>> {
        self.close_with_timeout(id, COMMAND_TIMEOUT)
    }

    fn close_with_timeout(
        &self,
        id: &str,
        timeout: Duration,
    ) -> Option<tokio::task::JoinHandle<()>> {
        let cmd = self.take_after_command(id)?;
        let id = id.to_owned();
        let (done_tx, done_rx) = watch::channel(false);
        self.closing.insert(id.clone(), done_rx.clone());
        let closing = Arc::clone(&self.closing);
        Some(tokio::spawn(async move {
            run_after_command(&id, &cmd, timeout).await;
            let _ = done_tx.send(true);
            closing.remove_if(&id, |_, rx| rx.same_channel(&done_rx));
        }))
    }

    /// Waits (up to `timeout`) for the connection's after-command to finish,
    /// if one is still running, so a new before-command doesn't overlap it
    /// (and have what it sets up torn down by it).
    pub async fn wait_for_after_command(&self, id: &str, timeout: Duration) {
        let Some(mut done) = self.closing.get(id).map(|rx| rx.clone()) else {
            return;
        };
        // An error means the task ended without reporting: nothing to wait for.
        let _ = tokio::time::timeout(timeout, done.wait_for(|finished| *finished)).await;
    }

    /// Runs every owed after-command and waits for them, along with any still
    /// running from earlier disconnects (used when the app quits). Each
    /// command is given `timeout`, and the wait as a whole is bounded by it.
    pub async fn close_all(&self, timeout: Duration) {
        let ids: Vec<String> = self.open.iter().map(|e| e.key().clone()).collect();
        for id in &ids {
            self.close_with_timeout(id, timeout);
        }
        let running: Vec<_> = self.closing.iter().map(|e| e.value().clone()).collect();
        let wait_all = async {
            for mut done in running {
                let _ = done.wait_for(|finished| *finished).await;
            }
        };
        // A little extra so commands killed at the timeout can report it.
        let _ = tokio::time::timeout(timeout + Duration::from_secs(1), wait_all).await;
    }
}

async fn run_after_command(id: &str, cmd: &str, timeout: Duration) {
    if let Err(e) = run_shell_command(cmd, timeout).await {
        eprintln!("After-disconnecting command for connection {id} failed: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn successful_command_returns_ok() {
        assert_eq!(
            run_shell_command("echo hello", Duration::from_secs(10)).await,
            Ok(())
        );
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn failing_command_reports_exit_code_and_output() {
        let err = run_shell_command(
            "echo to-stdout; echo to-stderr >&2; exit 3",
            Duration::from_secs(10),
        )
        .await
        .unwrap_err();
        assert!(err.starts_with("Command exited with code 3"), "{err}");
        assert!(err.contains("to-stdout"), "{err}");
        assert!(err.contains("to-stderr"), "{err}");
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn slow_command_times_out() {
        let start = std::time::Instant::now();
        let err = run_shell_command("echo started; sleep 30", Duration::from_millis(500))
            .await
            .unwrap_err();
        assert!(err.starts_with("Command timed out"), "{err}");
        assert!(err.contains("started"), "{err}");
        assert!(start.elapsed() < Duration::from_secs(10));
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn background_process_holding_output_does_not_block() {
        // Like `ssh -f`: the command exits but leaves a process behind that
        // still has its stdout open.
        let start = std::time::Instant::now();
        let result = run_shell_command("sleep 5 & echo done", Duration::from_secs(4)).await;
        assert_eq!(result, Ok(()));
        assert!(start.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn tail_keeps_the_end_of_long_output() {
        let long = format!("{}END", "x".repeat(5000));
        let t = tail(&long);
        assert!(t.ends_with("END"));
        assert_eq!(t.chars().count(), OUTPUT_TAIL_CHARS + 1);
        assert_eq!(tail("  short \n"), "short");
    }

    #[test]
    fn blank_commands_are_ignored() {
        assert_eq!(non_blank(None), None);
        assert_eq!(non_blank(Some("  \n")), None);
        assert_eq!(non_blank(Some(" amo ssh stop ")), Some("amo ssh stop"));
    }

    #[tokio::test]
    async fn hooks_track_open_connections_and_owed_after_commands() {
        let hooks = ConnectionHooks::default();
        assert!(!hooks.is_open("c1"));

        hooks.mark_open("c1", Some("  "));
        assert!(hooks.is_open("c1"));
        hooks.update_after_command("c1", Some("amo ssh stop"));
        hooks.update_after_command("other", Some("ignored"));
        assert!(!hooks.is_open("other"));

        assert_eq!(
            hooks.take_after_command("c1"),
            Some("amo ssh stop".to_owned())
        );
        assert!(!hooks.is_open("c1"));
        assert_eq!(hooks.take_after_command("c1"), None);
        assert!(hooks.close("c1").is_none());
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn close_all_runs_every_after_command() {
        let dir = tempfile::tempdir().unwrap();
        let hooks = ConnectionHooks::default();
        for name in ["a", "b"] {
            let path = dir.path().join(name);
            hooks.mark_open(name, Some(&format!("touch '{}'", path.display())));
        }
        hooks.mark_open("none", None);
        hooks.close_all(Duration::from_secs(10)).await;
        assert!(dir.path().join("a").exists());
        assert!(dir.path().join("b").exists());
        assert!(!hooks.is_open("a") && !hooks.is_open("none"));
    }
    #[cfg(not(windows))]
    #[tokio::test]
    async fn waits_for_a_running_after_command() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("stopped");
        let hooks = ConnectionHooks::default();
        hooks.mark_open("c1", Some(&format!("sleep 1; touch '{}'", path.display())));
        let handle = hooks.close("c1").unwrap();
        drop(handle);

        hooks
            .wait_for_after_command("c1", Duration::from_secs(10))
            .await;
        assert!(
            path.exists(),
            "the before-command must not start until the after-command is done"
        );
        // Finished commands are forgotten.
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(hooks.closing.get("c1").is_none());
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn waiting_for_an_after_command_is_bounded() {
        let hooks = ConnectionHooks::default();
        let start = std::time::Instant::now();
        hooks
            .wait_for_after_command("none", Duration::from_secs(10))
            .await;
        assert!(start.elapsed() < Duration::from_millis(500));

        hooks.mark_open("slow", Some("sleep 30"));
        let handle = hooks
            .close_with_timeout("slow", Duration::from_secs(2))
            .unwrap();
        let start = std::time::Instant::now();
        hooks
            .wait_for_after_command("slow", Duration::from_millis(300))
            .await;
        assert!(start.elapsed() < Duration::from_secs(1));
        let _ = handle.await;
    }

    #[cfg(not(windows))]
    #[tokio::test]
    async fn close_all_uses_the_quit_timeout_and_waits_for_earlier_closes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("earlier");
        let hooks = ConnectionHooks::default();
        hooks.mark_open(
            "earlier",
            Some(&format!("sleep 1; touch '{}'", path.display())),
        );
        drop(hooks.close("earlier"));
        hooks.mark_open("slow", Some("sleep 30"));

        let start = std::time::Instant::now();
        hooks.close_all(Duration::from_secs(2)).await;
        assert!(
            path.exists(),
            "close_all should wait for an after-command already running"
        );
        assert!(
            start.elapsed() < Duration::from_secs(5),
            "slow command should be cut off"
        );
        assert!(!hooks.is_open("slow"));
    }
}

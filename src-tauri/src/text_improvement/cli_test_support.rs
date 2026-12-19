//! 旧CLI方式の互換試験でのみ使用する補助処理。実アプリの文章改善はサービス経由。
use super::*;
use std::{
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

pub(super) struct TemporaryDirectory(pub(super) PathBuf);
impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn executable_from_candidate(path: &Path) -> Option<Command> {
    if !path.is_file() { return None; }
    let extension=path.extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension=="exe" || (!cfg!(windows) && extension.is_empty()) { return Some(Command::new(path)); }
    // npmのcmd/ps1 shimはシェルへ渡さず、既知のJSエントリをNodeで直接起動する。
    if matches!(extension.as_str(),"cmd"|"ps1") {
        let dir=path.parent()?;
        let entry=dir.join("node_modules/@openai/codex/bin/codex.js");
        if entry.is_file() {
            let node=std::iter::once(dir.to_path_buf()).chain(search_directories()).map(|d|d.join("node.exe")).find(|p|p.is_file())?;
            let mut command=Command::new(node); command.arg(entry); return Some(command);
        }
    }
    None
}
fn search_directories() -> Vec<PathBuf> {
    let mut dirs:Vec<PathBuf>=std::env::var_os("PATH").map(|p|std::env::split_paths(&p).filter(|p|p.is_absolute()).collect()).unwrap_or_default();
    for (variable, suffix) in [("APPDATA","npm"),("LOCALAPPDATA","Microsoft/WinGet/Links"),("USERPROFILE",".local/bin"),("USERPROFILE","scoop/shims"),("ProgramFiles","nodejs")] {
        if let Some(base)=std::env::var_os(variable) { dirs.push(PathBuf::from(base).join(suffix)); }
    }
    if let Some(base)=std::env::var_os("LOCALAPPDATA") {
        let bin=PathBuf::from(base).join("OpenAI/Codex/bin");
        dirs.push(bin.clone());
        if let Ok(entries)=std::fs::read_dir(bin) {
            let mut installed:Vec<_>=entries.flatten().filter(|e|e.path().is_dir()).collect();
            installed.sort_by_key(|e|std::cmp::Reverse(e.metadata().and_then(|m|m.modified()).ok()));
            dirs.extend(installed.into_iter().map(|e|e.path()));
        }
    }
    dirs
}
pub(super) fn resolve_cli(configured: &str) -> Result<Command> {
    let configured=configured.trim().trim_matches('"');
    let dirs=search_directories();
    if !configured.is_empty() {
        let path=Path::new(configured);
        if let Some(command)=executable_from_candidate(path) { return Ok(command); }
        if path.components().count()==1 {
            for dir in &dirs { if let Some(command)=executable_from_candidate(&dir.join(path)) { return Ok(command); } }
        }
        return Err("Codex CLIを起動できません。指定した実行ファイル、またはnpm版のcodex.cmdに対応するNode.jsを確認してください".into());
    }
    for dir in &dirs {
        for name in ["codex.exe","codex.cmd","codex.ps1"] {
            if let Some(command)=executable_from_candidate(&dir.join(name)) { return Ok(command); }
        }
    }
    // GUI起動元の古いPATHを補う。固定スクリプトのみ実行し、本文や設定値を連結しない。
    #[cfg(windows)]
    {
        let pwsh=std::env::var_os("ProgramFiles").map(PathBuf::from).map(|p|p.join("PowerShell/7/pwsh.exe")).filter(|p|p.is_file()).unwrap_or_else(||PathBuf::from("pwsh.exe"));
        let mut discover=Command::new(pwsh);
        discover.args(["-NoProfile","-NonInteractive","-Command","$env:PATH = [Environment]::GetEnvironmentVariable('PATH','Machine') + ';' + [Environment]::GetEnvironmentVariable('PATH','User'); Get-Command codex.exe,codex.cmd,codex.ps1 -ErrorAction SilentlyContinue | ForEach-Object { $_.Source }"]);
        crate::asr_runtime::hide(&mut discover);
        if let Ok(output)=discover.output() {
            for line in String::from_utf8_lossy(&output.stdout).lines() {
                if let Some(command)=executable_from_candidate(Path::new(line.trim())) { return Ok(command); }
            }
        }
    }
    Err("Codex CLIを起動できません。PATH、npm、ユーザー専用導入先に見つかりません。設定でcodex.exeまたはnpm版codex.cmdのパスを指定してください".into())
}

pub(super) fn cli_command(settings: &Settings, root: &Path, output: &Path) -> Result<Command> {
    settings.validate()?;
    let mut command = resolve_cli(&settings.codex_path)?;
    command
        .args([
            "exec",
            "--skip-git-repo-check",
            "--ephemeral",
            "--ignore-user-config",
            "--ignore-rules",
            "--sandbox",
            "read-only",
            "-c",
            "approval_policy=\"never\"",
            "-c",
            "features.shell_tool=false",
            "-c",
            "web_search=\"disabled\"",
            "--color",
            "never",
            "-C",
        ])
        .arg(root)
        .arg("--model")
        .arg(&settings.codex_model)
        .args(["-c", "model_reasoning_effort=\"low\""])
        .arg("--output-last-message")
        .arg(output)
        .arg("-")
        .current_dir(root);
    crate::asr_runtime::hide(&mut command);
    Ok(command)
}

pub(super) fn run_command(mut command: Command, output: &Path, timeout: Duration) -> Result<String> {
    // 診断に本文が含まれる可能性があるためstdout/stderrは保存しない。
    command.stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = command.spawn().map_err(|e| {
        format!("Codex CLIを起動できません。設定の実行ファイルと導入状態を確認してください：{e}")
    })?;
    let _tree = crate::asr_runtime::ProcessTree::attach(&mut child)?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return Err(format!("Codex CLIが失敗しました（終了コード {:?}）。CLIのログインと接続を確認してください", status.code()));
                }
                break;
            }
            Ok(None) => {}
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e.to_string());
            }
        }
        if start.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Codex CLIの文章改善が時間切れになりました".into());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let size = std::fs::metadata(output)
        .map_err(|_| "Codex CLIから補正結果を取得できませんでした")?
        .len();
    if size > 1_000_000 {
        return Err("Codex CLIの補正結果が長すぎます".into());
    }
    let text =
        std::fs::read_to_string(output).map_err(|e| format!("補正結果を読み込めません：{e}"))?;
    let text = text.trim().to_owned();
    if text.is_empty() || text.contains('\0') {
        return Err("Codex CLIの補正結果が空か不正です".into());
    }
    Ok(text)
}

//! 再生と出力を制御する。出力中はロックを解放し、終了後に状態を更新する。

use super::*;

impl App {
    pub(super) fn download_take(&self, v: Value) -> Result<Value> {
        let (root, take) = {
            let a = self.lock_inner()?;
            let store = a.store.as_ref().ok_or("プロジェクトを開いてください")?;
            let s = store
                .project
                .segments
                .iter()
                .find(|s| Some(s.id.as_str()) == v["segment"].as_str())
                .ok_or("発話がありません")?;
            (
                store.root.clone(),
                s.takes
                    .iter()
                    .find(|t| Some(t.id.as_str()) == v["take"].as_str())
                    .ok_or("テイクがありません")?
                    .clone(),
            )
        };
        let from = safe(&root, &take.file)?;
        if hash_file(&from)? != take.hash {
            return Err("音声が変更されています".into());
        }
        let destination = if v.get("path").is_some() {
            explicit_path(&v, &["wav"])?
        } else {
            rfd::FileDialog::new()
                .add_filter("WAV", &["wav"])
                .set_file_name("テイク.wav")
                .save_file()
        };
        if let Some(to) = destination {
            let parent = to
                .parent()
                .ok_or("保存先が不正です")?
                .canonicalize()
                .map_err(|e| e.to_string())?;
            let canonical_root = root.canonicalize().map_err(|e| e.to_string())?;
            if parent.starts_with(&canonical_root)
                || (to.exists()
                    && to
                        .canonicalize()
                        .map_err(|e| e.to_string())?
                        .starts_with(&canonical_root))
            {
                return Err("プロジェクト外の保存先を選んでください".into());
            }
            if v.get("path").is_some() {
                let mut output = std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(to)
                    .map_err(|e| e.to_string())?;
                std::io::copy(
                    &mut std::fs::File::open(from).map_err(|e| e.to_string())?,
                    &mut output,
                )
                .map_err(|e| e.to_string())?;
            } else {
                std::fs::copy(from, to).map_err(|e| e.to_string())?;
            }
        }
        return Ok(Value::Null);
    }

    pub(super) fn run_playback(&self, action: &str, v: Value) -> Result<Value> {
        let mut a = self.lock_inner()?;
        let result = match action {
            "playback_cue" => {
                let endpoint = a.machine_settings.settings.render_endpoint.clone();
                let samples: Vec<f32> =
                    serde_json::from_value(v["samples"].clone()).map_err(|e| e.to_string())?;
                a.cue_playback.play_samples(
                    samples,
                    &endpoint,
                    v["volume"].as_f64().unwrap_or(0.2),
                )?
            }
            "playback_cue_state" => a.cue_playback.snapshot(),
            "playback_play" => {
                let root = a
                    .store
                    .as_ref()
                    .ok_or("プロジェクトを開いてください")?
                    .root
                    .clone();
                let endpoint = a.machine_settings.settings.render_endpoint.clone();
                a.native_playback.play(
                    &root,
                    &string(&v, "file")?,
                    &string(&v, "hash")?,
                    &endpoint,
                    v["start"].as_f64().unwrap_or(0.0),
                    v["end"].as_f64(),
                )?
            }
            "playback_pause" => a.native_playback.pause(),
            "playback_stop" => a.native_playback.stop(),
            "playback_volume" => a
                .native_playback
                .set_volume(v["volume"].as_f64().ok_or("音量が必要です")?)?,
            "playback_seek" => a
                .native_playback
                .seek(v["position"].as_f64().ok_or("再生位置が必要です")?)?,
            "playback_state" => a.native_playback.snapshot(),
            _ => return Err("不明な再生操作です".into()),
        };
        return serde_json::to_value(result).map_err(|e| e.to_string());
    }

    pub(super) fn run_export(&self, action: &str, v: Value) -> Result<Value> {
        let v = if action == "export_blocks" {
            crate::export_settings::validate(&v)?
        } else {
            v
        };
        let (root, project) = {
            let mut a = self.lock_inner()?;
            if a.busy {
                return Err("処理中です".into());
            }
            let store = a.store.as_ref().ok_or("プロジェクトを開いてください")?;
            let pair = (store.root.clone(), store.project.clone());
            a.busy = true;
            a.job = "export".into();
            pair
        };
        let result = if action == "preview_blocks" {
            crate::export_blocks::preview_blocks(&root, &project, &v)
        } else {
            crate::export_blocks::export_blocks(&root, &project, &v)
        };
        let mut a = self.lock_inner()?;
        a.busy = false;
        a.job.clear();
        if action == "export_blocks" && result.is_ok() {
            let store = a.store.as_mut().ok_or("プロジェクトを開いてください")?;
            let previous = store.project.clone();
            store.project.export_settings = crate::export_settings::validate(&v)?;
            if let Err(error) = store.save() {
                store.project = previous;
                return Err(error);
            }
        }
        a.message = result.as_ref().err().cloned().unwrap_or_default();
        return result;
    }

    pub(super) fn open_output_folder(&self, v: Value) -> Result<Value> {
        let a = self.lock_inner()?;
        let store = a.store.as_ref().ok_or("プロジェクトを開いてください")?;
        let relative = v["directory"].as_str().unwrap_or("exports");
        let path = crate::export_blocks::explorer_folder(&store.root, relative)?;
        std::process::Command::new("explorer.exe")
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(Value::Null);
    }
}

// 旧トリムは途中削除の入力を解釈しない。範囲検証後の元音声確認を両操作で共有する。
pub(super) fn preview_take(store: &Store, action: &str, v: &Value) -> Result<Value> {
    let sid = string(v, "segment")?;
    let tid = string(v, "take")?;
    let start = v["start"].as_f64().ok_or("開始秒が必要です")?;
    let end = v["end"].as_f64().ok_or("終了秒が必要です")?;
    let edit = if action == "preview_take_edit" {
        let range = crate::take_trim::edit_range(
            start,
            end,
            v["cut_start"].as_f64(),
            v["cut_end"].as_f64(),
        )?;
        crate::take_trim::validate_edit(&store.project, &sid, &tid, range)?;
        Some(range)
    } else {
        crate::take_trim::validate(&store.project, &sid, &tid, start, end)?;
        None
    };
    let take = store
        .project
        .segments
        .iter()
        .find(|s| s.id == sid)
        .and_then(|s| s.takes.iter().find(|t| t.id == tid))
        .ok_or("テイクがありません")?;
    let input = safe(&store.root, &take.file)?;
    if hash_file(&input)? != take.hash {
        return Err("音声が変わっています".into());
    }
    let (clip, file) = match edit {
        Some(range) => crate::take_trim::preview_edit_wav(&store.root, &input, range)?,
        None => crate::take_trim::preview_wav(&store.root, &input, start, end)?,
    };
    Ok(json!({"file": file, "hash": hash_file(&clip)?}))
}

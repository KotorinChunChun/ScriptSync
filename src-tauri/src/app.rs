mod exchange;
mod media;
mod mutation;
mod recording;

use crate::{audio, domain::*, storage::*};
use audio_mixer_backend::windows::devices::{DeviceDirection, list_devices};
use serde_json::{Value, json};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

#[derive(Default)]
pub struct Inner {
    pub management_operations: usize,
    pub management_stopping: bool,
    pub cue_playback: crate::native_playback::NativePlayback,
    pub recording_error: Option<String>,
    pub native_playback: crate::native_playback::NativePlayback,
    pub machine_settings: crate::machine_settings::MachineSettings,
    pub exchange: Option<crate::exchange::ValidatedExchange>,
    pub auto_asr_queue: std::collections::VecDeque<crate::automatic_asr::Job>,
    pub auto_asr_running: bool,
    pub project_location: crate::project_location::ProjectLocation,
    pub stop_scheduled: bool,
    pub ui_last_seen: Option<std::time::Instant>,
    pub ui_interrupted: bool,
    pub queue_stop: Option<Arc<AtomicBool>>,
    pub media: std::collections::HashMap<String, std::path::PathBuf>,
    pub store: Option<Store>,
    pub busy: bool,
    pub job: String,
    pub message: String,
    pub peak: f32,
    pub elapsed: u64,
    pub recording_peaks: Vec<f32>,
    pub stop: Option<Arc<AtomicBool>>,
    pub cancel_recording: Option<Arc<AtomicBool>>,
}
#[derive(Clone, Default)]
pub struct App(pub Arc<Mutex<Inner>>);
pub fn string(v: &Value, key: &str) -> Result<String> {
    v[key]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| format!("{key} が必要です"))
}

// 明示パスがあればOS選択画面を使わず、同じ保存・取込処理を通す。
fn explicit_path(v: &Value, extensions: &[&str]) -> Result<Option<std::path::PathBuf>> {
    let Some(value) = v.get("path") else {
        return Ok(None);
    };
    let path = std::path::PathBuf::from(
        value
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("ファイルの絶対パスが必要です")?,
    );
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|ext| {
                extensions
                    .iter()
                    .any(|allowed| ext.eq_ignore_ascii_case(allowed))
            })
    {
        return Err("対象形式のファイルを絶対パスで指定してください".into());
    }
    Ok(Some(path))
}
pub fn segment<'a>(p: &'a mut Project, id: &str) -> Result<&'a mut Segment> {
    p.segments
        .iter_mut()
        .find(|s| s.id == id)
        .ok_or_else(|| "発話が見つかりません".into())
}
pub fn take_from_file(
    root: &std::path::Path,
    source: &std::path::Path,
    endpoint: String,
) -> Result<Take> {
    let (duration, peak) = audio::inspect(source)?;
    let tid = id();
    let file = format!("takes/{tid}/audio.wav");
    let path = safe(root, &file)?;
    write_new(&path, &std::fs::read(source).map_err(|e| e.to_string())?)?;
    Ok(Take {
        script_text: String::new(),
        trim_start: 0.0,
        trim_end: 0.0,
        id: tid,
        file,
        hash: hash_file(&path)?,
        status: "ready".into(),
        duration,
        peak,
        warning: if peak >= 0.999 {
            "クリッピングの可能性があります".into()
        } else if peak < 0.01 {
            "音量が小さいため試聴してください".into()
        } else {
            String::new()
        },
        created: now(),
        endpoint,
    })
}
impl App {
    fn lock_inner(&self) -> Result<std::sync::MutexGuard<'_, Inner>> {
        self.0.lock().map_err(|e| e.to_string())
    }

    pub fn snapshot(&self) -> Result<Value> {
        let a = self.lock_inner()?;
        Ok(
            json!({"project":a.store.as_ref().map(|s|&s.project),"root":a.store.as_ref().map(|s|s.root.to_string_lossy()),"busy":a.busy||a.queue_stop.is_some(),"job":a.job,"message":a.message,"peak":a.peak,"elapsed":a.elapsed,"recording_peaks":a.recording_peaks,"stop_scheduled":a.stop_scheduled,"recording_error":a.recording_error,"recording_asr_provider":a.machine_settings.settings.asr_provider,"script_export_ready_source_ids":a.store.as_ref().map(|s|crate::exchange::ready_source_ids(&s.project)).unwrap_or_default()}),
        )
    }
    pub fn dispatch(&self, action: &str, v: Value) -> Result<Value> {
        if let Some(result) = crate::text_improvement::dispatch(self, action, &v) {
            return result;
        }
        if let Some(result) = crate::cloud_upload::dispatch(self, action, &v) {
            return result;
        }
        if action.starts_with("playback_") {
            return self.run_playback(action, v);
        }
        if let Some(result) = crate::machine_settings::dispatch(self, action, &v) {
            return result;
        }
        match action {
            "exchange_inspect" => return self.inspect_exchange(v),
            "exchange_export" => return self.export_exchange(v),
            "exchange_merge" => return self.merge_exchange(v),
            _ => {}
        }
        if action == "script_validate_draft" {
            let a = self.lock_inner()?;
            let store = a.store.as_ref().ok_or("プロジェクトを開いてください")?;
            if v["project_id"]
                .as_str()
                .is_some_and(|id| id != store.project.id)
            {
                return Err("プロジェクトが変わりました".into());
            }
            let mut draft = store.project.clone();
            crate::script_sources::update_draft(&mut draft, &v)?;
            return Ok(
                json!({"generation":store.project.generation,"script_revision":store.project.script_revision}),
            );
        }
        if action == "close_project" || action == "save_project" {
            let mut a = self.lock_inner()?;
            if a.busy || a.auto_asr_running || a.queue_stop.is_some() {
                return Err("処理が終わってから操作してください".into());
            }
            if action == "close_project" {
                a.auto_asr_queue.clear();
                a.native_playback.close();
                a.cue_playback.close();
                a.recording_error = None;
                a.store = None;
                a.exchange = None;
                a.media.clear();
                a.message.clear();
            } else {
                a.store
                    .as_mut()
                    .ok_or("プロジェクトを開いてください")?
                    .save()?;
            }
            return Ok(Value::Null);
        }
        if action == "download_take" {
            return self.download_take(v);
        }
        if action == "ui_attach" {
            return Ok(json!({"recovering":crate::ui_session::attach(self)}));
        }
        if action == "ui_heartbeat" {
            return Ok(json!({"interrupted":crate::ui_session::heartbeat(self)}));
        }
        if action == "ui_detach" {
            crate::ui_session::lost(self);
            return Ok(Value::Null);
        }
        if action == "state" {
            return self.snapshot();
        }
        if action == "markdown_preview" {
            return Ok(json!({"lines":crate::markdown::parse(&string(&v,"text")?)?}));
        }
        if action == "markdown_drop" {
            let paths: Vec<String> =
                serde_json::from_value(v["paths"].clone()).map_err(|_| "ファイル一覧が必要です")?;
            return crate::markdown::read_dropped_files(&paths);
        }
        if action == "markdown_import" {
            if v.get("paths").is_some() {
                let paths: Vec<String> = serde_json::from_value(v["paths"].clone())
                    .map_err(|_| "ファイル一覧が必要です")?;
                return crate::markdown::read_dropped_files(&paths);
            }
            let Some(paths) = rfd::FileDialog::new()
                .add_filter("台本", &["md", "txt"])
                .pick_files()
            else {
                return Ok(Value::Null);
            };
            return crate::markdown::read_dropped_files(
                &paths
                    .iter()
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect::<Vec<_>>(),
            );
        }
        if matches!(action, "export_blocks" | "preview_blocks") {
            return self.run_export(action, v);
        }
        if action == "open_export_folder" {
            return self.open_output_folder(v);
        }
        if action == "diff" {
            let expected = string(&v, "expected")?;
            let observed = string(&v, "observed")?;
            let mut result = json!(crate::alignment::differences(&expected, &observed)?);
            let normalized: Vec<char> = normalize(&expected).chars().collect();
            let a = self.lock_inner()?;
            if let Some(s) = a.store.as_ref().and_then(|store| {
                store
                    .project
                    .segments
                    .iter()
                    .find(|s| Some(s.id.as_str()) == v["segment"].as_str())
            }) {
                for row in result.as_array_mut().unwrap() {
                    let start = row["expected_start"].as_u64().unwrap() as usize;
                    let end = row["expected_end"].as_u64().unwrap() as usize;
                    let mut candidates = Vec::new();
                    for m in &s.mappings {
                        let kana: Vec<char> = normalize(&m.kana).chars().collect();
                        if kana.is_empty() {
                            continue;
                        }
                        let hits: Vec<_> = normalized
                            .windows(kana.len())
                            .enumerate()
                            .filter(|(_, w)| *w == kana.as_slice())
                            .map(|(i, _)| i)
                            .collect();
                        if hits.iter().any(|&i| {
                            i <= start && start < i + kana.len() || i < end && end <= i + kana.len()
                        }) {
                            candidates.push(json!({"start":m.start,"end":m.end,"original":slice(&s.text,m.start,m.end)?,"kana":m.kana,"ambiguous":hits.len()!=1}));
                        }
                    }
                    row["source_candidates"] = json!(candidates);
                }
            }
            return Ok(result);
        }
        if action == "stop" {
            let delay = v["delay_seconds"].as_f64().unwrap_or(0.0);
            if !delay.is_finite() || !(0.0..=60.0).contains(&delay) {
                return Err("終了延長は0～60秒で指定してください".into());
            }
            let mut a = self.lock_inner()?;
            if delay > 0.0 && a.job == "recording" {
                if !a.stop_scheduled {
                    if let Some(stop) = a.stop.clone() {
                        a.stop_scheduled = true;
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_secs_f64(delay));
                            stop.store(true, Ordering::Release);
                        });
                    }
                }
                return Ok(json!(null));
            }
            if let Some(s) = &a.queue_stop {
                s.store(true, Ordering::Release);
            }
            if let Some(s) = &a.stop {
                s.store(true, Ordering::Release);
            }
            return Ok(json!(null));
        }
        if action == "cancel_record" {
            let a = self.lock_inner()?;
            if !a.busy || a.job != "recording" {
                return Err("録音中ではありません".into());
            }
            if let Some(cancel) = &a.cancel_recording {
                cancel.store(true, Ordering::Release);
            }
            if let Some(stop) = &a.stop {
                stop.store(true, Ordering::Release);
            }
            return Ok(json!(null));
        }
        if action == "devices" {
            return list_devices(DeviceDirection::Capture)
                .map(|d| json!(d))
                .map_err(|e| e.to_string());
        }
        if self.lock_inner()?.queue_stop.is_some() {
            return Err("一括処理中です。停止または完了を待ってください".into());
        }
        if action == "batch" {
            return self.batch(v);
        }
        if action == "record" {
            return self.record(v);
        }
        if action == "compare" {
            return self.compare(v);
        }
        if action == "asr" {
            return self.transcribe(v);
        }
        if action == "recording_asr" {
            self.enqueue_recording_asr(&string(&v, "segment")?, &string(&v, "take")?, true)?;
            return Ok(Value::Null);
        }
        let mut a = self.lock_inner()?;
        if a.busy && !(action == "recording_draft" && a.job == "recording") {
            return Err("処理中です。完了または停止を待ってください".into());
        }
        if action == "new" || action == "open" {
            let mut dialog = rfd::FileDialog::new();
            if let Some(directory) = a.project_location.directory.as_ref().filter(|p| p.is_dir()) {
                dialog = dialog.set_directory(directory);
            }
            let chosen = if action == "new" && v.get("path").is_some() {
                explicit_path(&v, &[PROJECT_FILE_EXTENSION])?
            } else if action == "open" && v.get("path").is_some() {
                let path = std::path::PathBuf::from(string(&v, "path")?);
                if !path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| {
                        ext.eq_ignore_ascii_case(PROJECT_FILE_EXTENSION)
                            || ext.eq_ignore_ascii_case("json")
                    })
                {
                    return Err("ScriptSyncプロジェクトを指定してください".into());
                }
                Some(path)
            } else if action == "new" {
                dialog
                    .set_title("新しいScriptSyncプロジェクトを保存")
                    .add_filter("ScriptSyncプロジェクト", &[PROJECT_FILE_EXTENSION])
                    .set_file_name("新しいプロジェクト.scriptsync")
                    .save_file()
            } else {
                dialog
                    .set_title("ScriptSyncプロジェクトを開く")
                    .add_filter("ScriptSyncプロジェクト", &[PROJECT_FILE_EXTENSION])
                    .add_filter("従来のScriptSyncプロジェクト", &["json"])
                    .pick_file()
            };
            if let Some(path) = chosen {
                let path = if action == "new" && path.extension().is_none() {
                    path.with_extension(PROJECT_FILE_EXTENSION)
                } else {
                    path
                };
                let store = if action == "new" {
                    Store::create_project_file(path.clone())?
                } else {
                    Store::open_project_file(path.clone())?
                };
                a.native_playback.close();
                a.cue_playback.close();
                a.recording_error = None;
                a.exchange = None;
                a.media.clear();
                a.store = Some(store);
                a.message = a
                    .project_location
                    .remember(&path)
                    .err()
                    .map(|e| format!("フォルダー設定を保存できませんでした: {e}"))
                    .unwrap_or_default();
            }
            return Ok(json!(null));
        }
        if action == "project_rename" {
            if a.auto_asr_running || !a.auto_asr_queue.is_empty() {
                return Err("文字起こしが終了してからプロジェクト名を変更してください".into());
            }
            let store = a.store.as_mut().ok_or("プロジェクトを開いてください")?;
            if v["project_id"].as_str() != Some(store.project.id.as_str())
                || v["base_generation"].as_u64() != Some(store.project.generation)
            {
                return Err("プロジェクトが更新されています。再度名前を変更してください".into());
            }
            let warning = store.rename_project(&string(&v, "name")?)?;
            let path = store.project_file.clone().unwrap();
            a.media.clear();
            a.message = warning.unwrap_or_default();
            if let Err(error) = a.project_location.remember(&path) {
                a.message = format!("名前変更は完了しました。保存先設定を更新できません: {error}");
            }
            return Ok(Value::Null);
        }
        if action == "take_move_to_source" && (a.auto_asr_running || !a.auto_asr_queue.is_empty()) {
            return Err("文字起こしが終了してからテイクを移動してください".into());
        }
        let store = a.store.as_mut().ok_or("プロジェクトを開いてください")?;
        if action == "take_move_to_source"
            && (v["project_id"].as_str() != Some(store.project.id.as_str())
                || v["base_generation"].as_u64() != Some(store.project.generation)
                || v["base_revision"].as_u64() != Some(store.project.script_revision))
        {
            return Err("台本またはテイクが更新されています。開き直して確認してください".into());
        }
        if action.starts_with("script_")
            && v["project_id"]
                .as_str()
                .is_some_and(|id| id != store.project.id)
        {
            return Err("編集中のプロジェクトが変更されました".into());
        }
        if action == "script_state" {
            return Ok(crate::script_sources::snapshot(&store.project));
        }
        if action == "archive_purge" {
            if v["project_id"]
                .as_str()
                .is_some_and(|id| id != store.project.id)
            {
                return Err("プロジェクトが変更されています".into());
            }
            if v["base_generation"]
                .as_u64()
                .is_some_and(|generation| generation != store.project.generation)
            {
                return Err("プロジェクトが更新されています。再読込してください".into());
            }
            let source = v["source_id"].as_str();
            let target = source
                .or_else(|| v["segment"].as_str())
                .ok_or("消去対象が必要です")?;
            return crate::archive::purge_target(
                store,
                target,
                source.is_some(),
                v["confirmed"].as_bool().unwrap_or(false),
            );
        }
        if action == "archive_purge_active" {
            if v["project_id"]
                .as_str()
                .is_some_and(|id| id != store.project.id)
            {
                return Err("プロジェクトが変更されています".into());
            }
            if v["base_generation"]
                .as_u64()
                .is_some_and(|generation| generation != store.project.generation)
            {
                return Err("プロジェクトが更新されています。再読込してください".into());
            }
            let target = v["segment"].as_str().ok_or("消去対象が必要です")?;
            return crate::archive::purge_active_segment(
                store,
                target,
                v["confirmed"].as_bool().unwrap_or(false),
            );
        }
        if action == "archive_override" {
            if v["project_id"]
                .as_str()
                .is_some_and(|id| id != store.project.id)
            {
                return Err("プロジェクトが変更されています".into());
            }
            if v["base_generation"]
                .as_u64()
                .is_some_and(|generation| generation != store.project.generation)
            {
                return Err("プロジェクトが更新されています。再読込してください".into());
            }
            return crate::archive::override_mappings(store, &v);
        }
        if action == "audio" {
            let file = string(&v, "file")?;
            let hash = string(&v, "hash")?;
            let path = crate::media::prepared(&store.root, &file, &hash)?;
            let token = id();
            a.media.clear();
            a.media.insert(token.clone(), path);
            return Ok(json!(format!("http://scriptsync-audio.localhost/{token}")));
        }
        if action == "preview_take_join" {
            return crate::take_join::preview(store, &v);
        }
        if action == "join_takes" {
            let result = crate::take_join::save(store, &v)?;
            a.message = "前後のテイクを結合し、新しい未採用テイクを追加しました".into();
            return Ok(result);
        }
        if matches!(action, "preview_take_trim" | "preview_take_edit") {
            return media::preview_take(store, action, &v);
        }
        if action == "duration_summary" {
            return crate::export_blocks::duration_summary(&store.project, &v);
        }
        if action == "export" {
            let result = audio::assemble(&store.root, &store.project)?;
            a.message = "完成WAVをexportsへ保存しました".into();
            return Ok(result);
        }
        if action == "report" {
            return crate::speech::report(store);
        }
        if action == "talk_export" {
            return crate::talk_project::export(store, &v);
        }
        if action == "talk_inspect" {
            let chosen = if v.get("path").is_some() {
                explicit_path(&v, &["tstprj"])?
            } else {
                rfd::FileDialog::new()
                    .add_filter("Talkプロジェクト", &["tstprj"])
                    .pick_file()
            };
            let Some(path) = chosen else {
                return Ok(Value::Null);
            };
            return crate::talk_project::inspect_file(&path);
        }
        if action == "rules_export" {
            return crate::rules::export(store);
        }
        if action == "waveform" {
            let file = string(&v, "file")?;
            let path = safe(&store.root, &file)?;
            if hash_file(&path)? != string(&v, "hash")? {
                return Err("音声が変わっています".into());
            }
            return crate::editing::waveform(&path);
        }
        if action == "preview_edit" {
            return crate::editing::preview(store, &v);
        }
        if action == "revision_preview" {
            return crate::editing::revision_preview(&store.project, &string(&v, "text")?);
        }
        let mutation::SavedChange {
            response,
            transcription: enqueue_asr_after_save,
        } = mutation::persist(store, action, v)?;
        a.message = "保存しました".into();
        drop(a);
        if let Some((sid, tid)) = enqueue_asr_after_save {
            // 加工済みWAVの保存を確定してから認識を予約する。予約失敗で音声を巻き戻さない。
            let _ = self.enqueue_recording_asr(&sid, &tid, false);
        }
        Ok(response)
    }
}

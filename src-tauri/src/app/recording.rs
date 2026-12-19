//! 録音開始から保存、失敗時の仮テイク回収までを管理する。

use super::*;

use audio_mixer_backend::windows::microphone_recording::{
    MicrophoneRecordingRequest, record_microphone_to_wav_controlled,
};

impl App {
    pub(super) fn record(&self, v: Value) -> Result<Value> {
        self.record_with_resolver(v, |endpoint| {
            crate::native_playback::resolve_selected_endpoint(endpoint, DeviceDirection::Capture)
        })
    }
    fn record_with_resolver(
        &self,
        v: Value,
        resolve: impl FnOnce(&str) -> Result<String>,
    ) -> Result<Value> {
        let mut a = self.lock_inner()?;
        if a.busy {
            return Err("処理中です".into());
        }
        let sid = string(&v, "segment")?;
        a.recording_error = None;
        let endpoint = match resolve(&a.machine_settings.settings.capture_endpoint) {
            Ok(endpoint) => endpoint,
            Err(error) => {
                a.recording_error = Some(error.clone());
                return Err(error);
            }
        };
        let store = a.store.as_mut().ok_or("プロジェクトを開いてください")?;
        let tid = id();
        let file = format!("takes/{tid}/audio.wav");
        let path = safe(&store.root, &file)?;
        let root = store.root.clone();
        let script_text = segment(&mut store.project, &sid)?.text.clone();
        segment(&mut store.project, &sid)?.takes.push(Take {
            script_text,
            trim_start: 0.0,
            trim_end: 0.0,
            id: tid.clone(),
            file,
            hash: String::new(),
            status: "recording".into(),
            duration: 0.0,
            peak: 0.0,
            warning: String::new(),
            created: now(),
            endpoint: endpoint.clone(),
        });
        // 仮テイクはメモリー内だけに置き、録音成功時に初めて保存する。
        let stop = Arc::new(AtomicBool::new(false));
        let cancel = Arc::new(AtomicBool::new(false));
        a.stop = Some(stop.clone());
        a.stop_scheduled = false;
        a.cancel_recording = Some(cancel.clone());
        a.busy = true;
        a.job = "recording".into();
        a.recording_peaks.clear();
        a.elapsed = 0;
        a.peak = 0.0;
        a.message = "録音準備中…停止すると保存します".into();
        let app = self.clone();
        std::thread::spawn(move || {
            let request = MicrophoneRecordingRequest::new(endpoint, path.clone(), 5 * 60 * 1000);
            let result =
                record_microphone_to_wav_controlled(&request, &stop, |peak, _, elapsed| {
                    if let Ok(mut a) = app.0.lock() {
                        a.peak = peak;
                        a.elapsed = elapsed;
                        let bin = (elapsed / 100).min(3000) as usize;
                        a.recording_peaks.resize(bin + 1, 0.0);
                        a.recording_peaks[bin] = a.recording_peaks[bin].max(peak);
                        a.message = "録音中".into();
                    }
                })
                .map_err(|e| e.to_string());
            if let Ok(mut state) = app.0.lock() {
                state.job = "saving".into();
            }
            // 波形処理・ハッシュ計算中は状態取得のロックを保持しない。
            let result = result.and_then(|report| {
                if cancel.load(Ordering::Acquire) {
                    return Ok((report, 0.0, 0.0, String::new()));
                }
                json_new(&safe(&root, &format!("takes/{tid}/capture.json"))?, &report)?;
                let (duration, peak) = audio::clean_recording(&path)?;
                let hash = hash_file(&path)?;
                Ok((report, duration, peak, hash))
            });
            let mut a = app.0.lock().unwrap();
            let outcome = (|| -> Result<()> {
                let store = a.store.as_mut().ok_or("保存先がありません")?;
                if cancel.load(Ordering::Acquire) {
                    let segment = segment(&mut store.project, &sid)?;
                    segment.takes.retain(|take| take.id != tid);
                    if segment.selected.as_deref() == Some(&tid) {
                        segment.selected = None;
                    }
                    store.save()?;
                    if let Some(folder) = path.parent() {
                        let _ = std::fs::remove_dir_all(folder);
                    }
                    return Ok(());
                }
                let (report, duration, peak, hash) =
                    recording_result_or_preserve(store, &sid, &tid, &path, result)?;
                let t = segment(&mut store.project, &sid)?
                    .takes
                    .iter_mut()
                    .find(|t| t.id == tid)
                    .ok_or("テイクがありません")?;
                {
                    t.duration = duration;
                    t.peak = peak;
                    t.hash = hash;
                    t.status = "ready".into();
                    let mut warnings = Vec::new();
                    let d = &report.wasapi;
                    if d.data_discontinuity_count > 0 || d.missing_device_frames > 0 {
                        warnings.push(format!(
                            "WASAPI不連続 {}回、欠落 {}フレーム、補償した無音 {:.1} ms",
                            d.data_discontinuity_count,
                            d.missing_device_frames,
                            d.compensated_internal_frames as f64 / 48.0
                        ));
                    }
                    if report.capture_ring_dropped_samples > 0
                        || report.writer_ring_dropped_samples > 0
                    {
                        warnings.push(format!(
                            "リングバッファ欠落：転送 {} samples／書込 {} samples",
                            report.capture_ring_dropped_samples, report.writer_ring_dropped_samples
                        ));
                    }
                    if d.timestamp_error_count > 0 {
                        warnings.push(format!("時刻情報エラー {}回", d.timestamp_error_count));
                    }
                    let difference = report
                        .elapsed_duration_ms
                        .abs_diff(report.wav.audio_duration_ms);
                    if difference > 100 {
                        warnings.push(format!(
                            "端部カット前の音声長と経過時間の差 {} ms",
                            difference
                        ));
                    }
                    let quality = !warnings.is_empty();
                    if d.startup_discontinuity_count > 0 {
                        warnings.push(format!(
                            "開始時の通知 {}回（継続中の不連続とは別）",
                            d.startup_discontinuity_count
                        ));
                    }

                    if t.peak >= 0.999 {
                        warnings.push("クリッピングの可能性".into());
                    } else if t.peak < 0.01 {
                        warnings.push("音量が小さいため確認してください".into());
                    }
                    t.warning = format!(
                        "{}{}",
                        if quality { "要確認：" } else { "" },
                        warnings.join("\n")
                    );
                }
                store.save()
            })();
            a.busy = false;
            a.job.clear();
            a.stop = None;
            a.stop_scheduled = false;
            let cancelled = a
                .cancel_recording
                .as_ref()
                .is_some_and(|cancel| cancel.load(Ordering::Acquire));
            a.cancel_recording = None;
            a.peak = 0.0;
            let saved_ok = outcome.is_ok() && !cancelled;
            a.recording_error = outcome.as_ref().err().cloned();
            a.message = outcome.err().unwrap_or_else(|| {
                if cancelled {
                    "録音を取り消しました".into()
                } else {
                    "録音を保存しました。テイクの状態を確認してください".into()
                }
            });
            drop(a);
            if saved_ok {
                // 音声保存後に認識を予約する。認識失敗を録音失敗にしない。
                let _ = app.enqueue_recording_asr(&sid, &tid, false);
            }
        });
        Ok(json!(null))
    }
}

fn remove_provisional_take(project: &mut Project, sid: &str, tid: &str) -> Result<()> {
    let segment = segment(project, sid)?;
    segment.takes.retain(|take| take.id != tid);
    if segment.selected.as_deref() == Some(tid) {
        segment.selected = None;
    }
    Ok(())
}

/// 収録・後処理の失敗はテイク一覧へ残さず、実音声は復旧用に保持する。
fn recording_result_or_preserve<T>(
    store: &mut Store,
    sid: &str,
    tid: &str,
    path: &std::path::Path,
    result: Result<T>,
) -> Result<T> {
    match result {
        Ok(value) => Ok(value),
        Err(mut error) => {
            if path.is_file() {
                error.push_str(&format!(
                    "\n収録済み音声は復旧用に保持しています：{}",
                    path.display()
                ));
            }
            remove_provisional_take(&mut store.project, sid, tid)?;
            // 録音中の原稿編集で保存された仮テイクも最新世代から除く。
            if let Err(save_error) = store.save() {
                error.push_str(&format!("\n失敗テイクの除外を保存できません：{save_error}"));
            }
            Err(error)
        }
    }
}

#[cfg(test)]
mod recording_failure_tests {
    use super::*;
    #[test]
    fn automation_paths_require_absolute_paths_and_expected_formats() {
        assert!(explicit_path(&json!({}), &["wav"]).unwrap().is_none());
        assert!(explicit_path(&json!({"path":"relative.wav"}), &["wav"]).is_err());
        let wav = std::env::temp_dir().join("scriptsync-automation.WAV");
        assert_eq!(
            explicit_path(&json!({"path":wav}), &["wav"])
                .unwrap()
                .unwrap(),
            wav
        );
        assert!(explicit_path(&json!({"path":wav.with_extension("exe")}), &["wav"]).is_err());
        assert!(explicit_path(&json!({"path":null}), &["wav"]).is_err());
    }
    #[test]
    fn postprocess_failure_removes_take_but_preserves_captured_audio() {
        let root = std::env::temp_dir().join(format!("scriptsync-postprocess-failure-{}", id()));
        let mut store = Store::open(root.clone(), true).unwrap();
        let mut row = Segment::new("収録後処理の失敗試験".into());
        let sid = row.id.clone();
        let tid = id();
        let file = format!("takes/{tid}/audio.wav");
        let path = safe(&root, &file).unwrap();
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        // 正常なPCM WAVだが、録音後処理が要求するFloat32ではないため確実に失敗する。
        let mut writer = hound::WavWriter::create(
            &path,
            hound::WavSpec {
                channels: 1,
                sample_rate: 48000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for sample in [0i16, 100, 0, -100] {
            writer.write_sample(sample).unwrap();
        }
        writer.finalize().unwrap();
        let original_hash = hash_file(&path).unwrap();
        row.takes.push(Take {
            id: tid.clone(),
            file,
            hash: String::new(),
            status: "recording".into(),
            duration: 0.0,
            peak: 0.0,
            warning: String::new(),
            created: now(),
            endpoint: "fixture".into(),
            script_text: row.text.clone(),
            trim_start: 0.0,
            trim_end: 0.0,
        });
        store.project.segments.push(row);
        store.save().unwrap();
        let failed = audio::clean_recording(&path);
        assert!(failed.is_err());
        let error =
            recording_result_or_preserve(&mut store, &sid, &tid, &path, failed).unwrap_err();
        assert!(error.contains("復旧用に保持"));
        assert!(error.contains(&path.display().to_string()));
        assert!(store.project.segments[0].takes.is_empty());
        assert_eq!(hash_file(&path).unwrap(), original_hash);
        drop(store);
        let saved = Store::open(root.clone(), false).unwrap();
        assert!(saved.project.segments[0].takes.is_empty());
        assert_eq!(hash_file(&path).unwrap(), original_hash);
        drop(saved);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn missing_default_microphone_reports_error_without_creating_take() {
        let app = App::default();
        let result = app.record_with_resolver(json!({"segment":"fixture"}), |endpoint| {
            assert_eq!(endpoint, "");
            Err("既定マイクがありません".into())
        });
        assert_eq!(result.unwrap_err(), "既定マイクがありません");
        let state = app.snapshot().unwrap();
        assert_eq!(state["recording_error"], "既定マイクがありません");
        assert_eq!(state["busy"], false);
    }
    #[test]
    fn asynchronous_start_failure_removes_only_new_take_and_releases_busy() {
        let root = std::env::temp_dir().join(format!("scriptsync-record-failure-{}", id()));
        let mut store = Store::open(root.clone(), true).unwrap();
        let row = Segment::new("機器を使わない失敗試験".into());
        let sid = row.id.clone();
        store.project.segments.push(row);
        store.save().unwrap();
        let app = App::default();
        app.0.lock().unwrap().store = Some(store);
        app.record_with_resolver(json!({"segment":sid}), |_| {
            Ok("scriptsync-nonexistent-fixture-endpoint".into())
        })
        .unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while app.0.lock().unwrap().busy {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let state = app.snapshot().unwrap();
        assert!(state["recording_error"].is_string());
        assert_eq!(
            state["project"]["segments"][0]["takes"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert!(app.0.lock().unwrap().stop.is_none());
        drop(app);
        let saved = Store::open(root.clone(), false).unwrap();
        assert!(saved.project.segments[0].takes.is_empty());
        drop(saved);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn removing_failed_capture_preserves_existing_take_and_selection() {
        let mut project = Project::new("録音失敗の検証".into());
        let mut row = Segment::new("検証用の原稿".into());
        let good = Take {
            id: id(),
            file: "takes/existing/audio.wav".into(),
            hash: "a".repeat(64),
            status: "ready".into(),
            duration: 1.0,
            peak: 0.2,
            warning: String::new(),
            created: now(),
            endpoint: "existing-mic".into(),
            script_text: row.text.clone(),
            trim_start: 0.0,
            trim_end: 0.0,
        };
        row.selected = Some(good.id.clone());
        row.takes.push(good.clone());
        let mut pending = good.clone();
        pending.id = id();
        pending.status = "recording".into();
        pending.hash.clear();
        let tid = pending.id.clone();
        row.takes.push(pending);
        let sid = row.id.clone();
        project.segments.push(row);
        remove_provisional_take(&mut project, &sid, &tid).unwrap();
        let row = &project.segments[0];
        assert_eq!(row.takes.len(), 1);
        assert_eq!(
            serde_json::to_value(&row.takes[0]).unwrap(),
            serde_json::to_value(&good).unwrap()
        );
        assert_eq!(row.selected.as_deref(), Some(good.id.as_str()));
    }
}

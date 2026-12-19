//! プロジェクト変更の保存境界。失敗時は元に戻し、保存後の認識予約は呼出側に返す。

use super::*;

pub(super) struct SavedChange {
    pub(super) response: Value,
    pub(super) transcription: Option<(String, String)>,
}

fn note_target<'a>(project: &'a mut Project, v: &Value) -> Result<(&'a mut Segment, String)> {
    let s = segment(project, &string(v, "segment")?)?;
    let tid = string(v, "take")?;
    if !s.takes.iter().any(|t| t.id == tid) {
        return Err("テイクがありません".into());
    }
    Ok((s, tid))
}

fn refresh_comparisons(project: &mut Project) {
    for s in &mut project.segments {
        let source = hash_bytes(s.text.as_bytes());
        let reference = s
            .selected_take()
            .map(|t| hash_bytes(format!("{}:{}", t.hash, s.kana).as_bytes()))
            .unwrap_or_default();
        let c = corrected(s).unwrap_or_default();
        for r in &mut s.comparisons {
            r.stale = r.source_hash != source
                || r.reference_hash != reference
                || r.variants.iter().any(|v| v.label == "C" && v.text != c)
                || (!r.correction_hash.is_empty() && r.correction_hash != hash_bytes(c.as_bytes()));
        }
    }
}

pub(super) fn persist(store: &mut Store, action: &str, v: Value) -> Result<SavedChange> {
    let previous = store.project.clone();
    let mut deleted_take_folder = None;
    let mut enqueue_asr_after_save = None;
    let result = (|| -> Result<()> {
        match action {
            "rule_create" | "rule_validate" | "rule_decide" => {
                crate::rules::mutate(store, action, &v)?
            }
            "split" | "merge" | "revise_script" | "restore_segment" => {
                crate::editing::edit_script(&mut store.project, action, &v)?
            }
            "gain" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let gain = v["gain_db"].as_f64().ok_or("音量が必要です")?;
                if !gain.is_finite() || !(-36.0..=24.0).contains(&gain) {
                    return Err("音量は-36～24 dBです".into());
                }
                s.gain_db = gain;
            }
            "trim_take" => {
                let sid = string(&v, "segment")?;
                let tid = string(&v, "take")?;
                let edit = crate::take_trim::edit_range(
                    v["start"].as_f64().ok_or("開始秒が必要です")?,
                    v["end"].as_f64().ok_or("終了秒が必要です")?,
                    v["cut_start"].as_f64(),
                    v["cut_end"].as_f64(),
                )?;
                crate::take_trim::save_edit(&store.root, &mut store.project, &sid, &tid, edit)?;
                enqueue_asr_after_save = Some((sid, tid));
            }
            "take_unselect" => {
                crate::script_sources::cancel_take_selection(
                    &mut store.project,
                    &string(&v, "segment")?,
                )?;
            }
            "take_move_to_source" => {
                crate::script_sources::move_take_to_source(
                    &mut store.project,
                    &string(&v, "segment")?,
                    &string(&v, "take")?,
                    &string(&v, "target_segment_id")?,
                )?;
            }
            "take_note" => {
                let (s, tid) = note_target(&mut store.project, &v)?;
                s.take_notes.insert(
                    tid.clone(),
                    TakeNote {
                        score: s.take_notes.get(&tid).and_then(|note| note.score),
                        memo: string(&v, "memo")?,
                        favorite: v["favorite"].as_bool().unwrap_or(false),
                    },
                );
            }
            "take_score" => {
                let score = if v["score"].is_null() {
                    None
                } else {
                    let n = v["score"]
                        .as_u64()
                        .filter(|n| *n <= 100 && *n % 10 == 0)
                        .ok_or("評価は未評価または0～100点の10点刻みで指定してください")?;
                    Some(n as u8)
                };
                let (s, tid) = note_target(&mut store.project, &v)?;
                s.take_notes.entry(tid).or_default().score = score;
            }
            "delete_take" => {
                let sid = string(&v, "segment")?;
                let tid = string(&v, "take")?;
                let s = segment(&mut store.project, &sid)?;
                let index = s
                    .takes
                    .iter()
                    .position(|take| take.id == tid)
                    .ok_or("テイクがありません")?;
                let file = s.takes[index].file.clone();
                let folder = safe(&store.root, &file)?
                    .parent()
                    .ok_or("テイク保存先が不正です")?
                    .to_path_buf();
                s.takes.remove(index);
                s.take_notes.remove(&tid);
                if s.selected.as_deref() == Some(&tid) {
                    s.selected = None;
                    s.needs_review = true;
                    s.confirmed = false;
                }
                deleted_take_folder = Some(folder);
            }
            "export_settings" => {
                store.project.export_settings = crate::export_settings::validate(&v["settings"])?;
            }
            "markdown_commit" => {
                crate::markdown::commit(&mut store.project, &v)?;
            }
            "recording_draft" => crate::script_sources::recording_draft(&mut store.project, &v)?,
            "recording_feedback" => {
                crate::script_sources::recording_feedback(&mut store.project, &v)?
            }
            "script_draft" => crate::script_sources::update_draft(&mut store.project, &v)?,
            "script_commit" => {
                // 新規原稿も確定と同じトランザクションで登録する。
                crate::script_sources::update_draft(&mut store.project, &v)?;
                crate::script_sources::commit(&mut store.project, &v)?;
                if let Some(feedback) = v["feedback"].as_array() {
                    for item in feedback {
                        if let Some(s) = store
                            .project
                            .segments
                            .iter_mut()
                            .find(|s| Some(s.id.as_str()) == item["id"].as_str())
                        {
                            if s.recording_draft.as_deref() == item["text"].as_str() {
                                s.recording_draft = None;
                            }
                        }
                    }
                }
            }
            "script_insert_empty" => crate::script_sources::insert_empty(&mut store.project, &v)?,
            "script_rebind_legacy" => crate::script_sources::rebind_legacy(&mut store.project, &v)?,
            "append" | "import_script" => {
                let text = if action == "import_script" {
                    let chosen = if v.get("path").is_some() {
                        explicit_path(&v, &["txt", "md"])?
                    } else {
                        rfd::FileDialog::new()
                            .add_filter("台本", &["txt", "md"])
                            .pick_file()
                    };
                    let Some(path) = chosen else {
                        return Ok(());
                    };
                    std::fs::read_to_string(path).map_err(|e| e.to_string())?
                } else {
                    string(&v, "text")?
                };
                let lines: Vec<_> = text
                    .lines()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if lines.is_empty() {
                    return Err("台本が空です".into());
                }
                if store.project.segments.len() + lines.len() > 1000 {
                    return Err("台本は1000発話以内に分割してください".into());
                }
                for line in lines {
                    store.project.segments.push(Segment::new(line.into()));
                }
            }
            "import_audio" => {
                let sid = string(&v, "segment")?;
                let chosen = if v.get("path").is_some() {
                    explicit_path(&v, &["wav"])?
                } else {
                    rfd::FileDialog::new()
                        .add_filter("音声 WAV", &["wav"])
                        .pick_file()
                };
                let Some(path) = chosen else {
                    return Ok(());
                };
                let mut take = take_from_file(&store.root, &path, "import".into())?;
                take.script_text = segment(&mut store.project, &sid)?.text.clone();
                segment(&mut store.project, &sid)?.takes.push(take);
            }
            "edit" => {
                let sid = string(&v, "segment")?;
                let s = segment(&mut store.project, &sid)?;
                let text = string(&v, "text")?;
                if text.trim().is_empty() {
                    return Err("原稿が空です".into());
                }
                if s.source_text.is_empty() {
                    s.source_text = s.text.clone();
                }
                if s.text != text {
                    s.needs_review = true;
                    s.text = text;
                    s.revision += 1;
                    s.confirmed = false;
                    s.mappings.clear();
                    s.corrections.clear();
                    s.kana.clear();
                    s.selected = None;
                }
                s.skip = v["skip"].as_bool().unwrap_or(false);
                for key in ["trim_start", "trim_end", "gap"] {
                    let n = v[key].as_f64().unwrap_or(0.0);
                    if !n.is_finite() || n < 0.0 || n > 3600.0 {
                        return Err("時間が不正です".into());
                    }
                    match key {
                        "trim_start" => s.trim_start = n,
                        "trim_end" => s.trim_end = n,
                        _ => s.gap = n,
                    };
                }
            }
            "move" => {
                let sid = string(&v, "segment")?;
                let index = store
                    .project
                    .segments
                    .iter()
                    .position(|s| s.id == sid)
                    .ok_or("発話がありません")?;
                let target = index as i64 + v["delta"].as_i64().unwrap_or(0);
                if target >= 0 && (target as usize) < store.project.segments.len() {
                    store.project.segments.swap(index, target as usize);
                }
            }
            "select" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let tid = string(&v, "take")?;
                let t = s
                    .takes
                    .iter()
                    .find(|t| t.id == tid && t.status == "ready")
                    .ok_or("採用できないテイクです")?;
                if hash_file(&safe(&store.root, &t.file)?)? != t.hash {
                    return Err("音声が変わっています".into());
                }
                s.selected = Some(tid);
                s.needs_review = false;
                s.confirmed = false;
                s.trim_start = 0.0;
                s.trim_end = 0.0;
            }
            "reference" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                s.kana = string(&v, "kana")?;
                s.mappings =
                    serde_json::from_value(v["mappings"].clone()).map_err(|e| e.to_string())?;
                s.mappings.sort_by_key(|m| m.start);
                validate_reference(s)?;
                s.confirmed = true;
            }
            "mapping" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let start = v["start"].as_u64().ok_or("開始位置が必要です")? as usize;
                let end = v["end"].as_u64().ok_or("終了位置が必要です")? as usize;
                slice(&s.text, start, end)?;
                let kana = string(&v, "replacement")?;
                if kana.trim().is_empty()
                    || s.mappings.iter().any(|m| start < m.end && end > m.start)
                {
                    return Err("読みが空または範囲が重複しています".into());
                }
                s.mappings.push(Mapping { start, end, kana });
                s.mappings.sort_by_key(|m| m.start);
                s.confirmed = false;
            }
            "clear_mappings" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                s.mappings.clear();
                s.confirmed = false;
            }
            "correction" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let start = v["start"].as_u64().ok_or("開始位置が必要です")? as usize;
                let end = v["end"].as_u64().ok_or("終了位置が必要です")? as usize;
                let original = slice(&s.text, start, end)?;
                let replacement = string(&v, "replacement")?;
                if replacement.trim().is_empty() {
                    return Err("置換する読みが必要です".into());
                }
                s.corrections.push(Correction {
                    id: id(),
                    start,
                    end,
                    original,
                    replacement,
                    decision: "pending".into(),
                });
            }
            "decide" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let cid = string(&v, "id")?;
                let decision = string(&v, "decision")?;
                if !["accepted", "rejected", "pending"].contains(&decision.as_str()) {
                    return Err("判断が不正です".into());
                }
                s.corrections
                    .iter_mut()
                    .find(|c| c.id == cid)
                    .ok_or("補正がありません")?
                    .decision = decision;
                corrected(s)?;
            }
            "transcript" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let rid = string(&v, "run")?;
                let vid = string(&v, "variant")?;
                let run = s
                    .comparisons
                    .iter_mut()
                    .find(|r| r.id == rid)
                    .ok_or("比較がありません")?;
                run.variants
                    .iter_mut()
                    .find(|x| x.id == vid)
                    .ok_or("音声がありません")?
                    .transcript = string(&v, "text")?;
            }
            "rate" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let rid = string(&v, "run")?;
                let vid = string(&v, "variant")?;
                let rating: Rating =
                    serde_json::from_value(v["rating"].clone()).map_err(|e| e.to_string())?;
                for n in [
                    rating.accuracy,
                    rating.naturalness,
                    rating.accent,
                    rating.rhythm,
                    rating.emotion,
                ]
                .into_iter()
                .flatten()
                {
                    if !(1..=5).contains(&n) {
                        return Err("採点は1～5または未採点です".into());
                    }
                }
                let run = s
                    .comparisons
                    .iter_mut()
                    .find(|r| r.id == rid)
                    .ok_or("比較がありません")?;
                let variant = run
                    .variants
                    .iter_mut()
                    .find(|x| x.id == vid && x.status == "succeeded")
                    .ok_or("生成済み音声がありません")?;
                if hash_file(&safe(&store.root, &variant.file)?)? != variant.hash {
                    return Err("採点対象の音声が変わっています".into());
                }
                variant.rating = Some(rating);
            }
            "reveal" => {
                let s = segment(&mut store.project, &string(&v, "segment")?)?;
                let rid = string(&v, "run")?;
                s.comparisons
                    .iter_mut()
                    .find(|r| r.id == rid)
                    .ok_or("比較がありません")?
                    .revealed = true;
            }
            _ => return Err("未対応の操作です".into()),
        }
        refresh_comparisons(&mut store.project);
        store.save()
    })();
    if let Err(e) = result {
        store.project = previous;
        return Err(e);
    }
    if let Some(folder) = deleted_take_folder {
        if let Err(error) = std::fs::remove_dir_all(folder) {
            store.project = previous;
            store.save()?;
            return Err(format!("テイク音声を削除できません: {error}"));
        }
    }
    let saved = json!({"generation":store.project.generation,"script_revision":store.project.script_revision});
    let response = if matches!(
        action,
        "recording_feedback"
            | "recording_draft"
            | "script_draft"
            | "script_commit"
            | "script_insert_empty"
            | "script_rebind_legacy"
    ) {
        saved
    } else {
        Value::Null
    };
    Ok(SavedChange {
        response,
        transcription: enqueue_asr_after_save,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_take_never_creates_a_note() {
        let mut project = Project::new("メモの対象確認".into());
        let s = Segment::new("合成台本".into());
        let payload = json!({"segment":s.id,"take":"absent"});
        project.segments.push(s);
        assert_eq!(
            note_target(&mut project, &payload).err().unwrap(),
            "テイクがありません"
        );
        assert!(project.segments[0].take_notes.is_empty());
    }

    #[test]
    fn stale_comparisons_follow_the_text_without_removing_history() {
        let mut project = Project::new("比較履歴の検証".into());
        let mut s = Segment::new("初稿".into());
        let row: Comparison = serde_json::from_value(json!({
            "id":"prior", "source_hash":hash_bytes(s.text.as_bytes()), "reference_hash":"",
            "variants":[], "order":[], "revealed":true, "created":0
        }))
        .unwrap();
        s.comparisons.push(row);
        project.segments.push(s);
        for (text, stale) in [("初稿", false), ("変更後", true), ("初稿", false)] {
            project.segments[0].text = text.into();
            refresh_comparisons(&mut project);
            let rows = &project.segments[0].comparisons;
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].id, "prior");
            assert!(rows[0].revealed);
            assert_eq!(rows[0].stale, stale);
        }
    }
}

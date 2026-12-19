//! 交換ファイルの選択、検証済みデータの保持と取り込み。

use super::*;

impl App {
    pub(super) fn inspect_exchange(&self, v: Value) -> Result<Value> {
        let path = if let Some(path) = v["path"].as_str() {
            std::path::PathBuf::from(path)
        } else {
            let Some(path) = rfd::FileDialog::new()
                .add_filter("Web交換ZIP", &["zip"])
                .pick_file()
            else {
                return Ok(Value::Null);
            };
            path
        };
        let inspected = crate::exchange::inspect_zip(&path, v["password"].as_str())?;
        let summary = inspected.summary();
        let mut a = self.lock_inner()?;
        if a.busy {
            return Err("処理中です".into());
        }
        a.store.as_ref().ok_or("プロジェクトを開いてください")?;
        a.exchange = Some(inspected);
        return Ok(summary);
    }

    pub(super) fn export_exchange(&self, v: Value) -> Result<Value> {
        let project = {
            let a = self.lock_inner()?;
            let project = &a
                .store
                .as_ref()
                .ok_or("プロジェクトを開いてください")?
                .project;
            crate::exchange::validate_export_request(project, &v)?;
            project.clone()
        };
        let path = if v.get("path").is_some() {
            explicit_path(&v, &["zip"])?
        } else {
            rfd::FileDialog::new()
                .add_filter("Web交換ZIP", &["zip"])
                .set_file_name("台本.zip")
                .save_file()
        };
        let Some(path) = path else {
            return Ok(Value::Null);
        };
        crate::exchange::export_script(
            &project,
            &string(&v, "source_id")?,
            &path,
            &string(&v, "exported_at")?,
        )?;
        return Ok(json!({"path":path}));
    }

    pub(super) fn merge_exchange(&self, v: Value) -> Result<Value> {
        let mut a = self.lock_inner()?;
        if a.busy {
            return Err("処理中です".into());
        }
        let exchange = a.exchange.take().ok_or("ZIPを選び直してください")?;
        let result = (|| {
            if Some(exchange.token.as_str()) != v["token"].as_str() {
                return Err("ZIPが変わっています".into());
            }
            let store = a.store.as_mut().ok_or("プロジェクトを開いてください")?;
            if v["script_revision"].as_u64() != Some(store.project.script_revision) {
                return Err("台本が変わっています".into());
            }
            let mappings: Vec<crate::exchange::LineMapping> =
                serde_json::from_value(v["mappings"].clone())
                    .map_err(|e| format!("行対応が不正です: {e}"))?;
            serde_json::to_value(crate::exchange::merge_audio(store, &exchange, &mappings)?)
                .map_err(|e| e.to_string())
        })();
        if result.is_err() {
            a.exchange = Some(exchange);
        }
        return result;
    }
}

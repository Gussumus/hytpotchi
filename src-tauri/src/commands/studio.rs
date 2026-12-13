//! Modpack Studio (ROADMAP 48): проекты — сборки с описанием. Всё локально, без сервера.

use serde::Serialize;
use tauri::command;

use crate::engine::core::paths::instance_path;
use crate::engine::profiles::{store, studio};

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    instance_id: String,
    #[serde(flatten)]
    meta: studio::Meta,
}

#[command]
pub async fn studio_list() -> CmdResult<Vec<Project>> {
    let mut out = Vec::new();
    for inst in store::list().map_err(err)? {
        match studio::read(&instance_path(&inst.id).map_err(err)?) {
            Ok(Some(meta)) => out.push(Project { instance_id: inst.id, meta }),
            Ok(None) => {}
            Err(e) => log::warn!("Studio: проект {} пропущен: {e:#}", inst.id),
        }
    }
    out.sort_by(|a, b| b.meta.updated_at.cmp(&a.meta.updated_at));
    Ok(out)
}

/// Сделать сборку проектом или изменить описание проекта
#[command]
pub async fn studio_save(instance_id: String, patch: studio::Patch) -> CmdResult<Project> {
    store::get(&instance_id).map_err(err)?;
    let meta = studio::save(&instance_path(&instance_id).map_err(err)?, patch).map_err(err)?;
    Ok(Project { instance_id, meta })
}

/// Убрать из Studio; сборка и её файлы остаются
#[command]
pub async fn studio_remove(instance_id: String) -> CmdResult<()> {
    store::get(&instance_id).map_err(err)?;
    studio::remove(&instance_path(&instance_id).map_err(err)?).map_err(err)
}

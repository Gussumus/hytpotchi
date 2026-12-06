//! Скриншоты в профиль (ROADMAP 28): видны только друзьям и только в лаунчере.
//!
//! Картинку сжимает окно лаунчера (canvas → JPEG), здесь — только пересылка. Каждый запрос и ответ
//! меньше 16 КБ: у части российских провайдеров соединение с Cloudflare обрывается после ~16 КБ,
//! поэтому картинка идёт кусками по `PART_BYTES` (как на сервере, shots.ts). Скачанные картинки
//! лежат в кэше: скриншот на сервере не меняется, только убирается.

use std::sync::Arc;

use anyhow::{Context, Result, bail};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State, command};

use crate::engine::core::paths::{cache_dir, instance_game_dir, validate_segment};
use crate::engine::friends::FriendsService;

type CmdResult<T> = Result<T, String>;

fn err(e: anyhow::Error) -> String {
    format!("{e:#}")
}

/// Кусок картинки, байт (на сервере — тот же предел)
const PART_BYTES: usize = 9000;
const MAX_PARTS: usize = 40;
const MAX_THUMB_PARTS: usize = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShotMeta {
    pub id: String,
    pub at: u64,
    pub w: u32,
    pub h: u32,
    pub parts: usize,
    pub thumb_parts: usize,
}

fn shots_of(v: &Value) -> Result<Vec<ShotMeta>> {
    serde_json::from_value(v["shots"].clone()).context("Сервер прислал непонятный список скриншотов")
}

/// Скриншот сборки как base64 — окно лаунчера сожмёт его перед загрузкой
#[command]
pub async fn profile_shot_source(instance_id: String, name: String) -> CmdResult<String> {
    validate_segment(&name).map_err(err)?;
    let path = instance_game_dir(&instance_id).map_err(err)?.join("screenshots").join(&name);
    let bytes = tokio::fs::read(&path).await.map_err(|e| format!("Скриншот не прочитан: {e}"))?;
    Ok(B64.encode(bytes))
}

fn split(bytes: &[u8], max_parts: usize, what: &str) -> Result<Vec<String>> {
    if bytes.is_empty() {
        bail!("Пустая картинка");
    }
    let parts: Vec<String> = bytes.chunks(PART_BYTES).map(|c| B64.encode(c)).collect();
    if parts.len() > max_parts {
        bail!("{what} слишком большая");
    }
    Ok(parts)
}

/// Показать в профиле: картинка и превью — JPEG в base64 (уже сжатые окном)
#[command]
pub async fn profile_shot_upload(
    app: AppHandle,
    svc: State<'_, Arc<FriendsService>>,
    image: String,
    thumb: String,
    w: u32,
    h: u32,
) -> CmdResult<Vec<ShotMeta>> {
    let run = async {
        let image = B64.decode(image.trim()).context("Картинка повреждена")?;
        let thumb = B64.decode(thumb.trim()).context("Превью повреждено")?;
        let full = split(&image, MAX_PARTS, "Картинка")?;
        let small = split(&thumb, MAX_THUMB_PARTS, "Превью")?;
        let begin = svc.request(&app, "shots/begin", json!({ "parts": full.len(), "thumbParts": small.len(), "w": w, "h": h })).await?;
        let id = begin["id"].as_str().context("Сервер не начал загрузку")?.to_string();
        // Кусок можно повторить без вреда: сервер перезапишет тот же номер
        for (kind, list) in [("t", &small), ("f", &full)] {
            for (n, data) in list.iter().enumerate() {
                svc.request(&app, "shots/part", json!({ "id": id, "kind": kind, "n": n, "data": data })).await?;
            }
        }
        let done = svc.request(&app, "shots/finish", json!({ "id": id })).await?;
        shots_of(&done)
    };
    run.await.map_err(err)
}

/// Свои скриншоты в профиле (owner нет) или друга
#[command]
pub async fn profile_shots(app: AppHandle, svc: State<'_, Arc<FriendsService>>, owner: Option<String>) -> CmdResult<Vec<ShotMeta>> {
    let body = match owner {
        Some(o) => json!({ "id": o }),
        None => json!({}),
    };
    let r = svc.request(&app, "shots/list", body).await.map_err(err)?;
    shots_of(&r).map_err(err)
}

fn cache_file(id: &str, kind: &str) -> Result<std::path::PathBuf> {
    if id.len() != 16 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("Нет такого скриншота");
    }
    Ok(cache_dir()?.join("shots").join(format!("{id}-{kind}.jpg")))
}

/// Картинка скриншота (kind: t — превью, f — целиком) как data: URL; owner — id владельца
#[command]
pub async fn profile_shot_image(
    app: AppHandle,
    svc: State<'_, Arc<FriendsService>>,
    owner: String,
    id: String,
    kind: String,
    parts: usize,
) -> CmdResult<String> {
    let run = async {
        if !matches!(kind.as_str(), "t" | "f") || parts == 0 || parts > MAX_PARTS {
            bail!("Некорректный запрос картинки");
        }
        let file = cache_file(&id, &kind)?;
        if let Ok(bytes) = tokio::fs::read(&file).await {
            return Ok(bytes);
        }
        let mut bytes = Vec::new();
        for n in 0..parts {
            let r = svc.request(&app, "shots/get", json!({ "owner": owner, "id": id, "kind": kind, "n": n })).await?;
            let data = r["data"].as_str().context("Сервер не прислал картинку")?;
            bytes.extend(B64.decode(data).context("Картинка повреждена")?);
        }
        if let Some(dir) = file.parent() {
            let _ = tokio::fs::create_dir_all(dir).await;
        }
        let _ = tokio::fs::write(&file, &bytes).await;
        Ok(bytes)
    };
    let bytes = run.await.map_err(err)?;
    Ok(format!("data:image/jpeg;base64,{}", B64.encode(bytes)))
}

#[command]
pub async fn profile_shot_remove(app: AppHandle, svc: State<'_, Arc<FriendsService>>, id: String) -> CmdResult<Vec<ShotMeta>> {
    let r = svc.request(&app, "shots/remove", json!({ "id": id })).await.map_err(err)?;
    if let Ok(dir) = cache_dir() {
        for kind in ["t", "f"] {
            let _ = std::fs::remove_file(dir.join("shots").join(format!("{id}-{kind}.jpg")));
        }
    }
    shots_of(&r).map_err(err)
}

/// Пожаловаться на скриншот друга — уходит обращением в поддержку
#[command]
pub async fn profile_shot_report(
    app: AppHandle,
    svc: State<'_, Arc<FriendsService>>,
    owner: String,
    id: String,
    reason: String,
) -> CmdResult<()> {
    svc.request(&app, "shots/report", json!({ "owner": owner, "id": id, "reason": reason })).await.map_err(err)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_fit_under_the_russian_cutoff() {
        let bytes = vec![7u8; PART_BYTES * 3 + 1];
        let parts = split(&bytes, MAX_PARTS, "Картинка").unwrap();
        assert_eq!(parts.len(), 4);
        // Кусок в base64 и в JSON-запросе — заметно меньше 16 КБ
        assert!(parts.iter().all(|p| p.len() < 12_500));
        assert!(split(&vec![0u8; PART_BYTES * (MAX_PARTS + 1)], MAX_PARTS, "Картинка").is_err());
        assert!(split(&[], MAX_PARTS, "Картинка").is_err());
    }

    #[test]
    fn cache_name_accepts_only_server_ids() {
        assert!(cache_file("0123456789abcdef", "t").is_ok());
        assert!(cache_file("../../etc/passwd", "t").is_err());
        assert!(cache_file("0123456789abcde", "f").is_err());
    }
}

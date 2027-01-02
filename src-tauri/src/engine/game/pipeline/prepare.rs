//! Подготовка и запуск сборки: загрузчик → версия → Java → файлы → аккаунт → JVM

use anyhow::{Context, Result, bail};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::engine::accounts::session::{AccountStore, require};
use crate::engine::accounts::vault::{TokenVault, launch_session};
use crate::engine::core::http::HttpClient;
use crate::engine::core::paths::{instance_game_dir, instance_natives_dir, version_json_path};
use crate::engine::game::install::{
    ensure_version_files, extract_natives, install_loader, latest_loader_version, legacy_assets_dir,
    loader_version_cmp,
};
use crate::engine::game::java::{ensure_java, normalize_major};
use crate::engine::game::loaders::{self, ForgeKind};
use crate::engine::game::manifest::resolve_version;
use crate::engine::accounts::session::AccountKind;
use crate::engine::game::now_playing::discord;
use crate::engine::skins::offline as offline_skin;
use crate::engine::game::pipeline::plan::{LaunchContext, plan_launch};
use crate::engine::game::pipeline::start::start_game;
use crate::engine::game::pipeline::watch::{GameLogEvent, GameWatcher};
use crate::engine::profiles::store;

/// Событие прогресса для интерфейса
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchProgress {
    pub instance_id: String,
    /// loader | version | java | client | libraries | assets | natives | account | starting | running
    pub stage: String,
    pub label: String,
    pub done: u64,
    pub total: u64,
}

fn stage_label(stage: &str) -> &'static str {
    match stage {
        "loader" => "Установка загрузчика (первый раз — до пары минут)",
        "version" => "Получение версии",
        "java" => "Загрузка Java",
        "client" => "Загрузка клиента",
        "libraries" => "Загрузка библиотек",
        "assets" => "Загрузка ресурсов",
        "natives" => "Распаковка нативов",
        "account" => "Проверка аккаунта",
        "worlds" => "Копия миров",
        "starting" => "Запуск игры",
        "running" => "Игра запущена",
        _ => "Подготовка",
    }
}

/// Полный запуск сборки. Возвращает PID игры.
fn loader_title(loader: Option<&str>) -> &'static str {
    match loader {
        Some("fabric") => "Fabric",
        Some("forge") => "Forge",
        Some("neoforge") => "NeoForge",
        Some("quilt") => "Quilt",
        _ => "Minecraft",
    }
}

pub async fn launch_instance(app: &AppHandle, instance_id: &str, server: Option<&str>, world: Option<&str>,
    job: std::sync::Arc<crate::engine::core::http::LaunchTransfer>,
    mut presentation: crate::engine::game::splash::Presentation) -> Result<u32> {
    let watcher = app.state::<GameWatcher>().inner().clone();
    let _guard = watcher
        .begin_prepare(instance_id)
        .context("Сборка уже запускается или запущена")?;

    let mut http = app.state::<HttpClient>().inner().clone();
    http.launch = Some(job.clone());
    let vault = app.state::<TokenVault>().inner().clone();

    let emit = |stage: &str, done: u64, total: u64| {
        let label = if stage == "java" && total > 0 {
            format!("{} · {:.0} / {:.0} МБ", stage_label(stage), done as f64 / 1e6, total as f64 / 1e6)
        } else {
            stage_label(stage).to_string()
        };
        let _ = app.emit(
            "launch-progress",
            LaunchProgress {
                instance_id: instance_id.to_string(),
                stage: stage.to_string(),
                label,
                done,
                total,
            },
        );
    };

    let mut instance = store::get(instance_id)?;
    instance.memory_mb = crate::engine::profiles::memory::effective(&instance);
    // Есть ли сеть — узнаём, пока готовимся: запуск из-за этого не ждёт
    let offline_check = tokio::spawn({
        let http = http.clone();
        async move { crate::engine::core::online::is_offline(&http).await }
    });
    let java_progress = |done: u64, total: Option<u64>| emit("java", done, total.unwrap_or(0));
    let file_progress = |stage: &str, done: u64, total: u64| emit(stage, done, total);
    let console = |line: String| {
        watcher.push_external_log(instance_id, line.clone());
        let _ = app.emit(
            "game-log",
            GameLogEvent { instance_id: instance_id.to_string(), line, stderr: false },
        );
    };

    // 0. Раньше для Quilt выбиралась устаревшая версия (список в мета-API не отсортирован),
    // и новые версии игры падали с «Unsupported class file major version». Если в сборке
    // записан Quilt старее актуального стабильного — переустанавливаем загрузчик.
    if instance.loader.as_deref() == Some("quilt") && !instance.loader_pinned {
        if let Some(current) = instance.loader_version.clone() {
            if let Ok(latest) =
                latest_loader_version(&http, "quilt", &instance.game_version).await
            {
                if loader_version_cmp(&current, &latest).is_lt() {
                    console(format!("Обновляю Quilt Loader {current} → {latest}"));
                    instance.loader_version = Some(latest);
                    instance.version_id = None;
                }
            }
        }
    }

    // 1. Загрузчик — ставится один раз
    let installed = instance
        .version_id
        .as_ref()
        .filter(|id| version_json_path(id).map(|p| p.exists()).unwrap_or(false))
        .cloned();
    let version_id = match (&instance.loader, installed) {
        (None, _) => instance.game_version.clone(),
        (Some(_), Some(id)) => id,
        (Some(loader), None) => {
            emit("loader", 0, 1);
            let (id, loader_version) = match ForgeKind::parse(loader) {
                Some(kind) => {
                    // Установщику Forge нужны ванильные файлы и Java этой версии
                    let vanilla = resolve_version(&http, &instance.game_version).await?;
                    emit("java", 0, 0);
                    let java =
                        ensure_java(&http, normalize_major(vanilla.required_java()), &java_progress).await?;
                    ensure_version_files(&http, &vanilla, &file_progress).await?;
                    http.check_launch()?;
                    emit("loader", 0, 1);
                    loaders::install(
                        &http,
                        kind,
                        &instance.game_version,
                        instance.loader_version.as_deref(),
                        &java,
                        &console,
                    )
                    .await?
                }
                None => {
                    install_loader(&http, loader, &instance.game_version, instance.loader_version.as_deref())
                        .await?
                }
            };
            instance.version_id = Some(id.clone());
            instance.loader_version = Some(loader_version);
            store::save(&instance)?;
            id
        }
    };

    // 2. Манифест
    http.check_launch()?;
    emit("version", 0, 1);
    let manifest = resolve_version(&http, &version_id).await?;

    // 3. Java — своя под каждую версию игры
    let major = normalize_major(manifest.required_java());
    emit("java", 0, 0);
    let java = ensure_java(&http, major, &java_progress).await?;
    log::info!("Minecraft {} → Java {}", instance.game_version, java.major_version);

    // 4. Клиент, библиотеки, ресурсы
    ensure_version_files(&http, &manifest, &file_progress).await?;

    // 5. Нативы
    http.check_launch()?;
    emit("natives", 0, 1);
    let natives_dir = instance_natives_dir(instance_id)?;
    extract_natives(&manifest, &natives_dir).await?;

    // 6. Аккаунт
    http.check_launch()?;
    emit("account", 0, 1);
    let accounts = app.state::<AccountStore>();
    let account = require(accounts.active())?;
    let (mut session, old_login) = launch_session(&http, &vault, &accounts, &account).await?;
    let offline = offline_check.await.unwrap_or(false);
    let notice = match (offline, old_login) {
        (true, _) => Some("Играем без интернета"),
        (false, true) => Some("Нет связи с Microsoft — играем с прежним входом"),
        _ => None,
    };
    if let Some(text) = notice {
        console(text.into());
        let _ = app.emit("launch-notice", text);
    }

    // Скины и плащи аккаунтов Hytpotchi: authlib-injector (на любой версии, и на ванилле),
    // а если он недоступен — CustomSkinLoader (только в сборках с загрузчиком)
    let mut auth_jvm: Vec<String> = Vec::new();
    {
        let game_dir = instance_game_dir(instance_id)?;
        let settings = crate::engine::core::settings::load();
        let server = settings
            .shared_skins
            .then(crate::engine::core::settings::skin_server)
            .flatten();
        // Без VPN игра ходит к серверу через сайт (route.rs): Cloudflare у игрока закрыт
        crate::engine::core::route::ensure_known(&http).await;
        let server = server.map(|s| crate::engine::core::route::public_server(&s));
        if let (AccountKind::Hytpotchi, Some(server)) = (account.kind, server.as_deref()) {
            let api = crate::engine::skins::authlib::api_root(server);
            let ready = async {
                let jar = crate::engine::skins::authlib::ensure_jar(&http).await?;
                let token = crate::engine::accounts::hytpotchi::token(&vault, &account).await?;
                let prefetched = crate::engine::skins::authlib::prefetch(&http, &api)
                    .await
                    .context("сервер Hytpotchi не ответил")?;
                anyhow::Ok((jar, token, prefetched))
            }
            .await;
            match ready {
                Ok((jar, token, prefetched)) => {
                    auth_jvm = crate::engine::skins::authlib::jvm_args(&jar, &api, Some(&prefetched));
                    session.access_token = token;
                    session.user_type = "mojang".into();
                    console("Скины и плащи игроков Hytpotchi — через authlib-injector (работает и без модов)".into());
                }
                Err(e) => console(format!("authlib-injector не подключён ({e:#}) — скины через CustomSkinLoader")),
            }
        }
        let authlib = !auth_jvm.is_empty();
        if !authlib && session.user_type == "legacy" {
            auth_jvm.extend(crate::engine::game::pipeline::plan::offline_api_args());
        }
        let own_skin = if account.kind == AccountKind::Hytpotchi {
            account
                .offline_skin
                .as_deref()
                .and_then(|id| crate::commands::skins::library_skin_bytes(id).ok())
        } else {
            None
        };
        if account.kind == AccountKind::Hytpotchi && own_skin.is_none() {
            offline_skin::clear(&game_dir, &account.username);
        }

        match &instance.loader {
            _ if authlib => {}
            Some(_) if own_skin.is_some() || server.is_some() => {
                let result = async {
                    if crate::commands::content::ensure_project(&http, &instance, offline_skin::CSL_PROJECT).await? {
                        console("Установлен CustomSkinLoader — он показывает офлайн-скины игроков Hytpotchi".into());
                    }
                    let own = own_skin.as_deref().map(|png| offline_skin::OwnSkin {
                        username: &account.username,
                        png,
                        slim: account.offline_variant.as_deref() == Some("slim"),
                    });
                    offline_skin::configure(&game_dir, own, server.as_deref())
                }
                .await;
                if let Err(e) = result {
                    console(format!("Скины не настроены: {e:#}"));
                }
            }
            None if own_skin.is_some() => console(
                "Офлайн-скин работает только в сборках с загрузчиком (Fabric, Forge, NeoForge или Quilt)".into(),
            ),
            _ => {}
        }
    }

    // Косметика Hytpotchi (шапки, крылья…): свой мод в сборках Fabric, Quilt и Forge подходящей версии
    {
        let settings = crate::engine::core::settings::load();
        let server = settings
            .shared_skins
            .then(crate::engine::core::settings::skin_server)
            .flatten();
        // Без VPN игра ходит к серверу через сайт (route.rs): Cloudflare у игрока закрыт
        crate::engine::core::route::ensure_known(&http).await;
        let server = server.map(|s| crate::engine::core::route::public_server(&s));
        let cosmetics = crate::engine::skins::cosmetics::supported(&instance);
        match server.as_deref() {
            Some(server) if cosmetics => match crate::engine::skins::cosmetics::install(&http, &instance).await {
                Ok(new) => {
                    if new {
                        console("Установлен мод Hytpotchi Cosmetics — видна косметика игроков Hytpotchi".into());
                    }
                    auth_jvm.extend(crate::engine::skins::cosmetics::jvm_args(server));
                }
                Err(e) => console(format!("Косметика не подключена: {e:#}")),
            },
            Some(_) => {
                crate::engine::skins::cosmetics::remove(&instance);
                // Иначе игрок не поймёт, почему не видит шапки и крылья друзей
                console(format!(
                    "Косметику игроков Hytpotchi в этой сборке не видно: мод косметики есть для {}",
                    crate::engine::skins::cosmetics::SUPPORTED_VERSIONS
                ));
            }
            None => crate::engine::skins::cosmetics::remove(&instance),
        }
    }

    // 6½. Игра с друзьями: e4mc превращает «Открыть для сети» в адрес, доступный из интернета
    if instance.loader.is_some() && crate::engine::core::settings::load().friends_hosting {
        match crate::commands::content::ensure_project(&http, &instance, crate::engine::friends::E4MC_PROJECT).await {
            Ok(true) => console("Установлен e4mc — «Открыть для сети» откроет мир друзьям через интернет".into()),
            Ok(false) => {}
            Err(e) => console(format!("e4mc не установлен (мир будет доступен только в локальной сети): {e:#}")),
        }
    }

    // Общие настройки игры: клавиши, звук, язык, графика последней сыгранной сборки
    if crate::engine::core::settings::load().shared_options {
        match crate::engine::game::shared_options::apply(&instance) {
            Ok(Some(from)) => console(format!("Настройки игры перенесены из сборки «{from}» (общие настройки)")),
            Ok(None) => {}
            Err(e) => console(format!("Общие настройки не перенесены: {e:#}")),
        }
    }

    // Настройки игры из проекта Studio: один раз после изменения, поверх общих
    if let Err(e) = crate::engine::core::paths::instance_path(instance_id)
        .and_then(|dir| crate::engine::profiles::studio::apply_pending(&dir, &instance_game_dir(instance_id)?))
    {
        console(format!("Настройки проекта не записаны: {e:#}"));
    }

    // Миры друзей — сразу в списке серверов игры
    http.check_launch()?;
    crate::engine::friends::before_launch(&app, &instance).await;

    // Автокопии миров: после всех загрузок, чтобы неудачная подготовка не копила копии
    let keep = crate::engine::core::settings::load().world_copies;
    if keep > 0 {
        emit("worlds", 0, 1);
        let id = instance_id.to_string();
        match tokio::task::spawn_blocking(move || crate::engine::profiles::world_copy::before_launch(&id, keep.into())).await {
            Ok(Ok(lines)) => lines.into_iter().for_each(&console),
            Ok(Err(e)) => console(format!("Автокопии миров не сделаны: {e:#}")),
            Err(e) => console(format!("Автокопии миров не сделаны: {e}")),
        }
    }

    // 7. План и запуск
    emit("starting", 0, 1);
    let game_dir = instance_game_dir(instance_id)?;
    // Заставка Hytpotchi вместо логотипа Mojang — без мода: копия jar клиента со своей картинкой
    // (Forge и NeoForge берут игру из своих файлов — у них заставку ставит мод косметики)
    // В сборке свой мод экрана загрузки — нашу заставку не ставим (и мод косметики её не ставит)
    let forge_like = matches!(instance.loader.as_deref(), Some("forge" | "neoforge"));
    let own_splash = crate::engine::core::paths::instance_mods_dir(instance_id)
        .ok()
        .and_then(|d| crate::engine::game::splash::own_splash_mod(&d));
    if let Some(m) = &own_splash {
        console(format!("В сборке своя заставка ({m}) — заставку Hytpotchi не ставим"));
    }
    if own_splash.is_some() {presentation.intro=false;}
    let faces=presentation.decode_faces();
    let legacy_forge = instance.loader.as_deref() == Some("forge")
        && manifest.main_class.as_deref() == Some("net.minecraft.launchwrapper.Launch");
    let client_jar = if (forge_like && !legacy_forge) || own_splash.is_some() {
        None
    } else {
        match crate::engine::game::install::client_jar_path(&manifest)
            .and_then(|p| crate::engine::game::splash::themed_client(&p,instance_id,&faces))
        {
            Ok(p) => p,
            Err(e) => {
                console(format!("Заставка Hytpotchi не подключена: {e:#}"));
                None
            }
        }
    };
    if own_splash.is_none() {
        if let Err(e) = crate::engine::game::splash::dark_background(&game_dir, &instance.game_version) {
            log::warn!("Тёмный фон загрузки не выставлен: {e:#}");
        }
    }
    let mut extra_jvm = auth_jvm;
    extra_jvm.extend(instance.jvm_args.split_whitespace().map(String::from));
    // Do not register a second dynamic texture on top of the patched client.
    if own_splash.is_some() || client_jar.is_some() {
        extra_jvm.push("-Dhytpotchi.splash=false".into());
    }
    let mut plan = plan_launch(LaunchContext {
        manifest: &manifest,
        java: &java,
        game_dir: &game_dir,
        natives_dir: &natives_dir,
        game_assets_dir: legacy_assets_dir(&manifest)?,
        memory_mb: instance.memory_mb,
        extra_jvm_args: &extra_jvm,
        account: &session,
        server,
        client_jar,
    })?;
    let forge_resources = if forge_like && !legacy_forge && own_splash.is_none() {
        match crate::engine::core::paths::libraries_dir()
            .and_then(|root| crate::engine::game::splash::themed_forge(&mut plan.args, &root,&faces)) {
            Ok(dir) => {
                if dir.is_some() {
                    plan.args.insert(0, "-Dhytpotchi.splash=false".into());
                    console("Заставка Hytpotchi подключена к ресурсам Forge".into());
                }
                dir
            }
            Err(e) => {
                console(format!("Заставка Forge не подключена: {e:#}"));
                None
            }
        }
    } else { None };
    if let Some(folder) = world {
        anyhow::ensure!(server.is_none(), "Выберите сервер или мир");
        anyhow::ensure!(super::plan::supports_quick_play(&manifest, "quickPlaySingleplayer"),
            "Версия не поддерживает прямой вход. Откройте мир через меню игры.");
        anyhow::ensure!(!folder.is_empty() && !folder.starts_with('-') && !folder.contains(['/', '\\', ':'])
            && folder != "." && folder != "..", "Недопустимое имя мира");
        let dir = game_dir.join("saves").join(folder);
        anyhow::ensure!(dir.symlink_metadata().is_ok_and(|m| m.is_dir()) && dir.join("level.dat").is_file(), "Мир не найден");
        plan.args.extend(["--quickPlaySingleplayer".into(), folder.into()]);
    }
    anyhow::ensure!(job.commit(), "Запуск отменён");
    let child = start_game(&plan)?;

    // Пока шла подготовка, игрок мог закрепить или переименовать сборку — берём свежую запись
    let mut played = store::get(instance_id).unwrap_or_else(|_| instance.clone());
    played.last_played = Some(chrono::Utc::now().to_rfc3339());
    if played.memory_auto {
        played.memory_mb = instance.memory_mb;
    }
    // The JVM is already running. A metadata write failure must not orphan it
    // before the watcher can take ownership of Child (kill_on_drop is false).
    if let Err(e) = store::save(&played) {
        log::warn!("Game started; could not save session metadata for {instance_id}: {e:#}");
    }

    let state = match server {
        Some(s) => format!("Сервер {s}"),
        None => format!("{} {}", loader_title(instance.loader.as_deref()), instance.game_version),
    };
    discord::set_playing(&instance.name, &state);

    let id_for_exit = instance_id.to_string();
    let started_at = chrono::Utc::now().to_rfc3339();
    let pid = watcher.attach(app.clone(), instance_id.to_string(), child, presentation, move |info| {
        drop(forge_resources);
        discord::clear();
        if let Ok(mut inst) = store::get(&id_for_exit) {
            inst.playtime_secs += info.played_secs;
            let _ = store::save(&inst);
            crate::engine::game::playlog::append(crate::engine::game::playlog::Session {
                instance_id: inst.id.clone(),
                instance_name: inst.name.clone(),
                game_version: inst.game_version.clone(),
                loader: inst.loader.clone(),
                started: started_at,
                secs: info.played_secs,
                with_friends: info.with_friends,
            });
        }
    });

    if pid == 0 {
        bail!("Процесс игры завершился сразу после старта");
    }
    emit("running", 1, 1);
    #[cfg(windows)]
    {
        let app = app.clone();
        let id = instance_id.to_owned();
        tauri::async_runtime::spawn(async move {
            for _ in 0..180 {
                if !watcher.is_running(&id) { break; }
                if visible_game_window(pid) {
                    let _ = app.emit("game-window-ready", &id);
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            }
        });
    }
    Ok(pid)
}

#[cfg(windows)]
fn visible_game_window(pid: u32) -> bool {
    use windows_sys::Win32::{Foundation::{BOOL, HWND, LPARAM}, UI::WindowsAndMessaging::*};
    unsafe extern "system" fn inspect(hwnd: HWND, data: LPARAM) -> BOOL {
        let state = unsafe { &mut *(data as *mut (u32, bool)) };
        let mut owner = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut owner);
            if owner == state.0 && IsWindowVisible(hwnd) != 0 {
                let mut buf = [0u16; 128];
                let n = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
                let class = String::from_utf16_lossy(&buf[..n as usize]);
                if class.starts_with("GLFW") || class.starts_with("LWJGL") {
                    state.1 = true;
                    return 0;
                }
            }
        }
        1
    }
    let mut state = (pid, false);
    unsafe { EnumWindows(Some(inspect), (&mut state as *mut (u32, bool)) as LPARAM); }
    state.1
}

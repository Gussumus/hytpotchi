//! Hytpotchi Launcher — бэкенд на Tauri 2
//!
//! Minecraft-лаунчер: вход через Microsoft, установка версий и загрузчиков,
//! автоматическая загрузка нужной Java для каждой версии, моды с Modrinth.

#![allow(clippy::too_many_arguments)]

pub mod commands;
pub mod engine;
mod overlay;
pub mod secrets;

use engine::profiles::shortcuts;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Открыть Hytpotchi", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Выйти", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("Hytpotchi")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main_window(app),
            "quit" => {
                // Сначала сообщаем друзьям, что вышли (не дольше 3 с), потом закрываемся
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(svc) = app.try_state::<std::sync::Arc<engine::friends::FriendsService>>() {
                        svc.go_offline(&app).await;
                    }
                    app.exit(0);
                });
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// Запуск приложения
pub fn run() {
    let builder = tauri::Builder::default()
        // Лаунчер открывается один раз: повторный запуск не открывает вторую копию,
        // а показывает уже открытое окно (даже если оно свёрнуто в трей). Плагин должен быть первым.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            show_main_window(app);
            // Ярлык сборки на рабочем столе
            if let Some(id) = shortcuts::from_args(&args) {
                *app.state::<shortcuts::PendingLaunch>().0.lock() = Some(id);
                let _ = tauri::Emitter::emit(app, "launch-request", ());
            }
        }))
        .plugin(tauri_plugin_log::Builder::new().level(log::LevelFilter::Info).build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_notification::init());
    // Автообновление есть только в релизах из CI: там вшиты ключ и адрес обновлений
    let builder = if commands::update::enabled() {
        builder.plugin(tauri_plugin_updater::Builder::new().build())
    } else {
        builder
    };
    builder
        .invoke_handler(overlay::scoped_handler(tauri::generate_handler![
            // Аккаунты
            commands::accounts::microsoft_auth_start,
            commands::accounts::microsoft_auth_poll,
            commands::accounts::microsoft_refresh_token,
            commands::accounts::hytpotchi_register,
            commands::accounts::hytpotchi_login,
            commands::accounts::hytpotchi_recover,
            commands::accounts::hytpotchi_change_password,
            commands::accounts::hytpotchi_microsoft_connect,
            commands::accounts::hytpotchi_microsoft_link,
            commands::accounts::hytpotchi_microsoft_unlink,
            commands::accounts::account_list,
            commands::accounts::account_remove,
            commands::accounts::account_set_active,
            // Игра
            commands::game::version_list,
            commands::game::shared_options_get,
            commands::game::shared_options_set,
            commands::game::java_list,
            commands::game::java_install,
            commands::game::system_info,
            overlay::overlay_enabled,
            overlay::overlay_close,
            overlay::overlay_chat,
            commands::game::instance_create,
            commands::game::loader_versions,
            commands::game::instance_list,
            commands::game::instance_update,
            commands::game::instance_remove,
            commands::game::trash_list,
            commands::game::trash_restore,
            commands::game::trash_remove,
            commands::studio_tools::mod_conflicts,
            commands::shaders::shaders_plan,
            commands::shaders::shaders_apply,
            commands::shaders::shaders_undo,
            commands::share_update::share_check,
            commands::share_update::share_plan,
            commands::share_update::share_apply,
            commands::share_update::share_push,
            commands::game::instance_open_folder,
            commands::game::instance_launch,
            commands::game::launch_bytes,
            commands::game::launch_cancel,
            commands::share::instance_shortcut,
            commands::share::launch_request,
            // Сборка по коду и сборки в аккаунте (ROADMAP 14, 17)
            commands::share::share_prepare,
            commands::share::share_create,
            commands::share::share_mine,
            commands::share::share_revoke,
            commands::share::share_open,
            commands::share::share_install,
            commands::share::library_list,
            commands::share::library_set,
            commands::share::library_sync,
            commands::share::library_restore,
            commands::share::library_remove,
            commands::game::instance_stop,
            commands::game::game_logs,
            commands::game::saved_servers,
            commands::game::saved_server_add,
            commands::game::saved_server_remove,
            commands::game::server_ping,
            commands::game::discord_status,
            commands::game::discord_set_enabled,
            commands::game::open_data_folder,
            commands::game::play_log,
            // Контент
            commands::content::modrinth_search,
            commands::content::modrinth_project,
            commands::content::modrinth_categories,
            commands::curseforge::cf_search,
            commands::curseforge::cf_categories,
            commands::curseforge::cf_install,
            commands::curseforge::cf_modpack_install,
            commands::content::modrinth_install,
            commands::content::modrinth_versions,
            commands::content::modrinth_install_version,
            commands::content::content_check_updates,
            commands::content::local_mods_scan,
            commands::content::mod_toggle,
            commands::content::mod_remove,
            commands::boost::speedup_plan,
            commands::boost::speedup_apply,
            commands::boost::speedup_undo,
            commands::repair::repair_check,
            commands::mod_updates::mod_updates,
            commands::mod_updates::mod_updates_apply,
            commands::repair::repair_apply,
            commands::repair::repair_checkpoint,
            commands::repair::repair_undo,
            // Миры, скриншоты, новости, модпаки
            commands::extras::world_list,
            commands::extras::world_backup,
            commands::extras::world_archives,
            commands::extras::world_copies_get,
            commands::extras::world_copies_set,
            commands::system::world_copies_clear,
            commands::system::disk_usage,
            commands::system::cache_clear,
            commands::system::pc_check,
            commands::extras::recent_world,
            commands::extras::world_restore,
            commands::extras::world_delete,
            commands::extras::instance_open_subfolder,
            commands::extras::screenshot_list,
            commands::extras::screenshot_delete,
            // Галерея скриншотов всех сборок (ROADMAP 44)
            commands::gallery::gallery_list,
            commands::gallery::gallery_reveal,
            commands::gallery::gallery_delete,
            commands::gallery::gallery_set_background,
            commands::extras::open_file,
            commands::extras::mc_news,
            commands::extras::modpack_install,
            commands::extras::modpack_versions,
            commands::extras::modpack_infos,
            commands::extras::mrpack_import,
            commands::extras::import_instance,
            commands::extras::export_instance,
            commands::extras::export_cancel,
            commands::extras::instance_set_cover,
            commands::extras::instance_clear_cover,
            // Внешний вид
            commands::appearance::background_list,
            commands::appearance::background_add,
            commands::appearance::background_rename,
            commands::appearance::background_remove,
            // Скины
            commands::skins::skin_profile,
            commands::skins::skin_library,
            commands::skins::skin_library_add,
            commands::drop::drop_import,
            commands::shots::profile_shot_source,
            commands::shots::profile_shot_upload,
            commands::shots::profile_shots,
            commands::shots::profile_shot_image,
            commands::shots::profile_shot_remove,
            commands::shots::profile_shot_report,
            commands::skins::skin_library_remove,
            commands::skins::skin_apply,
            commands::skins::skin_reset,
            commands::skins::skin_save_current,
            commands::skins::cape_set,
            commands::skins::hytpotchi_cape_upload,
            commands::skins::hytpotchi_cape_remove,
            commands::skins::cosmetics_catalog,
            commands::skins::friend_profile,
            commands::skins::avatar_photo,
            commands::skins::avatar_cache,
            commands::skins::cosmetics_mesh,
            commands::skins::partner_servers,
            commands::skins::picks_list,
            commands::skins::events_list,
            commands::skins::themes_list,
            commands::skins::event_image,
            commands::extras::save_text_file,
            commands::skins::theme_bg_install,
            commands::skins::partner_server_image,
            commands::skins::partner_server_play,
            commands::skins::shop_buy,
            commands::skins::shop_payment,
            commands::skins::shop_mine,
            commands::skins::shop_gifts,
            commands::skins::notices_list,
            commands::skins::notices_read,
            commands::skins::desktop_notify,
            commands::skins::cosmetics_admin,
            commands::skins::admin_call,
            commands::skins::crash_send,
            commands::skins::announcement_get,
            commands::skins::holiday_get,
            commands::skins::holiday_gift,
            commands::skins::achievements_sync,
            commands::skins::referral_call,
            commands::skins::support_call,
            commands::skins::cosmetics_get,
            commands::skins::cosmetics_set,
            commands::skins::shared_skins_get,
            commands::skins::shared_skins_set,
            commands::skins::skin_publish,
            // Обновления и статус сервисов
            commands::update::update_check,
            commands::update::update_install,
            commands::update::features_status,
            // Друзья
            commands::friends::friends_state,
            commands::friends::friends_refresh,
            commands::friends::friends_settings,
            commands::friends::friends_request,
            commands::friends::friends_respond,
            commands::friends::friends_remove,
            commands::friends::friends_invite,
            commands::friends::friends_dismiss,
            commands::friends::friends_chat,
            commands::friends::friends_join,
            commands::friends::friends_sync_pack,
            // Modpack Studio
            commands::studio_advanced::studio_files,
            commands::studio_tools::studio_trial,
            commands::studio_tools::studio_audit,
            commands::studio_tools::studio_icons,
            commands::studio_tools::pack_pause,
            commands::studio_tools::creator_request,
            commands::studio_tools::creator_pack,
            commands::studio_advanced::studio_add_files,
            commands::studio_advanced::studio_read_file,
            commands::studio_advanced::studio_write_file,
            commands::studio_advanced::studio_remove_file,
            commands::studio_advanced::studio_versions,
            commands::studio_advanced::studio_version_save,
            commands::studio_advanced::studio_version_restore,
            commands::studio::studio_list,
            commands::studio::studio_save,
            commands::studio::studio_remove,
            commands::studio_mods::studio_plan,
            commands::studio_mods::studio_install,
            commands::studio_mods::studio_add_preset,
        ]))
        .setup(|app| {
            let root = engine::core::paths::app_dir()?;
            std::fs::create_dir_all(&root)?;

            // Всё состояние создаётся один раз и синхронно — до первого вызова команд
            app.manage(secrets::SecretsVault::open(&root)?);
            app.manage(engine::accounts::AccountStore::load(&root)?);
            app.manage(engine::game::GameWatcher::new());
            std::thread::spawn(|| {
                let n = engine::profiles::trash::purge(chrono::Utc::now().timestamp_millis());
                if n > 0 {
                    log::info!("Из корзины стёрто сборок: {n}");
                }
            });
            let asked = shortcuts::from_args(&std::env::args().collect::<Vec<_>>());
            app.manage(shortcuts::PendingLaunch(parking_lot::Mutex::new(asked)));
            app.manage(engine::core::http::HttpClient::new()?);
            app.manage(commands::drop::DroppedFiles::default());

            // Друзья: фоновая синхронизация статусов и приглашений
            let friends = engine::friends::FriendsService::new();
            app.manage(friends.clone());
            friends.start(app.handle().clone());

            // Свои фоны показываются через asset-протокол. Разрешаем папку и в рантайме:
            // статический scope в tauri.conf.json не знает про HYTPOTCHI_HOME.
            let backgrounds = root.join("backgrounds");
            std::fs::create_dir_all(&backgrounds)?;
            if let Err(e) = app.asset_protocol_scope().allow_directory(&backgrounds, false) {
                log::warn!("Не удалось открыть доступ к папке фонов: {e}");
            }

            // Локальные текстуры косметики показываются через asset://, чтобы WebView не ходил в сеть.
            let cosmetics_cache = root.join("cache").join("cosmetics");
            std::fs::create_dir_all(&cosmetics_cache)?;
            if let Err(e) = app.asset_protocol_scope().allow_directory(&cosmetics_cache, true) {
                log::warn!("Не удалось открыть доступ к кэшу косметики: {e}");
            }

            // Some Linux desktops have no notification area. The window must
            // remain usable even when the tray backend is unavailable.
            #[cfg(target_os = "linux")]
            if let Err(error) = build_tray(app) {
                log::warn!("Системный трей недоступен: {error}");
            }
            #[cfg(not(target_os = "linux"))]
            build_tray(app)?;
            log::info!("Hytpotchi запущен, данные: {}", root.display());
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" { return; }
            // Закрытие окна сворачивает лаунчер в трей (выход — через меню трея)
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    #[cfg(target_os = "linux")]
                    if window.app_handle().tray_by_id("main").is_none() {
                        return;
                    }
                    let _ = window.hide();
                    api.prevent_close();
                }
                // Файлы перетащили в окно: мод, модпак или скин (commands/drop.rs)
                tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                    commands::drop::on_drop(window.app_handle(), paths);
                }
                _ => {}
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Hytpotchi");
}

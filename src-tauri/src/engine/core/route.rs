//! Запасной путь к серверу Hytpotchi для игроков без VPN.
//!
//! Сервер — на Cloudflare (workers.dev), а из России без VPN Cloudflare часто закрыт: соединение
//! не открывается или «замерзает» после первых ~16 КБ. Тогда тот же запрос идёт через сайт на VPS
//! в России: `https://hytpotchi.hugitorch.ru/hyt-api/<путь>` → nginx → релей → SiteLink → сервер
//! (server/relay/link.ts, `parseApi`). Ответ — ровно тот же, что дал бы сервер напрямую.
//!
//! Как выбираем путь:
//! - при первом запросе к серверу один раз проверяем прямой путь (до [`PROBE_TIMEOUT`]); пока
//!   проверка идёт, остальные запросы её ждут, а не висят каждый на своём тайм-ауте;
//! - прямой путь закрыт → все запросы сразу через сайт, а прямой раз в 5 минут проверяется в фоне
//!   (включили VPN — вернёмся на него сами);
//! - прямой запрос не дошёл (нет соединения, тайм-аут, обрыв) → прямой путь помечается закрытым,
//!   и запрос повторяется через сайт, если его можно повторить.
//!
//! Только для нашего сервера: свой адрес сервера в настройках — без запасного пути.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use reqwest::{RequestBuilder, Response, Url};
use tokio::sync::OnceCell;

use super::http::HttpClient;

/// Сервер Hytpotchi на Cloudflare
pub const MAIN_SERVER: &str = "https://hytpotchi-skins.akiom31.workers.dev";
/// Тот же сервер через сайт на VPS в России
pub const SITE_API: &str = "https://hytpotchi.hugitorch.ru/hyt-api";
/// Через сайт первый запрос после тишины ждёт, пока сервер подключится к VPS (крон раз в минуту)
pub const SITE_TIMEOUT: Duration = Duration::from_secs(90);
/// Сколько ждать проверку прямого пути
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(6);
/// Как часто перепроверять закрытый прямой путь
const RECHECK_SECS: u64 = 300;

/// Прямой путь закрыт
static DOWN: AtomicBool = AtomicBool::new(false);
/// Когда (unix, с) снова проверить прямой путь в фоне
static RECHECK_AT: AtomicU64 = AtomicU64::new(0);
static RECHECKING: AtomicBool = AtomicBool::new(false);
/// Первая проверка прямого пути (одна на запуск)
static KNOWN: OnceCell<()> = OnceCell::const_new();

fn now_secs() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Прямой путь к Cloudflare сейчас считается закрытым
pub fn direct_down() -> bool {
    DOWN.load(Ordering::Relaxed)
}

/// Итог прямого запроса: прошёл / не дошёл
pub fn mark_direct(ok: bool) {
    let was = DOWN.swap(!ok, Ordering::Relaxed);
    if ok {
        if was {
            log::info!("Сервер Hytpotchi снова отвечает напрямую");
        }
    } else {
        RECHECK_AT.store(now_secs() + RECHECK_SECS, Ordering::Relaxed);
        if !was {
            log::warn!("Сервер Hytpotchi напрямую недоступен (Cloudflare закрыт?) — запросы идут через сайт {SITE_API}");
        }
    }
}

/// Адрес на нашем сервере (а не свой сервер из настроек и не чужой сайт)
pub fn is_main(url: &str) -> bool {
    url == MAIN_SERVER || url.strip_prefix(MAIN_SERVER).is_some_and(|rest| rest.starts_with('/') || rest.starts_with('?'))
}

/// Тот же адрес через сайт: путь и параметры сохраняются
pub fn site_url(url: &Url) -> Option<Url> {
    if !is_main(url.as_str()) {
        return None;
    }
    let mut out = format!("{SITE_API}{}", url.path());
    if let Some(q) = url.query() {
        out.push('?');
        out.push_str(q);
    }
    Url::parse(&out).ok()
}

/// Адрес сервера для игры (мод косметики, скины через authlib-injector): без VPN — через сайт.
/// Игра не умеет переключаться на ходу, поэтому выбираем при запуске
pub fn public_server(server: &str) -> String {
    let server = server.trim_end_matches('/');
    if server == MAIN_SERVER && direct_down() { SITE_API.to_string() } else { server.to_string() }
}

/// `HYTPOTCHI_FORCE_SITE=1` — вести себя так, будто Cloudflare закрыт: проверить путь через сайт,
/// не выключая VPN
fn forced_site() -> bool {
    std::env::var("HYTPOTCHI_FORCE_SITE").is_ok_and(|v| !v.is_empty() && v != "0")
}

/// Узнать, открыт ли прямой путь (один раз за запуск; остальные ждут ту же проверку)
pub async fn ensure_known(http: &HttpClient) {
    KNOWN
        .get_or_init(|| async {
            if forced_site() {
                log::warn!("HYTPOTCHI_FORCE_SITE: сервер Hytpotchi — только через сайт");
                mark_direct(false);
                RECHECK_AT.store(u64::MAX, Ordering::Relaxed);
                wake_site(http);
                return;
            }
            let ok = probe(http).await;
            mark_direct(ok);
            if !ok {
                wake_site(http);
            }
        })
        .await;
}

/// Прямой путь работает целиком: каталог косметики без сжатия (~30 КБ) — больше 16 КБ, на которых
/// «замерзают» соединения с Cloudflare у части провайдеров
async fn probe(http: &HttpClient) -> bool {
    let sent = http
        .oneshot
        .get(format!("{MAIN_SERVER}/api/cosmetics/catalog?retired=1"))
        .header(reqwest::header::ACCEPT_ENCODING, "identity")
        .header(reqwest::header::CONNECTION, "close")
        .timeout(PROBE_TIMEOUT)
        .send()
        .await;
    let ok = match sent {
        Ok(r) if r.status().is_success() => r.bytes().await.is_ok_and(|b| b.first() == Some(&b'{')),
        Ok(r) => {
            // Ответил, но ошибкой: сеть есть, это забота самого сервера
            log::warn!("Проверка сервера Hytpotchi: HTTP {}", r.status());
            true
        }
        Err(_) => false,
    };
    if !ok {
        log::info!("Прямой путь к серверу Hytpotchi не прошёл проверку");
    }
    ok
}

/// Разбудить связь сайта с сервером заранее, пока игрок смотрит на экран
fn wake_site(http: &HttpClient) {
    let http = http.clone();
    tokio::spawn(async move {
        let _ = http.long.get(format!("{SITE_API}/api/holiday")).timeout(SITE_TIMEOUT).send().await;
    });
}

/// Прямой путь закрыт давно — проверить его в фоне (не задерживая запросы)
fn recheck_later(http: &HttpClient) {
    if forced_site() || now_secs() < RECHECK_AT.load(Ordering::Relaxed) || RECHECKING.swap(true, Ordering::Relaxed) {
        return;
    }
    let http = http.clone();
    tokio::spawn(async move {
        mark_direct(probe(&http).await);
        RECHECKING.store(false, Ordering::Relaxed);
    });
}

/// Сеть подвела (а не сервер ответил ошибкой)
fn network_error(e: &reqwest::Error) -> bool {
    e.is_connect() || e.is_timeout() || e.is_request() || e.is_body()
}

/// Ответ нашего сервера оборвался при чтении: прямой путь «замерзает» — дальше через сайт
pub fn body_failed(url: &Url) {
    if is_main(url.as_str()) {
        mark_direct(false);
    }
}

/// Тот же запрос через сайт
fn to_site(req: &reqwest::Request) -> Option<reqwest::Request> {
    let url = site_url(req.url())?;
    let mut out = req.try_clone()?;
    *out.url_mut() = url;
    *out.timeout_mut() = Some(SITE_TIMEOUT);
    Some(out)
}

/**
 * Отправить запрос: к нашему серверу — напрямую или через сайт, к остальным — как есть.
 *
 * `retry_sent` — можно ли повторить запрос через сайт, если он, возможно, уже дошёл до сервера
 * (тайм-аут после отправки). Регистрацию, смену пароля, ответы в поддержку повторять нельзя:
 * для них через сайт идём, только если прямое соединение даже не открылось.
 */
pub async fn send(http: &HttpClient, rb: RequestBuilder, retry_sent: bool) -> reqwest::Result<Response> {
    let (client, req) = rb.build_split();
    let req = req?;
    if !is_main(req.url().as_str()) {
        return client.execute(req).await;
    }
    ensure_known(http).await;
    if direct_down() {
        recheck_later(http);
        if let Some(site) = to_site(&req) {
            match http.long.execute(site).await {
                Ok(r) => return Ok(r),
                Err(e) => {
                    log::warn!("Сайт Hytpotchi не ответил: {e}");
                    // Запрос мог уже дойти до сервера — второй раз не шлём (и в проверочном режиме
                    // напрямую не ходим)
                    if forced_site() || (!retry_sent && !e.is_connect()) {
                        return Err(e);
                    }
                }
            }
        }
        // VPS тоже не отвечает — последняя надежда: напрямую (вдруг включили VPN)
        return client.execute(req).await;
    }
    let backup = req.try_clone();
    match client.execute(req).await {
        Ok(r) => {
            if DOWN.load(Ordering::Relaxed) && !forced_site() {
                mark_direct(true);
            }
            Ok(r)
        }
        Err(e) if network_error(&e) => {
            mark_direct(false);
            http.network_failed();
            // Соединение не открылось — запрос точно не дошёл, повторять безопасно
            if retry_sent || e.is_connect() {
                if let Some(site) = backup.as_ref().and_then(to_site) {
                    log::info!("Повтор через сайт: {}", site.url().path());
                    match http.long.execute(site).await {
                        Ok(r) => return Ok(r),
                        Err(e2) => log::warn!("И через сайт не вышло: {e2}"),
                    }
                }
            }
            Err(e)
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_our_server_goes_via_site() {
        assert!(is_main(MAIN_SERVER));
        assert!(is_main(&format!("{MAIN_SERVER}/api/friends/sync")));
        assert!(!is_main("https://hytpotchi-skins.akiom31.workers.dev.evil.com/api"));
        assert!(!is_main("https://api.modrinth.com/v2/search"));
        let u = Url::parse(&format!("{MAIN_SERVER}/api/cosmetics/catalog?retired=1")).unwrap();
        assert_eq!(site_url(&u).unwrap().as_str(), "https://hytpotchi.hugitorch.ru/hyt-api/api/cosmetics/catalog?retired=1");
        let nick = Url::parse(&format!("{MAIN_SERVER}/api/skins/Steve_1")).unwrap();
        assert_eq!(site_url(&nick).unwrap().as_str(), "https://hytpotchi.hugitorch.ru/hyt-api/api/skins/Steve_1");
        assert!(site_url(&Url::parse("https://example.com/api/x").unwrap()).is_none());
    }

    #[test]
    fn game_gets_site_address_when_cloudflare_closed() {
        DOWN.store(false, Ordering::Relaxed);
        assert_eq!(public_server(&format!("{MAIN_SERVER}/")), MAIN_SERVER);
        DOWN.store(true, Ordering::Relaxed);
        assert_eq!(public_server(MAIN_SERVER), SITE_API);
        assert_eq!(public_server("https://my.server"), "https://my.server");
        DOWN.store(false, Ordering::Relaxed);
    }

    /// Вся цепочка без VPN на настоящем сервере: лаунчер → сайт → релей → SiteLink → Worker.
    /// `cargo test --lib live_via_site -- --ignored --nocapture` (после выкладки сервера, релея и nginx)
    #[tokio::test]
    #[ignore = "ходит на настоящий сервер через сайт"]
    async fn live_via_site() {
        use crate::engine::accounts::hytpotchi;
        let http = HttpClient::new().unwrap();
        KNOWN.get_or_init(|| async {}).await;
        DOWN.store(true, Ordering::Relaxed);
        RECHECK_AT.store(u64::MAX, Ordering::Relaxed);
        for round in 1..=10 {
            let started = std::time::Instant::now();
            // Открытые данные: каталог, праздник, метаданные скинов для игры
            let catalog = hytpotchi::send_json(&http, hytpotchi::GET_TIMEOUT, || {
                http.oneshot.get(format!("{MAIN_SERVER}/api/cosmetics/catalog?retired=1"))
            })
            .await
            .unwrap();
            assert!(catalog.is_object(), "каталог: {catalog}");
            hytpotchi::send_json(&http, hytpotchi::GET_TIMEOUT, || http.oneshot.get(format!("{MAIN_SERVER}/api/holiday")))
                .await
                .unwrap();
            let ygg = hytpotchi::send_json(&http, hytpotchi::GET_TIMEOUT, || http.oneshot.get(format!("{MAIN_SERVER}/yggdrasil/")))
                .await
                .unwrap();
            assert_eq!(ygg["meta"]["serverName"], "Hytpotchi");
            // С чужим токеном — ответ сервера («войдите заново»), а не «нет интернета»
            let e = hytpotchi::post(&http, "/api/friends/sync", Some("x"), serde_json::json!({})).await.unwrap_err().to_string();
            assert_ne!(e, hytpotchi::UNREACHABLE, "друзья через сайт не дошли");
            let e = hytpotchi::send_json(&http, hytpotchi::GET_TIMEOUT, || {
                http.oneshot.post(format!("{MAIN_SERVER}/api/admin/me")).bearer_auth("x").json(&serde_json::json!({}))
            })
            .await
            .unwrap_err()
            .to_string();
            assert_ne!(e, hytpotchi::UNREACHABLE, "админка через сайт не дошла");
            println!("круг {round}: {:.1} с", started.elapsed().as_secs_f64());
        }
        DOWN.store(false, Ordering::Relaxed);
    }

    #[tokio::test]
    async fn site_copy_keeps_method_body_and_token() {
        let http = HttpClient::new().unwrap();
        let req = http
            .oneshot
            .post(format!("{MAIN_SERVER}/api/friends/sync"))
            .bearer_auth("tok")
            .json(&serde_json::json!({ "a": 1 }))
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let site = to_site(&req).unwrap();
        assert_eq!(site.method(), reqwest::Method::POST);
        assert_eq!(site.url().as_str(), "https://hytpotchi.hugitorch.ru/hyt-api/api/friends/sync");
        assert_eq!(site.headers()["authorization"], "Bearer tok");
        assert_eq!(site.body().and_then(|b| b.as_bytes()), Some(&br#"{"a":1}"#[..]));
        assert_eq!(site.timeout(), Some(&SITE_TIMEOUT));
    }
}

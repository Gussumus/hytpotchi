//! Есть ли вообще интернет. «Нет сети» — только если не ответил ни один из адресов: одна
//! заблокированная служба (Cloudflare у части провайдеров) офлайном не считается.

use std::time::Duration;

use futures::stream::{FuturesUnordered, StreamExt};

use super::http::HttpClient;

/// Mojang и Modrinth — разные хостинги: пропасть все разом могут только вместе с сетью
const HOSTS: &[&str] = &[
    "https://api.modrinth.com/",
    "https://piston-meta.mojang.com/",
    "https://libraries.minecraft.net/",
    "https://resources.download.minecraft.net/",
];

const WAIT: Duration = Duration::from_secs(5);

pub async fn is_offline(http: &HttpClient) -> bool {
    none_answers(http, HOSTS).await
}

/// true — ни один адрес не дал HTTP-ответа (любой ответ, даже «404», значит сеть есть)
async fn none_answers(http: &HttpClient, urls: &[&str]) -> bool {
    let mut pending: FuturesUnordered<_> =
        urls.iter().map(|url| http.oneshot.head(*url).timeout(WAIT).send()).collect();
    while let Some(result) = pending.next().await {
        if result.is_ok() {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::core::http::is_network_error;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Адрес, на котором никто не слушает
    async fn closed() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        format!("http://{}/", listener.local_addr().unwrap())
    }

    async fn answering(status: &'static str) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let _ = sock.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await;
            }
        });
        url
    }

    #[tokio::test]
    async fn offline_only_when_nobody_answers() {
        let http = HttpClient::new().unwrap();
        let (dead1, dead2) = (closed().await, closed().await);
        assert!(none_answers(&http, &[&dead1, &dead2]).await);
        let alive = answering("404 Not Found").await;
        assert!(!none_answers(&http, &[&dead1, &alive]).await);
    }

    #[tokio::test]
    async fn refused_connection_is_a_network_error_but_a_refusal_is_not() {
        let http = HttpClient::new().unwrap();
        let err = anyhow::Error::from(http.client.get(closed().await).send().await.unwrap_err()).context("Нет связи");
        assert!(is_network_error(&err));
        let url = answering("401 Unauthorized").await;
        let status = http.client.get(url).send().await.unwrap().error_for_status().unwrap_err();
        assert!(!is_network_error(&status.into()));
        assert!(!is_network_error(&anyhow::anyhow!("Сессия Microsoft истекла")));
    }
}

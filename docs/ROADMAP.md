# Планы на будущее

Список задач, которые договорились сделать. Любой помощник (Claude или человек) может взять задачу
отсюда и сразу начать. Сделанное — вычёркивать или удалять.

---

## 1. Привязать Microsoft-аккаунт к аккаунту Hytpotchi

**Зачем.** Сейчас друзья, косметика, «Написать админу» и вкладка «Админ» работают только с аккаунтом
Hytpotchi. Игроки с лицензией (вход через Microsoft) всего этого не получают.

**Почему так сейчас.** Всё это требует ключ (токен) аккаунта Hytpotchi на сервере. Microsoft-аккаунты
(`kind: 'microsoft'`) отсекаются:
- в Rust — `offline_account()` в `src-tauri/src/commands/skins.rs` пропускает только офлайн-аккаунты;
- в интерфейсе — проверки `account.kind === 'microsoft'` / `!== 'microsoft'` в `src/screens/Cosmetics.tsx`,
  `src/components/Support.tsx`, `src/components/CrashReport.tsx`, `checkAdmin` в `src/store.ts`.

**План.**
1. Решить с владельцем:
   - привязка вручную (войти в Hytpotchi → «Привязать лицензию») или автоматически
     (аккаунт Hytpotchi создаётся по нику Minecraft);
   - что делать, если ник лицензии уже занят чужим аккаунтом Hytpotchi.
2. Сервер, `server/skins/src/hub.ts`: действие `account/link-microsoft`. Лаунчер присылает токен Minecraft,
   сервер сам проверяет его в `https://api.minecraftservices.com/minecraft/profile` (uuid и ник),
   хранит `ms:<uuid> → userId` и выдаёт токен Hytpotchi. Токену Minecraft не верить без этой проверки.
3. Rust: хранить токен Hytpotchi рядом с Microsoft-аккаунтом (`engine/accounts/vault.rs`,
   `engine/accounts/hytpotchi.rs`), чтобы `hytpotchi::token()` работал для обоих видов аккаунтов;
   ослабить `offline_account()`.
4. Интерфейс: кнопка «Привязать Hytpotchi» во вкладке «Аккаунты»; убрать ограничения из пункта выше.
5. Косметика и скины ищутся по нику: проверить, что у лицензии ник = ник Minecraft и он не путается
   со старыми офлайн-никами.
6. Тесты: `server/skins/test` (подменить ответ minecraftservices), `cargo test` в `src-tauri`,
   `npm run build`.

---

## Отложено

- **Голосовой чат с друзьями** (до 5 человек). В `src-tauri/src/engine/voice/` только пустые заготовки.
  Владелец убрал из текущего плана.

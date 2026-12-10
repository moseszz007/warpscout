# WarpScout для Windows

Удобная оболочка для [warpscout](https://github.com/vernette/warpscout) — сканера endpoint'ов Cloudflare WARP. Находит рабочие адреса, показывает узел и регион выхода, собирает готовый конфиг.

![WarpScout для Windows](docs/screenshot.png)

## Возможности

- **Русский интерфейс** в стиле Windows 11: Segoe UI Variable, аккуратные карточки, тёмная и светлая темы.
- **Живые результаты**: таблица заполняется по мере сканирования, прогресс по фазам (порты → туннели → скорость).
- **Понятные узлы**: код узла (`FRA`, `ARN`, `DME`), город и страна, регион выхода (`SEEN AS`), ping, ping внутри туннеля, потери и скорость.
- **Фильтры и профили**: AmneziaWG / WireGuard / MASQUE / MASQUE H2, проверка туннеля, скорость, IPv6, полный перебор, исключение DME, фильтры по узлам и странам, свои адреса, профили I1 и MASQUE SNI.
- **Готовый конфиг в один клик**: native (AmneziaWG/WireGuard), mihomo, mihomo JSON, Xray / 3x-ui, sing-box. Копирование или сохранение в файл.
- **Аккаунт WARP**: создание и обновление прямо из приложения, с журналом регистрации. Всё хранится локально.
- **Экспорт CSV** и отдельный список оборванных соединений (torn down).
- **Автономный движок**: `warpscout.exe` из официального релиза уже внутри установщика; при первом запуске он копируется в `%LOCALAPPDATA%\WarpScout`, туда же пишется аккаунт.

## Установка

1. Скачайте `WarpScout_0.1.0_x64-setup.exe` из раздела **Releases** этого форка.
2. Запустите установщик и откройте WarpScout.
3. Нажмите **«Создать аккаунт»** (один раз), затем **«Сканировать»**.

Приложение не требует прав администратора и не устанавливает TUN-драйверов: оно только запускает `warpscout` и показывает результаты.

## Сборка из исходников

Нужны:

- Windows 10/11 с WebView2 (в Windows 11 уже есть);
- [Node.js](https://nodejs.org/) 20+;
- [Rust](https://rustup.rs/) с toolchain `stable-x86_64-pc-windows-msvc`;
- Visual Studio Build Tools с компонентом «Desktop development with C++».

```powershell
cd gui
npm install
npx tauri build
```

Установщик появится в `gui/src-tauri/target/release/bundle/nsis/`.

Для запуска в режиме разработки:

```powershell
cd gui
npm install
npx tauri dev
```

## Как это устроено

- Фронтенд — обычные HTML/CSS/JS без фреймворка (`gui/dist`), поэтому его легко править.
- Бэкенд — Rust + Tauri 2 (`gui/src-tauri/src/lib.rs`): запускает `warpscout scan ... -stream-json`, построчно разбирает события и отправляет их в интерфейс.
- Движок — официальный `warpscout.exe` (MIT). Он лежит в `gui/src-tauri/resources/warpscout.exe` и попадает в установщик. Чтобы обновить движок, замените этот файл бинарником из [релизов warpscout](https://github.com/vernette/warpscout/releases) для Windows amd64.
- Аккаунт и рабочая копия движка: `%LOCALAPPDATA%\WarpScout`.

## Ограничения

- Это оболочка, а не замена клиенту: готовый конфиг всё равно импортируется в AmneziaWG, WireGuard, mihomo, Xray или sing-box.
- Сканирование ходит в сеть и может занимать от нескольких секунд до нескольких минут — всё зависит от провайдера и выбранных проверок.
- `sing-box` не умеет AmneziaWG и MASQUE, поэтому для этих протоколов выбирайте native/mihomo/Xray.

## Лицензия

MIT, как и у upstream warpscout. Движок и идея сканирования — [vernette/warpscout](https://github.com/vernette/warpscout).

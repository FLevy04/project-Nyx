# Nyx

Nyx adalah gateway event dan otak karakter virtual yang generik. Backend ini menerima permintaan dari Streamer.bot untuk membalas chat, membuat pesan pembuka stream, menyapa viewer baru, dan mengirim pengingat otomatis; memilih konteks persona dan lore yang relevan; lalu memanggil API LLM yang kompatibel dengan OpenAI.

Nama **Nyx** adalah nama program. Nama karakter, persona, trigger, lore, gaya bicara, dan seluruh konten lain adalah data di SQLite—bukan konstanta di source. Nyx tidak terikat pada satu karakter atau satu provider LLM tertentu.

## Prinsip

- **Generik dan berbasis data.** Tidak ada nama karakter, lore, trigger, model, host, port, atau token yang ditanam di source generik.
- **Tidak pernah mengirim balasan kosong.** Hanya teks terlihat yang dihitung sebagai jawaban; `reasoning_content`, `reasoning`, `analysis`, `tool_calls`, dan `refusal` tidak pernah dikirim ke chat.
- **Fallback tervalidasi.** Bila provider gagal atau hasilnya tidak valid, pipeline memakai template/topik fallback yang sudah lolos shaping dan validasi. Jika tidak ada fallback yang valid, hasilnya error non-2xx—bukan HTTP 200 dengan body kosong.
- **Batas waktu berlapis.** Setiap percobaan provider dibatasi timeout, total budget profil, dan deadline permintaan. Retry maksimal satu kali per profil dan tidak dilakukan untuk error permanen.
- **Tanpa dependency runtime.** Hanya modul bawaan Node.js (`node:http`, `node:sqlite`, `node:test`, `node:crypto`, `fetch`). Tidak ada `npm install`, tidak memakai Bun, dan tidak ada build step.
- **Rahasia tidak bocor.** `.env` hanya dibaca oleh loader konfigurasi dan tidak pernah dikembalikan lewat API, ditulis ke database, atau dicetak ke log. Logger menyensor nilai secret dan header autentikasi.

## Kebutuhan

- **Node.js 26** (diuji di v26.14.0). Project mendeklarasikan `engines: >=24`, tetapi versi yang dipakai dan diuji saat ini adalah Node 26.
- SQLite tersimpan sebagai file lokal melalui `node:sqlite`—tidak perlu memasang SQLite terpisah.
- Tidak ada dependency npm yang perlu dipasang.

Cek versi Node yang terpasang:

```sh
node --version   # harus v26.x
npm --version
```

## Instalasi

Langkahnya sama di Windows, Debian, dan Linux pada umumnya. Perbedaan hanya di cara memasang Node.js dan menyalin file `.env`.

### 1. Pasang Node.js 26

**Windows**

Unduh installer Node.js 26 dari [nodejs.org](https://nodejs.org) lalu jalankan. Alternatif lewat winget:

```powershell
winget install OpenJS.NodeJS.LTS
```

Tutup dan buka lagi terminal setelah instalasi agar `node` dan `npm` terbaca.

**Debian / Linux**

Gunakan NodeSource untuk Node 26:

```sh
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
sudo apt-get install -y nodejs
```

Jika lebih suka memakai `nvm`:

```sh
nvm install 26
nvm use 26
```

### 2. Ambil project

Letakkan folder Nyx di mana saja. Jika memakai git:

```sh
git clone <URL-repository> nyx
cd nyx
```

Atau unduh dan ekstrak arsip project, lalu buka terminal di folder tersebut.

### 3. Siapkan file `.env`

Salin template konfigurasi:

**Debian / Linux / macOS / Git Bash**

```sh
cp .env.example .env
```

**Windows PowerShell**

```powershell
Copy-Item .env.example .env
```

**Windows CMD**

```cmd
copy .env.example .env
```

Lalu buka `.env` dengan editor teks (Notepad di Windows, `nano .env` di Debian) dan isi minimal `LLM_API_KEY` dan `LLM_MODEL`. Jangan meng-commit `.env` atau membagikan isinya.

### 4. Jalankan Nyx

```sh
npm start
```

Tidak perlu `npm install`. Saat start, Nyx akan membaca `.env`, membuat database beserta migrasi secara otomatis di `DB_PATH`, lalu mulai mendengarkan di `HOST:PORT`.

Hentikan dengan `Ctrl+C`.

### 5. Cek server

Buka di browser:

```text
http://127.0.0.1:8787/api/health
```

Atau lewat terminal:

```sh
curl http://127.0.0.1:8787/api/health
```

Di Windows PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:8787/api/health
```

Respons berisi `status` (`ready` atau `degraded`) dan `checks` berupa boolean. Tidak ada secret, URL, model, atau path yang dikembalikan.

## Endpoint generasi

Keempat endpoint generasi menerima `POST` dengan body JSON dan wajib menyertakan header `x-api-key` yang nilainya sama dengan `API_KEY` di `.env`. Semua endpoint memakai pipeline bersama di `src/brain/generate.js`.

Respons sukses:

- Status `200`, `Content-Type: text/plain; charset=utf-8`, dan body persis teks yang siap dikirim ke chat (tidak pernah kosong).
- Header `X-Nyx-Reply-Kind` (`generated` atau `fallback`), `X-Nyx-Request-Id`, dan `Cache-Control: no-store`.

Contoh request dengan `curl`:

```sh
curl -X POST http://127.0.0.1:8787/api/chat \
  -H "Content-Type: application/json" \
  -H "x-api-key: $API_KEY" \
  -d '{"username":"ViewerName","message":"Lagi main apa?"}'
```

Contoh respons sukses:

```text
HTTP/1.1 200 OK
Content-Type: text/plain; charset=utf-8
X-Nyx-Reply-Kind: generated
X-Nyx-Request-Id: 7d1c5e0a-...
Cache-Control: no-store

Lagi santai main Valorant nih.
```

Jika gagal, respons berupa JSON non-2xx dengan format:

```json
{
  "ok": false,
  "error": {
    "code": "validation_error",
    "message": "message must be a non-empty string.",
    "requestId": "7d1c5e0a-..."
  }
}
```

Kode error antara lain `validation_error` (400), `unauthorized` (401), `payload_too_large` (413), `not_found` (404), `character_not_configured`, `no_autochat_topics`, `provider_unavailable`, `provider_rate_limited`, `provider_bad_response`, `provider_empty_response`, dan `provider_timeout` (503).

### `POST /api/chat`

- Auth: `x-api-key`.
- Body: `username` dan `message` wajib; `userId`, `currentGame`, `streamTitle` opsional.
- Jika `currentGame` atau `streamTitle` diisi dan ada sesi stream aktif, state sesi aktif diperbarui sebelum generasi. Backend tidak memeriksa ulang trigger nama karakter.

```json
{
  "username": "ViewerName",
  "userId": "UCxxxx",
  "message": "Lagi main apa?",
  "currentGame": "Valorant",
  "streamTitle": "Santai malam"
}
```

Respons sukses: `200` teks polos, misalnya `Lagi santai main Valorant nih.`  
Contoh error: `400` `validation_error` bila `message` kosong atau bukan string.

### `POST /api/stream`

- Auth: `x-api-key`.
- Body: `streamTitle` wajib; `currentGame` dan `broadcastId` opsional.
- Setelah validasi, sesi stream baru selalu dimulai dan menggantikan sesi lama, termasuk bila generasi kemudian gagal. Required mention aktif wajib muncul di teks akhir; jika hilang, pipeline memperbaiki secara deterministik atau memakai fallback tervalidasi.

```json
{
  "streamTitle": "Santai malam di Valorant",
  "currentGame": "Valorant",
  "broadcastId": "123456789"
}
```

Respons sukses: `200` teks polos, misalnya `Selamat malam semuanya! Yuk ikuti keseruan stream kali ini, link ada di https://example.test/links`.  
Contoh error: `503` `provider_empty_response` atau `provider_bad_response` bila tidak ada fallback valid yang memuat required mention.

### `POST /api/greetings`

- Auth: `x-api-key`.
- Body: `username` wajib; `userId` dan `message` opsional.
- Lore tidak dimasukkan ke prompt sapaan. Template fallback boleh memakai placeholder `{username}` yang diisi dengan aman.

```json
{
  "username": "NewViewer",
  "userId": "UCxxxx"
}
```

Respons sukses: `200` teks polos, misalnya `Halo NewViewer, selamat datang di stream!`  
Contoh error: `503` `character_not_configured` bila karakter belum dikonfigurasi dan tidak ada fallback valid.

### `POST /api/autochat`

- Auth: `x-api-key`.
- Body opsional: `currentGame`, `streamTitle`; state sesi aktif dipakai bila payload kosong.
- Backend memilih topik aktif secara acak berbobot, menghormati `cooldown_minutes`, menghindari topik yang baru dipakai, lalu mencatat `last_used_at` topik tersebut.

```json
{}
```

Respons sukses: `200` teks polos, misalnya `Jangan lupa say !hello di https://example.test/community ya!`  
Contoh error:

```text
HTTP/1.1 503 Service Unavailable
Content-Type: application/json; charset=utf-8
Cache-Control: no-store

{"ok":false,"error":{"code":"no_autochat_topics","message":"No enabled autochat topic is available.","requestId":"..."}}
```

## Panel admin lokal

Panel admin adalah UI statis tanpa CDN dan tanpa build step yang berjalan di proses backend yang sama. Panel ini hanya aktif bila `ADMIN_TOKEN` di `.env` berisi nilai tidak kosong.

### Mengaktifkan dan membuka panel

1. Isi `ADMIN_TOKEN` dengan token acak yang panjang di `.env`. Jangan menaruh token di source, database, atau contoh C#.
2. Jalankan `npm start`.
3. Buka `http://127.0.0.1:8787/admin` di browser mesin yang sama, lalu masukkan token pada kolom **Admin token** dan klik **Hubungkan**.
4. Token disimpan di `sessionStorage` browser untuk sesi tab tersebut (bukan cookie permanen). Klik **Keluar** untuk menghapusnya dari sesi browser.

Jika `ADMIN_TOKEN` kosong, seluruh `/admin`, `/admin/*`, dan `/api/admin/*` mengembalikan `404 not_found`; panel tidak pernah terbuka tanpa autentikasi. Jika token ada, permintaan ke `/api/admin/*` tanpa atau dengan `X-Admin-Token` yang salah mendapat `401 unauthorized`. Perbandingan token dilakukan constant-time dan token tidak dicatat ke log atau dikembalikan di response.

### Mengakses dari perangkat lain di LAN

1. Set `HOST=0.0.0.0` dan `PORT=8787` (atau port lain) di `.env`.
2. Isi `API_KEY` dan `ADMIN_TOKEN` dengan nilai kuat. Konfigurasi menolak `HOST` non-loopback jika `API_KEY` kosong.
3. Izinkan port tersebut di firewall mesin server (misalnya aturan inbound TCP untuk jaringan lokal saja).
4. Dari perangkat lain di jaringan yang sama, buka `http://<IP-mesin-server>:8787/admin`, lalu masukkan `ADMIN_TOKEN`.

> **Peringatan:** panel admin memakai HTTP biasa dan ditujukan hanya untuk jaringan lokal yang tepercaya. Jangan mengekspos `/admin` atau `/api/admin/*` langsung ke internet publik tanpa lapisan autentikasi jaringan/VPN dan TLS yang memadai.

### Fitur panel

- CRUD character/core prompt (`name`, `language`, `corePrompt`, `styleRules`).
- CRUD lore, viewer overrides, endpoint rules (termasuk endpoint `global`), template/fallback, required mentions, topik autochat, global links, dan endpoint configs.
- Pengaturan global yang di-whitelist: `maxLore`, `maxContextChars`, `generationLogRetentionDays`. Key di luar whitelist ditolak.
- Daftar generation logs dengan filter endpoint, limit, dan pagination.
- Status health/readiness tanpa membocorkan secret.

### Endpoint admin API

Semua endpoint berikut membutuhkan header `X-Admin-Token` dan mengembalikan JSON dengan `Cache-Control: no-store`. Error memakai format `{ "ok": false, "error": { "code", "message", "requestId" } }` dengan status yang sesuai (`400`, `401`, `404`, `409`, `500`).

| Method | Path | Fungsi |
|---|---|---|
| `GET` | `/api/admin/health` | Status health/readiness |
| `GET` | `/api/admin/logs` | Log generasi (`endpoint`, `limit`, `offset`); alias `/api/admin/generation-logs` |
| `GET`, `PUT`, `POST`, `DELETE` | `/api/admin/character` | Character singleton |
| `GET`, `POST` | `/api/admin/lore` | Daftar/tambah lore |
| `GET`, `PUT`, `DELETE` | `/api/admin/lore/:id` | Detail/ubah/hapus lore |
| `GET`, `POST` | `/api/admin/viewer-overrides` | Daftar/tambah overlay viewer |
| `GET`, `PUT`, `DELETE` | `/api/admin/viewer-overrides/:id` | Detail/ubah/hapus overlay viewer |
| `GET`, `POST` | `/api/admin/endpoint-rules` | Daftar/tambah aturan endpoint |
| `GET`, `PUT`, `DELETE` | `/api/admin/endpoint-rules/:id` | Detail/ubah/hapus aturan |
| `GET`, `POST` | `/api/admin/templates` | Daftar/tambah template fallback |
| `GET`, `PUT`, `DELETE` | `/api/admin/templates/:id` | Detail/ubah/hapus template |
| `GET`, `POST` | `/api/admin/required-mentions` | Daftar/tambah required mention |
| `GET`, `PUT`, `DELETE` | `/api/admin/required-mentions/:id` | Detail/ubah/hapus required mention |
| `GET`, `POST` | `/api/admin/autochat-topics` | Daftar/tambah topik autochat |
| `GET`, `PUT`, `DELETE` | `/api/admin/autochat-topics/:id` | Detail/ubah/hapus topik |
| `GET`, `POST` | `/api/admin/global-links` | Daftar/tambah global link |
| `GET`, `PUT`, `DELETE` | `/api/admin/global-links/:id` | Detail/ubah/hapus global link |
| `GET`, `POST` | `/api/admin/endpoint-configs` | Daftar/tambah/upsert endpoint config |
| `GET`, `PUT`, `DELETE` | `/api/admin/endpoint-configs/:endpoint` | Detail/ubah/hapus endpoint config |
| `GET` | `/api/admin/settings` | Nilai setting, default, batas, dan whitelist |
| `GET`, `PUT`, `DELETE` | `/api/admin/settings/:key` | Baca/ubah/reset setting yang di-whitelist |

Validasi simpan mencakup teks wajib tidak kosong, template fallback valid terhadap `max_chars` dan required mention aktif, required mention muat dalam `max_chars` dan muncul di template fallback aktif, perubahan `max_chars` atau global link tidak merusak konfigurasi/template/topik autochat aktif yang ada, URL global link wajib `http`/`https`, dan fallback topik autochat wajib valid terhadap fakta, `must_include`, serta registry link.

## Pemasangan Streamer.bot (YouTube)

Contoh aksi C# Streamer.bot yang siap ditempel ada di folder `streamer-bot/`. Contoh ini ditujukan untuk **live chat YouTube** dan memakai method C# `SendYouTubeMessage`, bukan `SendMessage` milik Twitch. Dokumentasi teknis berbahasa Inggris untuk contoh C# ada di [streamer-bot/README.md](streamer-bot/README.md). Bagian ini merangkum pemasangan dari sisi pengguna Nyx.

> Di Streamer.bot, hubungkan akun **YouTube Broadcaster** (wajib agar chat dan event YouTube terbaca) di **Platforms → YouTube → Accounts**. Akun **Bot Account** opsional; bila bot tidak terhubung, `SendYouTubeMessage` memakai fallback ke akun broadcaster.

### 1. Tentukan URL LAN backend

- Jika Streamer.bot berjalan di mesin yang sama dengan Nyx, gunakan `http://127.0.0.1:8787`.
- Jika Streamer.bot berjalan di perangkat lain dalam LAN:
  1. Set `HOST=0.0.0.0` dan `PORT=8787` (atau port lain) di `.env` Nyx.
  2. Isi `API_KEY` (wajib untuk host non-loopback) dan `ADMIN_TOKEN` dengan nilai kuat.
  3. Jalankan ulang Nyx, lalu izinkan port tersebut di firewall mesin server hanya untuk jaringan lokal.
  4. Dari mesin Streamer.bot, uji `http://<IP-mesin-Nyx>:8787/api/health`. Jika tidak bisa dibuka, Streamer.bot juga tidak akan bisa memanggil backend.
- URL backend untuk Streamer.bot adalah URL LAN tersebut tanpa garis miring akhir, misalnya `http://<IP-mesin-Nyx>:8787`. Gunakan HTTP biasa hanya di jaringan lokal tepercaya; jangan mengekspos port ini ke internet publik.

### 2. Isi global variable Streamer.bot

Buat variabel berikut sebagai global variable persisten di Streamer.bot. Nilai tidak boleh ditulis di source C#.

| Global variable | Nilai |
|---|---|
| `nyx_api_base_url` | URL LAN backend tanpa garis miring akhir. |
| `nyx_api_token` | Nilai `API_KEY` dari `.env` Nyx (bukan `ADMIN_TOKEN`). |
| `nyx_trigger_names` | Daftar nama trigger dipisah koma; pencocokan case-insensitive dengan batas kata. |
| `nyx_bot_name` | Nama tampilan akun bot Streamer.bot, dipakai untuk mengabaikan pesan bot sendiri. |
| `nyx_current_game` | Game/kategori stream saat ini; diperbarui oleh aksi stream start atau bisa diisi manual. |
| `nyx_stream_title` | Judul stream saat ini; diperbarui oleh aksi stream start atau bisa diisi manual. |
| `nyx_broadcast_id` | ID broadcast yang disimpan aksi stream start untuk keperluan moderasi/timeout. |

### 3. Event dan action yang dipasang

| Action | File contoh | Event / trigger Streamer.bot |
|---|---|---|
| Balasan chat | `streamer-bot/ChatAction.cs` | **YouTube → Chat → Message**. Moderasi dan deteksi trigger tetap berjalan di Streamer.bot. |
| Pembuka stream | `streamer-bot/StreamStartAction.cs` | **YouTube → Broadcast → Started**. Tidak ada welcome message hardcoded. |
| Sapaan viewer baru | `streamer-bot/GreetingAction.cs` | **YouTube → Chat → First Words**. |
| Pengingat otomatis | `streamer-bot/AutoChatAction.cs` | Timer Streamer.bot setiap 10 menit. |

Helper bersama ada di `streamer-bot/NyxClient.cs`. Karena Streamer.bot mengompilasi setiap action C# secara terpisah, setiap file action sudah menyertakan helper tersebut sehingga bisa langsung ditempel utuh ke editor C# action. Jika mengubah helper atau timeout, perbarui `NyxClient.cs` lalu salin blok helper yang sama ke semua action.

Aksi chat dan sapaan membaca variabel event YouTube `user` (nama tampilan), `userName` (nama login), dan `userId`; `nyx_bot_name` dicocokkan dengan nama tampilan. Aksi stream start membaca ID dan judul dari variabel YouTube (`broadcastId`/`broadcast.id` dan `broadcast.title`) atau objek `broadcast`, menyimpannya ke global variable, lalu memanggil `/api/stream`. Event Broadcast Started YouTube tidak selalu menyertakan kategori/game; isi `nyx_current_game` manual bila ingin game ikut dikirim, atau biarkan aksi memakai nilai global yang sudah ada.

### 4. Urutan pemasangan

1. Jalankan Nyx, lalu buka panel admin `/admin` dan isi data minimum: character/core prompt, endpoint config untuk endpoint yang dipakai, aturan endpoint, template fallback yang valid, required mention untuk `stream` bila diperlukan, dan minimal satu topik autochat aktif untuk `/api/autochat`.
2. Hubungkan akun YouTube di Streamer.bot (**Platforms → YouTube → Accounts**), aktifkan monitoring broadcast saat live, lalu pastikan channel YouTube milikmu terdeteksi.
3. Buat tujuh global variable Streamer.bot di atas dan isi `nyx_api_base_url`, `nyx_api_token`, `nyx_trigger_names`, serta `nyx_bot_name`.
4. Buat empat action di Streamer.bot, tempel seluruh isi file C# yang sesuai, lalu compile.
5. Pasang trigger/event untuk chat, stream start, dan sapaan viewer baru, serta timer 10 menit untuk auto-chat.
6. Lakukan verifikasi manual (lihat bagian berikut dan detail di [streamer-bot/README.md](streamer-bot/README.md)).

### 5. Troubleshooting singkat

| Gejala | Kemungkinan penyebab dan tindakan |
|---|---|
| HTTP `401 unauthorized` di log Streamer.bot | `nyx_api_token` tidak sama dengan `API_KEY` di `.env` Nyx, ada spasi/newline tambahan, atau token yang dipakai adalah `ADMIN_TOKEN`. Perbaiki global variable `nyx_api_token`. |
| Error `character_not_configured` | Character/core prompt belum diisi atau belum lengkap di database. Buka `/admin`, isi `character` (`name`, `language`, `corePrompt`), lalu simpan. Pastikan juga ada fallback yang valid bila provider gagal. |
| Error `no_autochat_topics` | Tidak ada topik autochat aktif yang eligible (semua disabled atau sedang cooldown). Buka `/admin` → topik autochat, aktifkan minimal satu topik dengan fallback valid, dan periksa `cooldown_minutes`. |
| Error `provider_timeout` / `provider_unavailable` | Provider LLM lambat, tidak dapat dijangkau, atau kredensial/`LLM_BASE_URL`/model di `.env` salah. Cek `/api/health`, log Nyx, dan panel admin. Pastikan timeout C# (default 15 detik) lebih besar dari `REQUEST_DEADLINE_MS` backend. Jika template fallback valid tersedia, Nyx tetap mengirim fallback dengan `X-Nyx-Reply-Kind: fallback`. |
| Panic/error koneksi dari Streamer.bot (`HttpRequestException`, connection refused/timeout) | `nyx_api_base_url` salah, Nyx masih listen di `127.0.0.1` sehingga tidak bisa diakses mesin lain, port diblokir firewall, atau server mati. Set `HOST=0.0.0.0`, izinkan port di firewall LAN, lalu uji `/api/health` dari mesin Streamer.bot. |
| Streamer.bot menampilkan HTTP 404 di area admin | `ADMIN_TOKEN` kosong membuat `/admin` dan `/api/admin/*` nonaktif. Isi `ADMIN_TOKEN` di `.env` lalu jalankan ulang Nyx. |
| Balasan Nyx tidak muncul di live chat YouTube | Pastikan akun YouTube Broadcaster (atau Bot Account) terhubung dan broadcast sedang dimonitor di Streamer.bot. Contoh C# sudah memakai `SendYouTubeMessage`; jika kamu pernah menempel versi lama yang memakai `SendMessage`, salin ulang keempat file action terbaru. Periksa juga log Streamer.bot untuk error `401`/koneksi. |

### 6. Verifikasi manual di Streamer.bot (YouTube)

- Buka `/api/health` dari mesin Streamer.bot dan pastikan server terjangkau.
- Pastikan akun YouTube di Streamer.bot berstatus terhubung dan broadcast live terdeteksi sebelum menguji chat.
- Kirim pesan chat YouTube berisi nama trigger sebagai kata utuh; balasan harus muncul di live chat. Kirim pesan tanpa trigger atau trigger di dalam kata lain; tidak boleh ada panggilan Nyx. Pesan dari `nyx_bot_name` harus diabaikan.
- Jalankan event **YouTube → Broadcast → Started**; periksa `nyx_stream_title` dan `nyx_broadcast_id` terisi (dan `nyx_current_game` bila diisi manual), pembuka stream muncul di live chat, dan required mention stream ada.
- Jalankan event **YouTube → Chat → First Words** dengan viewer baru; sapaan harus muncul di live chat dan tidak pernah kosong.
- Jalankan action auto-chat manual atau tunggu timer 10 menit; pengingat harus muncul di live chat. Jika tidak ada topik, log menunjukkan error `no_autochat_topics` dan tidak ada pesan kosong yang dikirim.
- Hentikan Nyx atau isi token salah; log Streamer.bot harus menampilkan error koneksi/HTTP 401 tanpa mencetak nilai token, dan tidak ada pesan yang dikirim ke chat.

## Konfigurasi `.env`

`.env` hanya untuk rahasia dan pengaturan deployment. Konten seperti persona, lore, aturan, template, dan topik disimpan di database.

| Variabel | Keterangan |
|---|---|
| `HOST`, `PORT` | Alamat listen HTTP. Default contoh `127.0.0.1:8787`. Jika `HOST` bukan loopback, `API_KEY` wajib diisi. |
| `DB_PATH` | Lokasi file SQLite. Path relatif dihitung dari root project, bukan dari direktori kerja saat proses dijalankan. `:memory:` dan path absolut juga didukung. |
| `API_KEY` | Token untuk header `x-api-key` pada endpoint API. |
| `ADMIN_TOKEN` | Token panel admin (`X-Admin-Token`). Tanpa nilai ini, area admin dinonaktifkan. |
| `LLM_BASE_URL` | Base URL OpenAI-compatible (misalnya berakhiran `/v1`) atau URL lengkap `.../chat/completions`. |
| `LLM_API_KEY`, `LLM_MODEL` | Kredensial dan model provider utama. |
| `LLM_TOKEN_PARAM` | Nama field batas output, misalnya `max_tokens` atau `max_completion_tokens`. |
| `LLM_MAX_OUTPUT_TOKENS`, `LLM_TEMPERATURE` | Budget output dan temperature. |
| `LLM_ATTEMPT_TIMEOUT_MS` | Timeout untuk satu percobaan ke provider. |
| `LLM_TOTAL_BUDGET_MS` | Total waktu untuk seluruh percobaan pada satu profil provider. |
| `REQUEST_DEADLINE_MS` | Deadline total satu permintaan, termasuk fallback dan overhead. Urutannya harus `LLM_ATTEMPT_TIMEOUT_MS <= LLM_TOTAL_BUDGET_MS <= REQUEST_DEADLINE_MS`. |
| `LLM_FALLBACK_*` | Provider cadangan opsional. Jika diisi sebagian, konfigurasi ditolak saat boot agar tidak ada fallback setengah jadi. |

Catatan:

- Kredensial LLM yang kosong tidak membuat proses crash. Server tetap jalan, `/api/health` melaporkan `degraded`, dan pipeline akan mencoba provider cadangan bila ada, lalu template database, atau mengembalikan error.
- `.env.example` memakai contoh provider OpenAI-compatible; ganti `LLM_BASE_URL`, model, dan key sesuai provider yang kamu pakai.
- Nilai yang tidak valid (port, angka, URL, urutan deadline) membuat proses berhenti saat boot dengan pesan yang jelas.

## Menjalankan test

Test berjalan sepenuhnya offline memakai fake provider HTTP lokal di port acak—tidak ada panggilan API LLM asli dan tidak butuh API key.

```sh
npm test        # test unit dan integrasi
npm run check   # node --check untuk semua file JavaScript
```

## Status proyek

Nyx dibangun bertahap. **Seluruh fase (Fase 0–4) sudah selesai.**

**Sudah tersedia:**

- Fondasi server HTTP, loader konfigurasi, auth `x-api-key`, batas ukuran body, error JSON konsisten, dan logger dengan redaksi secret.
- SQLite dengan WAL, `foreign_keys=ON`, `busy_timeout`, dan migrasi berversi yang menolak database lebih baru dari kode.
- Skema konten lengkap: karakter, setting, lore, overlay viewer, aturan endpoint, template/fallback, required mention, topik autochat, global link, sesi stream, dan log generasi. Tidak ada seed karakter atau lore bawaan.
- Pipeline inti di `src/brain/`: retrieval lore berbasis keyword, prompt berlapis, validasi endpoint, fallback, dan pencatatan log tanpa prompt lengkap/secret.
- Adapter provider OpenAI-compatible dengan profil utama dan cadangan opsional, ekstraksi teks terlihat, retry terbatas, dan deadline berlapis yang dibagi bersama seluruh profil.
- `GET /api/health`.
- Empat endpoint generasi: `POST /api/chat`, `POST /api/stream`, `POST /api/greetings`, dan `POST /api/autochat`, lengkap dengan validasi input, header kontrak, state sesi stream, required mention stream, dan rotasi topik autochat berbobot/cooldown.
- Panel web statis di `/admin` dan Admin API tervalidasi di `/api/admin/*` dengan autentikasi `X-Admin-Token`, CRUD semua konten, setting whitelist, generation logs, dan health/readiness.
- Contoh C# Streamer.bot di `streamer-bot/` (`NyxClient.cs`, `ChatAction.cs`, `StreamStartAction.cs`, `GreetingAction.cs`, `AutoChatAction.cs`) beserta dokumentasi pemasangan berbahasa Inggris di [streamer-bot/README.md](streamer-bot/README.md).
- Test offline untuk seluruh endpoint, panel admin, provider utama/cadangan, deadline/retry, anti-respons-kosong, validasi lintas tabel, dan contoh C# Streamer.bot.

## Struktur project

```text
src/
  index.js, server.js, http-error.js, health.js, config.js, logger.js
  admin/
    auth.js, validation.js
  db/
    connection.js
    repositories/
  brain/
    generate.js, context.js, retrieval.js, prompt.js,
    validators.js, fallback.js, topics.js
  providers/
    registry.js, openai-compatible.js, extract.js,
    shaping.js, errors.js
  routes/
    chat.js, stream.js, greetings.js, autochat.js,
    admin.js, common.js, index.js
admin/
  public/
    index.html, admin.css, admin.js
streamer-bot/
  NyxClient.cs, ChatAction.cs, StreamStartAction.cs,
  GreetingAction.cs, AutoChatAction.cs, README.md
test/
  fixtures/
  unit/
  integration/
scripts/check.js
```

## Keamanan

- Jangan pernah meng-commit `.env`, API key, atau token admin.
- Panel admin hanya ditujukan untuk jaringan lokal tepercaya, bukan internet publik. Jangan mengekspos `/admin` atau `/api/admin/*` langsung ke internet tanpa lapisan autentikasi jaringan/VPN dan TLS yang memadai.
- Saat memakai `HOST=0.0.0.0` di LAN, pastikan `API_KEY` dan `ADMIN_TOKEN` terisi, dan batasi akses port di firewall ke jaringan lokal.
- UI admin tidak memuat aset dari CDN, tidak memakai `innerHTML` untuk data server, dan hanya menyimpan token di `sessionStorage`.

## Lisensi

MIT — lihat [LICENSE](LICENSE).

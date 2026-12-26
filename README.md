# Nyx

Nyx adalah gateway event dan otak karakter virtual yang generik. Backend ini nantinya menerima permintaan dari Streamer.bot untuk membalas chat, membuat pesan pembuka stream, menyapa viewer baru, dan mengirim pengingat otomatis; memilih konteks persona/lore yang relevan; lalu memanggil API LLM yang kompatibel dengan OpenAI.

Nama "Nyx" adalah nama program. Nama karakter, persona, trigger, lore, gaya bicara, dan seluruh isi lain adalah data di SQLite, bukan konstanta di source.

## Prinsip

- **Generik dan berbasis data.** Tidak ada nama karakter, lore, trigger, model, host, port, atau token yang ditanam di source generik.
- **Anti-respons kosong.** Hanya teks terlihat yang dihitung sebagai jawaban. `reasoning_content`, `reasoning`, `analysis`, `tool_calls`, dan `refusal` tidak pernah dikirim ke chat.
- **Fallback yang tervalidasi.** Bila provider gagal atau hasilnya tidak valid, pipeline memakai template/topik fallback yang sudah lolos shaping dan validasi. Jika fallback tidak ada, hasilnya error non-2xx, bukan sukses dengan body kosong.
- **Batas waktu berlapis.** Setiap percobaan provider dibatasi timeout, total budget profil, dan deadline permintaan. Retry dibatasi maksimal satu kali per profil dan tidak dilakukan untuk error permanen.
- **Offline dan tanpa dependency runtime.** Test memakai fake provider HTTP lokal di port acak, tanpa API key asli dan tanpa jaringan keluar. Tidak ada dependency npm runtime, tidak memakai Bun, dan tidak ada build step.
- **Rahasia tidak bocor.** `.env` hanya dibaca oleh loader konfigurasi dan tidak pernah dikembalikan lewat API, ditulis ke database, atau dicetak ke log. Logger menyensor nilai secret yang dikonfigurasi dan header autentikasi.

## Kebutuhan

- **Node.js 24 LTS** (disarankan di Debian). Project memakai ESM dan modul bawaan seperti `node:http`, `node:sqlite`, `node:test`, `node:crypto`, dan `fetch`.
- Tidak ada `npm install` yang diperlukan karena tidak ada dependency runtime.
- SQLite tersimpan sebagai file lokal melalui `node:sqlite`.

## Konfigurasi

1. Salin template:

   ```sh
   cp .env.example .env
   ```

2. Isi nilai di `.env`. Jangan pernah meng-commit `.env` atau menyalin token asli ke source/test/dokumentasi.

Variabel utama:

| Variabel | Keterangan |
|---|---|
| `HOST`, `PORT` | Alamat listen HTTP. Default contoh `127.0.0.1:8787`. Jika `HOST` bukan loopback, `API_KEY` wajib diisi. |
| `DB_PATH` | Lokasi SQLite. Path relatif dihitung dari root project, bukan dari direktori kerja saat proses dijalankan. `:memory:` dan path absolut juga didukung. |
| `API_KEY` | Token untuk header `x-api-key` pada endpoint API mendatang. |
| `ADMIN_TOKEN` | Token panel admin mendatang. Tanpa nilai ini, area admin tetap dinonaktifkan. |
| `LLM_BASE_URL` | Base URL OpenAI-compatible (misalnya berakhiran `/v1`) atau URL lengkap `.../chat/completions`. |
| `LLM_API_KEY`, `LLM_MODEL` | Kredensial dan model provider utama. |
| `LLM_TOKEN_PARAM` | Nama field batas output, misalnya `max_tokens` atau `max_completion_tokens`. |
| `LLM_MAX_OUTPUT_TOKENS`, `LLM_TEMPERATURE` | Budget output dan temperature. |
| `LLM_ATTEMPT_TIMEOUT_MS`, `LLM_TOTAL_BUDGET_MS`, `REQUEST_DEADLINE_MS` | Timeout per percobaan, budget satu profil, dan deadline total permintaan. Urutannya harus masuk akal. |
| `LLM_FALLBACK_*` | Provider cadangan opsional. Jika diisi sebagian, konfigurasi ditolak saat boot agar tidak ada fallback setengah jadi. |

Kredensial LLM yang kosong tidak membuat proses crash. `/api/health` akan melaporkan status `degraded`; pipeline akan mencoba fallback provider bila ada, lalu template DB, atau mengembalikan error.

## Menjalankan

```sh
npm start       # menjalankan server HTTP
npm run dev     # menjalankan server dengan node --watch
npm test        # test unit dan integrasi offline
npm run check   # node --check untuk semua file JavaScript
```

Database dan migrasi dibuat otomatis saat start. Migrasi berversi, idempoten, dan menolak database yang versinya lebih baru daripada kode.

## Status saat ini

### Selesai — Fase 0 (fondasi)

- `package.json` ESM tanpa dependency, `.env.example`, loader/validasi konfigurasi.
- Resolusi `.env` dan `DB_PATH` relatif terhadap root project.
- SQLite dengan WAL, `foreign_keys=ON`, `busy_timeout`, dan tabel `schema_migrations`.
- Server HTTP dengan hook route internal, auth `x-api-key`, batas ukuran body, penanganan error JSON, dan guard bila header respons sudah terkirim.
- `GET /api/health` (publik) yang melaporkan kesiapan tanpa membocorkan secret.
- Logger terstruktur dengan redaksi secret dan fake provider HTTP untuk test.

### Selesai — Fase 1 (pipeline inti)

- Migrasi versi 2 (`content_schema`) berisi tabel konten yang dapat diedit: `character`, `settings`, `lore`, `viewer_overrides`, `endpoint_configs`, `endpoint_rules`, `templates`, `required_mentions`, `autochat_topics`, `global_links`, `stream_sessions`, dan `generation_logs`. Tidak ada seed karakter atau lore.
- Repository prepared-statement per tabel dengan validasi, pengurutan deterministik, dan pelewatan baris tidak valid hasil edit DB langsung.
- Retrieval lore berbasis keyword deterministik: normalisasi NFKC + lowercase, tokenisasi dengan batas kata, frasa multi-kata, prioritas, `maxLore`, dan `maxContextChars`. Lore `core`/`always_include` mendapat prioritas budget.
- Penyusun konteks dan prompt berlapis: core karakter, aturan global, aturan endpoint, overlay viewer, state stream aktif, lore relevan, materi endpoint, dan input pengguna sebagai data tidak tepercaya.
- Adapter provider OpenAI-compatible dengan profil utama dan cadangan opsional, ekstraksi teks terlihat, retry terbatas, deadline berlapis, serta kontrak anti-respons-kosong.
- Shaping teks berbasis grapheme (aman untuk emoji/ZWJ), pembersihan karakter kontrol/tak terlihat, dan pemotongan sesuai `max_chars` per endpoint.
- Validator endpoint, validasi template/topik fallback saat disimpan, perbaikan deterministik required mention untuk stream, dan penolakan command/URL karangan untuk autochat.
- Pipeline bersama `src/brain/generate.js` yang memilih provider, memvalidasi hasil, memakai fallback tervalidasi, dan mencatat log generasi tanpa prompt lengkap/secret. Rotasi retensi log memakai setting `generationLogRetentionDays`.
- Test offline mencakup shaping, retrieval, repository, validasi, provider anti-empty, retry/deadline, fallback, prompt injection delimiter, overlay, required mention, dan autochat.

### Belum tersedia (Fase 2–4)

- Endpoint publik `/api/chat`, `/api/stream`, `/api/greetings`, `/api/autochat` belum dipasang ke server. Saat ini hanya `GET /api/health` yang tersedia.
- Pipeline generasi sudah ada sebagai modul, tetapi belum dihubungkan ke route HTTP.
- Penulisan state sesi stream dari endpoint, pemilihan topik autochat acak berbobot beserta cooldown/rotasi, dan wiring endpoint belum dikerjakan.
- Area `/admin` dan `/api/admin/*` belum tersedia; seluruh path admin saat ini mengembalikan `not_found`.
- Contoh C# Streamer.bot di folder `streamer-bot/` belum dibuat.

## Rencana singkat

- **Fase 2 — Empat endpoint:** memasang `/api/chat`, `/api/stream`, `/api/greetings`, dan `/api/autochat` di atas pipeline bersama, termasuk state sesi stream dan rotasi topik autochat, dengan validasi HTTP serta test offline.
- **Fase 3 — Admin API dan panel web:** CRUD tervalidasi untuk seluruh konten/konfigurasi, autentikasi `X-Admin-Token` constant-time, UI statis tanpa CDN/build, log generasi, dan health.
- **Fase 4 — Integrasi Streamer.bot dan hardening:** contoh C# baru di `streamer-bot/`, dokumentasi pemasangan, dukungan fallback provider, dan verifikasi deadline/retry.

## Struktur singkat

```text
src/
  index.js, server.js, config.js, logger.js
  db/
    connection.js
    repositories/
  brain/
    generate.js, context.js, retrieval.js, prompt.js,
    validators.js, fallback.js
  providers/
    registry.js, openai-compatible.js, extract.js,
    shaping.js, errors.js
test/
  fixtures/
  unit/
  integration/
scripts/check.js
```

Panel admin nantinya hanya ditujukan untuk jaringan lokal tepercaya, bukan internet publik. Jangan mengekspos server ini langsung ke internet tanpa lapisan autentikasi dan jaringan yang memadai.

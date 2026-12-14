# 🛡️ PantauAnak — Portal & Aplikasi Kawalan Ibu Bapa Masa Nyata

Sistem kawalan ibu bapa yang telus dan lengkap terdiri daripada:
- **Backend & Portal Web Ibu Bapa** (`server/`): Node.js + WebSocket + SQLite terbina dalam (`node:sqlite`).
- **Aplikasi Android Anak** (`android-app/`): APK asli (`PantauAnak.apk`, Android 8.0–15) yang boleh terus dipasang pada telefon anak.

---

## Ciri Utama
1. **Pemantauan App Aktif Langsung (*Live*):** Lihat aplikasi apa yang sedang dibuka oleh anak, status skrin (menyala/padam), dan paras bateri secara masa nyata.
2. **Paparan Skrin Langsung Atas Permintaan (*Live Screen*):** Minta strim paparan skrin terus ke portal ibu bapa (menggunakan Android `MediaProjection` dengan notifikasi aktif yang telus di telefon anak).
3. **Laporan Penggunaan & Garis Masa Aktiviti:** Rekod masa skrin harian mengikut aplikasi, graf trend 7 hari, dan log penukaran aplikasi.
4. **Had Masa Skrin & Jadual Waktu Tidur:** Tetapkan had minit harian dan jadual waktu tidur automatik (cth. 22:00 – 06:30).
5. **Sekat Aplikasi & Jeda Telefon:** Sekat app tertentu (YouTube, TikTok, Roblox, dsb.) atau jeda keseluruhan telefon anak secara langsung dari portal.
6. **Lokasi GPS Semasa:** Peta OpenStreetMap, pautan Google Maps, dan sejarah lokasi terkini.
7. **Mod Simulasi Terbina Dalam:** Uji semua ciri di portal dengan 1 klik (*Tambah Telefon Simulasi*) sebelum memasang APK.

---

## Cara Menjalankan Portal & Backend

```bash
cd server
npm start
```

- Buka portal di pelayar: `http://localhost:3080` (atau `http://<IP-WiFi-anda>:3080` dari telefon ibu bapa).
- **Akaun Lalai (sedia ada):**
  - Emel: `ibubapa@pantau.local`
  - Kata laluan: `pantau123`
  *(Anda juga boleh mendaftar akaun baharu terus di skrin log masuk).*

---

## Cara Memasang & Memautkan App Anak (`PantauAnak.apk`)

1. Fail APK yang telah dibina dan ditandatangani terletak di:
   `android-app/build/PantauAnak.apk`
   *(Juga boleh dimuat turun terus dari butang **Muat Turun APK Anak** di portal web).*
2. Pasang `PantauAnak.apk` di telefon Android anak.
3. Di Portal Ibu Bapa, klik **+ Tambah** untuk mencipta peranti anak dan dapatkan **Kod Pasangan 6 digit** serta **Server URL**.
4. Buka aplikasi **PantauAnak** di telefon anak, masukkan Server URL (cth. `http://192.168.1.10:3080`) dan Kod Pasangan 6 digit, kemudian klik **Pautkan Peranti Sekarang**.
5. Aktifkan semua 4 kebenaran pada senarai semak dalam app:
   - **Akses Penggunaan App** (*Usage Access*)
   - **Papar Atas App** (*Display Over Other Apps* — untuk skrin sekatan)
   - **Lokasi GPS**
   - **Notifikasi**

> **Nota Keselamatan & Ketelusan Android:**
> PantauAnak direka sebagai perisian kawalan ibu bapa yang telus. Notifikasi aktif sentiasa dipaparkan pada telefon anak, dan perkongsian skrin langsung memerlukan pengesahan rasmi sistem Android (`MediaProjection`).

---

## Membina Semula APK (Jika Mengubah Kod Android)

```bash
bash android-app/build-apk.sh
```

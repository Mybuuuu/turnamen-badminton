# Turnamen Badminton — Fase Grup

Website statis untuk mencatat hasil fase grup (ganda, BO3, skor BWF 15×3) dan menghitung klasemen otomatis.

## Cara memakai
Buka `index.html` langsung di browser (klik dua kali). Tidak perlu server, akun, atau internet.
Hasil disimpan di penyimpanan lokal (localStorage) browser yang dipakai. Jika ada hasil tersimpan dari aturan lama (21 poin), aplikasi menampilkannya untuk ditinjau agar panitia dapat memasukkan ulang atau menghapusnya.

## Struktur
- `js/data.js` — daftar tim & jadwal round-robin bawaan (tidak terhapus oleh reset).
- `js/scoring.js` — aturan skor gim BWF 15×3 (target 15, selisih 2 sejak 14–14, batas 21 pada 20–20) & validasi BO3.
- `js/standings.js` — perhitungan klasemen, tie-break, dan calon finalis.
- `js/storage.js` — simpan/muat/hapus hasil di localStorage serta pemisahan hasil lama.
- `js/insights.js` — pengolahan data visual "Insight Klasemen" (progres, pemimpin, jarak poin, selisih poin reli tertinggi, diagram batang) dan bracket "Playoff Final" (termasuk deteksi konflik pemain).
- `js/app.js` — tampilan dashboard, bracket playoff, insight klasemen, form skor, dialog konfirmasi.
- `css/styles.css` — gaya tampilan responsif.
- `tests/run-tests.js` — uji logika: `node tests/run-tests.js`.

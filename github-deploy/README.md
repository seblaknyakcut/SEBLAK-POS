# SEBLAK POS

Aplikasi kasir baru yang dibuat dari referensi `Kasirin Fresin POS` tanpa mengubah folder referensi.

Fitur yang dipangkas dari aplikasi ini:

- Halaman dapur
- Self order
- Delivery
- Take away lewat aplikasi self order

Fitur utama yang tetap tersedia:

- Dashboard
- Kasir POS
- Pesanan
- Produk
- Stok
- Laporan
- Settings

Alur kasir cepat:

- Kolom pencarian POS bisa menerima kode barang/SKU.
- Ketik kode barang lalu tekan Enter untuk memasukkan 1 item ke keranjang.
- Produk tetap bisa dicari berdasarkan nama seperti biasa.

Jalankan dengan membuka `index.html` di browser, atau pakai static server lokal dari folder ini.

Supabase:

- URL: `https://yqgnvdcceqnvnuzfhmpe.supabase.co`
- Anon key dipasang di `app.js`
- SQL database baru: `supabase/seblak_pos_multi_merchant_schema.sql`
- Katalog produk dibuat global, sedangkan transaksi memakai `merchant_id`.

## User dan merchant

- Tab Settings > User berisi akun Admin dan daftar Merchant. Merchant baru dibuat bersama akun kasir (username dan PIN).
- Setiap akun kasir selalu mendapat menu Pesanan, termasuk akun lama dengan akses menu tersimpan. Daftar dan tindakan pesanan kasir mengikuti merchant yang ditetapkan. Owner/Admin dapat memilih Semua merchant atau satu merchant di Dashboard dan Pesanan.
- Owner dan kasir dapat membuka Stok. Kasir juga dapat membukanya lewat Kelola Stok di halaman Pesanan. Status dan sisa stok produk, varian, serta status add-on diatur per merchant.
- Transaksi lama tanpa identitas merchant dihitung sebagai `SEBLAK-UTAMA`.
- Untuk database Supabase yang sudah ada, jalankan `supabase/migrations/20261018_merchant_accounts.sql` di SQL Editor setelah backup. Migrasi ini tidak dijalankan otomatis oleh aplikasi. Jika migrasi belum diterapkan, transaksi merchant baru tetap lokal/antrean dan tidak akan dikirim sebagai merchant utama.
- Login username/PIN masih disimpan di sisi klien melalui `store_settings.self_order_settings`. Ini **belum** isolasi keamanan multi-tenant. Sebelum digunakan oleh merchant yang tidak saling dipercaya, pindahkan autentikasi ke server/Supabase Auth dan terapkan RLS per merchant pada tabel serta view yang relevan.
- Tes logika merchant: `node --test tests/merchant-scope.test.cjs`.

## Stok per merchant

- Terapkan `supabase/migrations/20261207_merchant_stock.sql` setelah skema Seblak POS. Migrasi menyalin stok lama ke merchant utama dan tidak menyalin saldonya ke merchant lain.
- Kasir mengelola stok merchant sendiri. Owner memilih merchant lewat halaman Stok. Pilihan Tersedia menjual tanpa batas jumlah, Menipis menetapkan sisa, dan Habis menghentikan penjualan. Add-on mempunyai pilihan Tersedia dan Habis.
- Saat stok per merchant aktif, POS memerlukan koneksi untuk mengesahkan stok ketika menyimpan pesanan baru atau menambah item. Pemeriksaan dan pengurangan stok berjalan dalam satu transaksi database. Self Order pelanggan belum diaktifkan.
- Pesanan lama yang tertunda sebelum migrasi masih memakai jalur stok lama. Selesaikan antrean tersebut sebelum menerapkan migrasi agar saldo awal merchant utama sesuai dengan kondisi terbaru.

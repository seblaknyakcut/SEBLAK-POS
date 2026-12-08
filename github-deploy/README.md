# SEBLAK POS

Aplikasi kasir baru yang dibuat dari referensi `Kasirin Fresin POS` tanpa mengubah folder referensi.

Fitur yang dipangkas dari aplikasi ini:

- Halaman dapur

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
- Owner/Admin bisa mengaktifkan atau menonaktifkan menu Pesanan dan Stok di akses masing-masing merchant. Daftar dan tindakan pesanan kasir mengikuti merchant yang ditetapkan. Owner/Admin dapat memilih Semua merchant atau satu merchant di Dashboard dan Pesanan.
- Kasir dengan akses Stok dapat membukanya dari menu atau lewat Kelola Stok jika akses Pesanan juga aktif. Status dan sisa stok produk, varian, serta status add-on diatur per merchant.
- Transaksi lama tanpa identitas merchant dihitung sebagai `SEBLAK-UTAMA`.
- Untuk database Supabase yang sudah ada, jalankan `supabase/migrations/20261018_merchant_accounts.sql` di SQL Editor setelah backup. Migrasi ini tidak dijalankan otomatis oleh aplikasi. Jika migrasi belum diterapkan, transaksi merchant baru tetap lokal/antrean dan tidak akan dikirim sebagai merchant utama.
- Login username/PIN masih disimpan di sisi klien melalui `store_settings.self_order_settings`. Ini **belum** isolasi keamanan multi-tenant. Sebelum digunakan oleh merchant yang tidak saling dipercaya, pindahkan autentikasi ke server/Supabase Auth dan terapkan RLS per merchant pada tabel serta view yang relevan.
- Tes logika merchant: `node --test tests/merchant-scope.test.cjs`.

## Stok per merchant

- Terapkan `supabase/migrations/20261207_merchant_stock.sql` setelah skema Seblak POS. Migrasi menyalin stok lama ke merchant utama dan tidak menyalin saldonya ke merchant lain.
- Kasir mengelola stok merchant sendiri. Owner memilih merchant lewat halaman Stok. Pilihan Tersedia menjual tanpa batas jumlah, Menipis menetapkan sisa, dan Habis menghentikan penjualan. Add-on mempunyai pilihan Tersedia dan Habis.
- Saat stok per merchant aktif, POS memerlukan koneksi untuk mengesahkan stok ketika menyimpan pesanan baru atau menambah item. Pemeriksaan dan pengurangan stok berjalan dalam satu transaksi database.
- Pesanan lama yang tertunda sebelum migrasi masih memakai jalur stok lama. Selesaikan antrean tersebut sebelum menerapkan migrasi agar saldo awal merchant utama sesuai dengan kondisi terbaru.

## Self Order pelanggan

- Halaman pelanggan menggunakan antarmuka dan alur Pizzain. Buka `pesan/?merchant=KODE_MERCHANT` untuk memilih layanan atau `order/?merchant=KODE_MERCHANT&table=A-1` untuk QR meja.
- Tautan lama `self-order.html?merchant=KODE_MERCHANT` tetap membuka Self Order.
- Menu menampilkan produk aktif di POS dengan harga katalog dan ketersediaan stok masing-masing merchant. Kasir harus membuka sesi merchant sebelum pelanggan bisa mengirim pesanan.
- Pelanggan makan di tempat atau memilih pengambilan segera maupun terjadwal. Pelanggan membayar di outlet. Pesanan masuk ke daftar Pesanan merchant terkait.
- Terapkan `supabase/migrations/20261208_merchant_self_order.sql` dan `supabase/migrations/20261208152000_merchant_customer_checkout.sql` setelah migrasi stok per merchant. Supabase memeriksa harga dan menyimpan pesanan serta perubahan stok dalam satu transaksi.

## Delivery pelanggan

- Buka `delivery/?merchant=KODE_MERCHANT` untuk melihat menu Delivery dan menyiapkan keranjang mengikuti alur Pizzain.
- Checkout Delivery belum dibuka.

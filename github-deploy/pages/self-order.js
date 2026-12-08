"use strict";

const supabaseUrl = "https://yqgnvdcceqnvnuzfhmpe.supabase.co";
const supabaseKey = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlxZ252ZGNjZXFudm51emZobXBlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTEzNDA5NTksImV4cCI6MjEwNjkxNjk1OX0.B0EKdmDHU6Wql85n9pH6mPYCe8g8pwFU4P_lUP35UAo";
const params = new URLSearchParams(location.search);
const merchantCode = params.get("merchant")?.trim() || "";
const isDelivery = params.get("layanan") === "delivery";
const pendingKey = "seblak:self-order:pending:" + merchantCode;
const currency = new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 2 });
const element = id => document.getElementById(id);
const status = element("status");
const feedback = element("feedback");
const orderForm = element("order");
const itemForm = element("item-form");
const itemDialog = element("item-dialog");
const cart = [];
let products = [];
let acceptingOrders = false;
let selectedProduct;
let pending = isDelivery ? null : JSON.parse(sessionStorage.getItem(pendingKey) || "null");
let submitting = false;

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const cents = value => Math.round(Number(value) * 100);
const lineTotal = line => (cents(line.price) + line.addons.reduce((sum, addon) => sum + cents(addon.price), 0)) * line.qty;
const total = () => cart.reduce((sum, line) => sum + lineTotal(line), 0) / 100;

async function rpc(name, parameters) {
  const response = await fetch(supabaseUrl + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: supabaseKey, "Content-Type": "application/json" },
    body: JSON.stringify(parameters),
    signal: AbortSignal.timeout(15000)
  });
  const body = await response.json();
  if (response.ok) return body;
  const error = new Error(body.code === "P0001" ? body.message : "Pesanan belum bisa diproses. Coba lagi.");
  error.rejected = response.status >= 400 && response.status < 500;
  throw error;
}

function productAvailable(product) {
  return product.available && (!product.has_variants || product.variants.some(variant => variant.available));
}

async function loadMenu() {
  element("reload").hidden = true;
  status.textContent = "Memuat menu…";
  try {
    const menu = await rpc("self_order_menu", { p_merchant_code: merchantCode });
    if (!menu) {
      status.textContent = "Tautan toko ini tidak aktif. Minta tautan Self Order dari kasir.";
      return;
    }
    element("merchant").textContent = menu.name;
    document.title = menu.name + (isDelivery ? " | Delivery" : " | Self Order");
    products = menu.products;
    acceptingOrders = !isDelivery && menu.accepting_orders;
    const dropdown = element("category");
    const current = dropdown.value;
    dropdown.replaceChildren(new Option("Semua kategori", ""), ...[...new Set(products.map(product => product.category))]
      .map(category => new Option(category, category)));
    if ([...dropdown.options].some(option => option.value === current)) dropdown.value = current;
    element("filters").hidden = !products.length;
    status.textContent = isDelivery || acceptingOrders ? "" : "Self Order dibuka setelah kasir membuka sesi.";
    element("reload").hidden = isDelivery || acceptingOrders;
    renderMenu();
    renderCart();
  } catch {
    status.textContent = "Menu belum bisa dimuat. Periksa koneksi lalu coba lagi.";
    element("reload").hidden = false;
  }
}

function renderMenu() {
  const query = element("search").value.trim().toLocaleLowerCase("id");
  const category = element("category").value;
  const groups = new Map();
  for (const product of products) {
    if (category && product.category !== category || !product.name.toLocaleLowerCase("id").includes(query)) continue;
    if (!groups.has(product.category)) groups.set(product.category, []);
    groups.get(product.category).push(product);
  }
  element("menu").innerHTML = groups.size ? [...groups].map(([name, items]) =>
    '<section class="menu-category"><h3>' + escapeHtml(name) + '</h3>' + items.map(product => {
      const variants = product.variants.filter(variant => variant.available);
      const price = variants.length ? Math.min(...variants.map(variant => Number(variant.price))) : product.price;
      const available = productAvailable(product);
      return '<article class="product"><div><strong>' + escapeHtml(product.name) + '</strong>'
        + (product.description ? '<p>' + escapeHtml(product.description) + '</p>' : '')
        + '<p>' + (variants.length ? 'Mulai ' : '') + currency.format(price) + '</p></div>'
        + '<button type="button" data-product="' + escapeHtml(product.id) + '" aria-label="'
        + escapeHtml((available ? "Pilih " : "Habis: ") + product.name) + '"' + (!available || pending ? ' disabled' : '')
        + '>' + (available ? 'Pilih' : 'Habis') + '</button></article>';
    }).join("") + '</section>').join("") : '<p>' + (products.length ? 'Menu tidak ditemukan.' : 'Menu belum tersedia.') + '</p>';
}

function openItem(product) {
  if (!productAvailable(product) || pending) return;
  selectedProduct = product;
  element("item-name").textContent = product.name;
  itemForm.reset();
  element("item-options").innerHTML = (product.has_variants
    ? '<label>Varian<select name="variant" required><option value="">Pilih varian</option>'
      + product.variants.map(variant => '<option value="' + escapeHtml(variant.key) + '"' + (variant.available ? '' : ' disabled') + '>'
        + escapeHtml(variant.label) + ' · ' + (variant.available ? currency.format(variant.price) : 'Habis') + '</option>').join("")
      + '</select></label>' : '')
    + (product.addons.length ? '<fieldset><legend>Tambahan</legend>'
      + product.addons.map(addon => '<label class="check"><input type="checkbox" name="addon" value="' + escapeHtml(addon.id)
        + '"><span>' + escapeHtml(addon.name) + ' · ' + currency.format(addon.price) + '</span></label>').join("") + '</fieldset>' : '');
  itemDialog.showModal();
}

function renderCart() {
  const cartLink = element("cart-link");
  orderForm.hidden = !cart.length || !acceptingOrders || Boolean(pending);
  element("retry").hidden = !pending || submitting;
  cartLink.hidden = !cart.length || Boolean(pending);
  cartLink.textContent = "Keranjang · " + currency.format(total());
  element("cart").innerHTML = pending ? '<p>Pesanan sedang diperiksa. Gunakan tombol di bawah untuk mencoba lagi jika belum berhasil.</p>'
    : !cart.length ? (element("receipt").hidden ? '<p>Keranjang masih kosong.</p>' : '') : cart.map((line, index) =>
      '<div class="cart-item"><div><strong>' + line.qty + ' × ' + escapeHtml(line.name) + '</strong>'
      + (line.variant ? '<p>' + escapeHtml(line.variant) + '</p>' : '')
      + (line.addons.length ? '<p>' + escapeHtml(line.addons.map(addon => addon.name).join(", ")) + '</p>' : '')
      + '<p>' + currency.format(lineTotal(line) / 100) + '</p></div><button type="button" class="secondary remove" data-remove="'
      + index + '" aria-label="Hapus ' + escapeHtml(line.name) + '">Hapus</button></div>').join("")
      + '<p class="total"><strong>Total</strong><strong>' + currency.format(total()) + '</strong></p>';
}

function registerItem(event) {
  event.preventDefault();
  const data = new FormData(itemForm);
  const product = selectedProduct;
  const variant = product.variants.find(option => option.key === data.get("variant") && option.available);
  if (cart.length >= 30) {
    feedback.textContent = "Keranjang dibatasi 30 baris. Hapus item untuk menambahkan yang lain.";
    itemDialog.close();
    return;
  }
  const addons = product.addons.filter(addon => data.getAll("addon").includes(addon.id));
  if (addons.length > 12) {
    itemForm.elements.qty.setCustomValidity("Pilih maksimal 12 tambahan.");
    itemForm.reportValidity();
    return;
  }
  cart.push({
    id: product.id, name: product.name, price: Number(variant?.price ?? product.price),
    variant: variant?.label, variantKey: variant?.key || "", qty: Number(data.get("qty")), addons
  });
  itemDialog.close();
  element("receipt").hidden = true;
  feedback.textContent = "";
  renderCart();
}

async function sendOrder() {
  if (!pending || submitting) return;
  submitting = true;
  feedback.textContent = "Mengirim pesanan…";
  renderCart();
  renderMenu();
  try {
    const order = await rpc("self_order_submit", pending);
    sessionStorage.removeItem(pendingKey);
    pending = null;
    cart.length = 0;
    feedback.textContent = "";
    const receipt = element("receipt");
    receipt.innerHTML = '<h3>Pesanan diterima</h3><strong>' + escapeHtml(order.number) + '</strong><p>Meja '
      + escapeHtml(order.table) + ' · ' + currency.format(order.total) + '</p><p>Sebutkan nomor ini saat membayar di kasir.</p>';
    receipt.hidden = false;
    loadMenu();
  } catch (error) {
    if (error.rejected) {
      sessionStorage.removeItem(pendingKey);
      pending = null;
      feedback.textContent = error.message;
      loadMenu();
    } else {
      feedback.textContent = "Belum ada konfirmasi. Coba kirim lagi untuk memeriksa pesanan yang sama.";
    }
  } finally {
    submitting = false;
    renderCart();
    renderMenu();
  }
}

orderForm.addEventListener("submit", event => {
  event.preventDefault();
  if (isDelivery || !acceptingOrders || pending || !cart.length) return;
  const data = new FormData(orderForm);
  pending = {
    p_merchant_code: merchantCode, p_request_id: crypto.randomUUID(),
    p_customer: data.get("customer"), p_table: data.get("table"), p_note: data.get("note"),
    p_items: cart.map(line => ({ product_id: line.id, variant_key: line.variantKey, qty: line.qty, addons: line.addons.map(addon => addon.id) })),
    p_expected_total: total()
  };
  sessionStorage.setItem(pendingKey, JSON.stringify(pending));
  sendOrder();
});

element("menu").addEventListener("click", event => {
  const button = event.target.closest("[data-product]");
  if (button) openItem(products.find(product => product.id === button.dataset.product));
});
element("cart").addEventListener("click", event => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;
  cart.splice(Number(button.dataset.remove), 1);
  renderCart();
  element("cart").querySelector("button")?.focus();
});
element("search").addEventListener("input", renderMenu);
element("category").addEventListener("change", renderMenu);
element("reload").addEventListener("click", loadMenu);
element("retry").addEventListener("click", sendOrder);
element("close-dialog").addEventListener("click", () => itemDialog.close());
itemForm.addEventListener("submit", registerItem);
itemForm.addEventListener("change", () => itemForm.elements.qty.setCustomValidity(""));
orderForm.elements.table.value = (params.get("meja") || "").slice(0, 30);

if (isDelivery) {
  element("menu-heading").textContent = "Menu Delivery";
  element("delivery-notice").hidden = false;
}

const checkoutObserver = new IntersectionObserver(([entry]) => {
  document.body.classList.toggle("checkout-in-view", entry.isIntersecting);
});
checkoutObserver.observe(element("checkout"));

if (/^[\w-]{1,64}$/.test(merchantCode)) loadMenu();
else status.textContent = "Minta tautan Self Order toko dari kasir.";
renderCart();

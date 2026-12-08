const merchantStockLoads = new Map();
const merchantStockLoadedAt = new Map();
let merchantStockSchemaMissing = false;

function merchantStockPosCode() {
  const id = sessionStorage.getItem("pos_correction_order_id") || sessionStorage.getItem("pos_pay_unpaid_id");
  const order = id && state.orders.find(item => item.id === id);
  return order ? merchantCodeForOrder(order) : activePosMerchantCode();
}

function stockMerchantCode() {
  if (activeRole() !== "owner") return activePosMerchantCode();
  const selected = sessionStorage.getItem("stock_merchant");
  return merchantByCode(selected)?.active ? selected : DEFAULT_MERCHANT_CODE;
}

function setStockMerchant(code) {
  if (activeRole() !== "owner" || !merchantByCode(code)?.active) return;
  sessionStorage.setItem("stock_merchant", code);
  render();
}

function merchantStockSnapshot(code) {
  return state.merchantStock?.[code];
}

function merchantStockKey(kind, id, variantKey = "") {
  return JSON.stringify([kind, id, variantKey]);
}

function loadMerchantStock(code, { force = false, redraw = false } = {}) {
  const merchantId = merchantByCode(code)?.remoteId;
  if (!supabaseReadable() || !merchantId || merchantStockSchemaMissing) return Promise.resolve(false);
  if (merchantStockLoads.has(code)) return merchantStockLoads.get(code);
  if (!force && Date.now() - (merchantStockLoadedAt.get(code) || 0) < 30000) {
    return Promise.resolve(Boolean(merchantStockSnapshot(code)));
  }
  const request = (async () => {
    try {
      const rows = [];
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabaseClient.from("merchant_stock")
          .select("item_kind,item_id,variant_key,availability,quantity")
          .eq("merchant_id", merchantId)
          .order("item_kind").order("item_id").order("variant_key")
          .range(offset, offset + 999);
        if (error) throw error;
        rows.push(...(data || []));
        if (!data || data.length < 1000) break;
      }
      state.merchantStock ||= {};
      state.merchantStock[code] = Object.fromEntries(rows.map(row =>
        [merchantStockKey(row.item_kind, row.item_id, row.variant_key), row]));
      saveState();
      return true;
    } catch (error) {
      merchantStockSchemaMissing = ["PGRST205", "42P01"].includes(error.code);
      if (!merchantStockSchemaMissing) console.warn("Merchant stock load failed", error);
      return false;
    } finally {
      merchantStockLoads.delete(code);
      merchantStockLoadedAt.set(code, Date.now());
      if (redraw && ((view === "stock" && stockMerchantCode() === code)
        || (view === "pos" && merchantStockPosCode() === code))) renderWhenInteractionIdle();
    }
  })();
  merchantStockLoads.set(code, request);
  return request;
}

function merchantStockProduct(product, code = merchantStockPosCode()) {
  const snapshot = merchantStockSnapshot(code);
  if (!product || !snapshot) return product;
  const entry = snapshot[merchantStockKey("product", product.id)];
  const withStock = (option, row) => ({
    ...option, trackStock: row?.availability === "limited", stock: Number(row?.quantity || 0)
  });
  const soldOutVariants = {};
  const stockOption = (option, key) => {
    const row = snapshot[merchantStockKey("product", product.id, key)];
    if (row?.availability === "sold_out") soldOutVariants[key] = true;
    return withStock(option, row);
  };
  const variantOptions = (product.variantOptions || []).map(option => product.variantMode === "2"
    ? { ...option, children: (option.children || []).map(child => stockOption(child, `${option.name}|||${child.name}`)) }
    : stockOption(option, option.name));
  const soldOut = entry?.availability === "sold_out"
    || (entry?.availability === "limited" && Number(entry.quantity) === 0);
  return { ...withStock(product, entry), soldOut, variantOptions, soldOutVariants };
}

function merchantStockAddon(addon, code = merchantStockPosCode()) {
  const snapshot = merchantStockSnapshot(code);
  if (!addon || !snapshot) return addon;
  return { ...addon, soldOut: snapshot[merchantStockKey("addon", addon.id)]?.availability === "sold_out" };
}

function posStockProducts() {
  const code = merchantStockPosCode();
  return state.products.map(product => merchantStockProduct(product, code));
}

function posStockProduct(id) {
  return merchantStockProduct(state.products.find(product => product.id === id));
}

async function saveMerchantStockEntry(kind, id, variantKey, availability, quantity = 0) {
  const code = stockMerchantCode();
  const merchantId = merchantByCode(code)?.remoteId;
  if (!canAccessView("stock") || !merchantStockSnapshot(code) || !merchantId || !canAttemptSupabaseSync()) {
    toast("Stok merchant perlu tersambung ke Supabase.");
    return false;
  }
  try {
    const { error } = await supabaseClient.rpc("set_merchant_stock", {
      p_merchant_id: merchantId, p_kind: kind, p_item_id: id, p_variant_key: variantKey,
      p_availability: availability, p_quantity: quantity
    });
    if (error) throw error;
    if (merchantStockLoads.has(code)) await merchantStockLoads.get(code);
    await loadMerchantStock(code, { force: true });
    audit("Stok merchant diperbarui", `${code} · ${id} · ${variantKey || availability}`);
    saveState();
    broadcastRealtimeEvent("merchant-stock");
    return true;
  } catch (error) {
    toast(error.message || "Gagal menyimpan stok merchant.");
    return false;
  }
}

function merchantStockSaleItems(items, includeAddons = true) {
  const rows = [];
  for (const item of items) {
    if (item.productId) rows.push({
      kind: "product", item_id: item.productId, variant_key: item.stockVariantKey || cartItemVariantKey(item),
      qty: Number(item.qty || 0)
    });
    if (includeAddons) {
      for (const addon of item.addons || []) {
        if (addon.id) rows.push({ kind: "addon", item_id: addon.id, variant_key: "", qty: Number(addon.qty || 0) });
      }
    }
  }
  return rows.filter(row => row.qty > 0).sort((a, b) =>
    merchantStockKey(a.kind, a.item_id, a.variant_key).localeCompare(merchantStockKey(b.kind, b.item_id, b.variant_key)) || a.qty - b.qty);
}

async function applyMerchantStockOperation(code, number, token, sale = [], returned = [], restoreAll = false) {
  const merchantId = merchantByCode(code)?.remoteId;
  if (!merchantId || !canAttemptSupabaseSync()) throw new Error("Stok merchant memerlukan koneksi internet.");
  const { error } = await supabaseClient.rpc("apply_merchant_stock", {
    p_merchant_id: merchantId, p_operation_id: token, p_order_number: number,
    p_sale: merchantStockSaleItems(sale), p_return: merchantStockSaleItems(returned, false), p_restore_all: restoreAll
  });
  if (error) throw error;
  // Re-read after any earlier in-flight read so the saved balance is authoritative.
  if (merchantStockLoads.has(code)) await merchantStockLoads.get(code);
  await loadMerchantStock(code, { force: true });
  broadcastRealtimeEvent("merchant-stock");
}

function merchantStockCheckoutNumber() {
  if (merchantStockSchemaMissing || !canAttemptSupabaseSync()) return orderNumber();
  const key = "merchant_stock_checkout_" + activePosMerchantCode();
  const stored = sessionStorage.getItem(key);
  if (stored) return stored;
  const number = orderNumber();
  sessionStorage.setItem(key, number);
  return number;
}

const merchantStockOperationsInFlight = new Set();

async function commitMerchantStock(items, orderNumber, source, code, returned = []) {
  const token = limitedStockReservationToken(source);
  if (merchantStockOperationsInFlight.has(token)) return { accepted: false, reason: "pending" };
  merchantStockOperationsInFlight.add(token);
  try {
    await applyMerchantStockOperation(code, orderNumber, token, items, returned.filter(item => item.merchantStockCode === code));
    for (const item of items) {
      item.merchantStockCode = code;
      item.stockTracked = false;
    }
    return { accepted: true, reason: "committed", token };
  } catch (error) {
    console.warn("Merchant stock transaction failed", error);
    await loadMerchantStock(code, { force: true });
    return { accepted: false, reason: "merchant_stock", message: error.message };
  } finally {
    merchantStockOperationsInFlight.delete(token);
  }
}

async function restoreMerchantStockForOrder(order) {
  const code = merchantCodeForOrder(order);
  if (!(order.items || []).some(item => item.merchantStockCode === code)) return;
  await applyMerchantStockOperation(code, order.number, `restore-${order.number}`, [], [], true);
}

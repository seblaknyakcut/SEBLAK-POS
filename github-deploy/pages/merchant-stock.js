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
  if (hasQueuedStock(code) || !supabaseReadable() || !merchantId || merchantStockSchemaMissing) return Promise.resolve(false);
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
      if (hasQueuedStock(code)) return false;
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

function hasQueuedStock(code) {
  return state.merchantStockQueue?.some(op => op.code === code);
}

async function saveMerchantStockEntry(kind, id, variantKey, availability, quantity = 0) {
  const code = stockMerchantCode();
  const snapshot = merchantStockSnapshot(code);
  if (!canAccessView("stock") || !snapshot || !merchantByCode(code)?.remoteId) {
    toast("Sinkronkan stok merchant terlebih dahulu.");
    return false;
  }
  const key = merchantStockKey(kind,id,variantKey);
  const before = snapshot[key];
  const row = {item_kind:kind,item_id:id,variant_key:variantKey,availability,
    quantity:availability === "limited" ? Number(quantity) : 0};
  if (availability === "limited" && (!Number.isSafeInteger(row.quantity) || row.quantity <= 0)) return false;
  (state.merchantStockQueue ||= []).push({code, set:row, before});
  snapshot[key] = row;
  audit("Stok merchant diperbarui", code + " · " + id + " · " + (variantKey || availability));
  saveState();
  if (!canAttemptSupabaseSync()) toast("Stok tersimpan di perangkat. Akan dikirim saat online.");
  else flushMerchantStockQueue();
  return true;
}

async function sendStockEntry(merchantId,{set:row,before}) {
  // Never reapply an absolute quantity blindly after a lost response.
  const {data,error} = await supabaseClient.from("merchant_stock").select("availability,quantity")
    .eq("merchant_id",merchantId).eq("item_kind",row.item_kind).eq("item_id",row.item_id)
    .eq("variant_key",row.variant_key).maybeSingle();
  if (error) throw error;
  const same = other => (data?.availability || "available") === (other?.availability || "available")
    && Number(data?.quantity || 0) === Number(other?.quantity || 0);
  if (same(row)) return;
  if (!same(before)) throw new Error("Stok online berubah. Periksa stok " + row.item_id + ".");
  const result = await supabaseClient.rpc("set_merchant_stock", {
    p_merchant_id:merchantId,p_kind:row.item_kind,p_item_id:row.item_id,p_variant_key:row.variant_key,
    p_availability:row.availability,p_quantity:row.quantity
  });
  if (result.error) throw result.error;
}

let merchantStockFlush;
function flushMerchantStockQueue() {
  if (merchantStockFlush) return merchantStockFlush;
  if (!canAttemptSupabaseSync() || !state.merchantStockQueue?.length) return;
  merchantStockFlush = drainMerchantStock().catch(error => console.warn("Stok masih antre",error.message))
    .finally(() => { merchantStockFlush = null; });
  return merchantStockFlush;
}

async function drainMerchantStock() {
  const queue = state.merchantStockQueue;
  const codes = new Set(queue.map(op => op.code));
  for (const code of codes) {
    const merchantId = merchantByCode(code)?.remoteId;
    if (!merchantId || (activeRole() === "kasir" && code !== activePosMerchantCode())) continue;
    while (canAttemptSupabaseSync() && state.merchantStockQueue === queue) {
      const op = queue.find(item => item.code === code);
      if (!op) break;
      try {
        if (op.set) await sendStockEntry(merchantId,op);
        else {
          const result = await supabaseClient.rpc("apply_merchant_stock",{p_merchant_id:merchantId,...op.payload});
          if (result.error || result.data !== true) throw result.error || new Error("Stok belum dikonfirmasi.");
        }
      } catch (error) {
        op.lastError = error.message || "Koneksi terputus";
        saveState();
        break;
      }
      queue.splice(queue.indexOf(op),1);
      saveState();
    }
    if (!hasQueuedStock(code)) {
      if (merchantStockLoads.has(code)) await merchantStockLoads.get(code);
      await loadMerchantStock(code,{force:true,redraw:true});
      broadcastRealtimeEvent("merchant-stock");
    }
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

function queueMerchantStock(code, number, token, sale, returned, restoreAll = false) {
  const snapshot = merchantStockSnapshot(code);
  if (!snapshot) throw new Error("Sinkronkan stok merchant terlebih dahulu.");
  const payload = {p_operation_id:token,p_order_number:number,p_sale:merchantStockSaleItems(sale),
    p_return:restoreAll ? [] : merchantStockSaleItems(returned,false),p_restore_all:restoreAll};
  const queue = state.merchantStockQueue ||= [];
  if (queue.some(op => op.code === code && op.payload?.p_operation_id === token))
    throw new Error("Transaksi sudah dicatat.");
  const updated = {};
  function apply(row,sign) {
    const key = merchantStockKey(row.kind,row.item_id,row.variant_key);
    const current = updated[key] || snapshot[key];
    if (sign < 0 && (current?.availability === "sold_out" ||
        snapshot[merchantStockKey(row.kind,row.item_id)]?.availability === "sold_out"))
      throw new Error("Produk atau add-on habis di merchant ini.");
    if (current?.availability !== "limited") return;
    const quantity = Number(current.quantity) + sign * row.qty;
    if (quantity < 0) throw new Error("Sisa stok tidak cukup di merchant ini.");
    updated[key] = {...current,quantity};
  }
  for (const row of merchantStockSaleItems(returned,false)) apply(row,1);
  for (const row of payload.p_sale) apply(row,-1);
  Object.assign(snapshot,updated);
  queue.push({code,payload});
  // Persist together with the corresponding order in the caller's saveState().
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
    queueMerchantStock(code, orderNumber, token, items, returned.filter(item => item.merchantStockCode === code));
    for (const item of items) {
      item.merchantStockCode = code;
      item.stockTracked = false;
    }
    return { accepted: true, reason: "committed", token };
  } catch (error) {
    console.warn("Merchant stock transaction failed", error);
    return { accepted: false, reason: "merchant_stock", message: error.message };
  } finally {
    merchantStockOperationsInFlight.delete(token);
  }
}

async function restoreMerchantStockForOrder(order) {
  const code = merchantCodeForOrder(order);
  if (!(order.items || []).some(item => item.merchantStockCode === code)) return;
  queueMerchantStock(code, order.number, `restore-${order.number}`, [], order.items.filter(item => item.merchantStockCode === code), true);
}

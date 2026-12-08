(function () {
  "use strict";

  const TAKEAWAY_MODE = "TAKEAWAY";
  const TAKEAWAY_TYPE = "Take Away";
  const TAKEAWAY_ACTIVE_KEY = "so_takeaway_active_order";
  const TAKEAWAY_STATUS_REFRESH_MS = 20000;
  const soTakeawayProcessingIds = new Set();
  let soTakeawayStatusRefreshLoading = false;
  let soTakeawayStatusRefreshAt = 0;

  function soTakeawayUrlParams() {
    try {
      const search = new URLSearchParams(location.search || "");
      const hashQuery = String(location.hash || "").split("?")[1] || "";
      const hash = hashQuery ? new URLSearchParams(hashQuery) : new URLSearchParams();
      return { search, hash };
    } catch {
      return { search: new URLSearchParams(), hash: new URLSearchParams() };
    }
  }

  function soTakeawayIsMode() {
    const { search, hash } = soTakeawayUrlParams();
    if (typeof window !== "undefined" && window.PIZZAIN_UNIFIED_ORDER === true) {
      return search.get("mode") === "takeaway" && search.get("legacy") === "1";
    }
    const values = [
      search.get("type"),
      search.get("mode"),
      search.get("order_type"),
      search.get("orderType"),
      hash.get("type"),
      hash.get("mode"),
      hash.get("order_type"),
      hash.get("orderType")
    ].map(value => String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, ""));
    const path = String(location.pathname || "").toLowerCase();
    const defaultOrderEntry = /^\/order\/?$/.test(path)
      && !values.some(Boolean)
      && !selfOrderTableCodeFromUrl();
    return values.includes("takeaway") || path.includes("takeaway") || defaultOrderEntry;
  }

  function soTakeawayEscape(value) {
    return typeof escapeHtml === "function"
      ? escapeHtml(value)
      : String(value || "").replace(/[&<>"']/g, char => ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      }[char]));
  }

  function soTakeawayMoney(value) {
    return typeof money === "function" ? money(value) : `Rp${Number(value || 0).toLocaleString("id-ID")}`;
  }

  function soTakeawayWhatsAppNumber(value) {
    const digits = String(value || "").replace(/\D/g, "");
    const phone = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
    return /^[1-9]\d{7,14}$/.test(phone) ? phone : "";
  }

  function soTakeawayDateTime(value) {
    return typeof dateTime === "function" ? dateTime(value) : new Date(value || Date.now()).toLocaleString("id-ID");
  }

  function soTakeawayIsPaid(order) {
    if (typeof orderIsPaid === "function") return orderIsPaid(order);
    return String(order?.paymentStatus || order?.payment_status || "").trim().toLowerCase() === "lunas";
  }

  function soTakeawayIsOrder(order) {
    if (!order) return false;
    if (typeof orderUsesOutletPayment === "function" && orderUsesOutletPayment(order)) return true;
    if (order.orderMode === TAKEAWAY_MODE || order.takeawayNumber) return true;
    if (typeof orderIsCustomerHomeOrder === "function" && orderIsCustomerHomeOrder(order)) return false;
    return order.type === TAKEAWAY_TYPE && String(order.source || "").toLowerCase().includes("self order");
  }

  function soTakeawayNumber(order) {
    if (typeof orderUsesOutletPayment === "function" && orderUsesOutletPayment(order)) return String(order.number || "").trim();
    return String(order?.takeawayNumber || order?.serviceInfo || order?.number || "").trim();
  }

  function soTakeawayIsExpired(order) {
    if (!soTakeawayIsOrder(order)) return false;
    return order.takeawayStatus === "EXPIRED";
  }

  function soTakeawayKitchenAccepted(order) {
    const status = String(order?.status || "").trim();
    return Boolean(
      status === "Sedang Disiapkan"
      || status === "Siap Diambil"
      || status === "Selesai"
      || order?.preparedAt
    );
  }

  function soTakeawayIsCompleted(order) {
    const status = String(order?.status || "").trim();
    return Boolean(status === "Selesai" || order?.completedAt);
  }

  function soTakeawayStatusLabel(order) {
    if (soTakeawayIsExpired(order)) return "Kedaluwarsa";
    if (order?.status === "Dibatalkan") return "Dibatalkan";
    if (soTakeawayIsCompleted(order)) return "Selesai";
    return soTakeawayIsReleasedToKitchen(order) ? "Diproses" : "Baru";
  }

  function soTakeawayIsReleasedToKitchen(order) {
    return Boolean(order?.confirmedAt || order?.confirmed_at || soTakeawayKitchenAccepted(order));
  }

  function soTakeawayCanProcessOrder(order) {
    return !IS_SELF_ORDER_APP && Boolean(activeStaff()) && canAccessView("orders")
      && soTakeawayIsOrder(order) && order.status === "Pesanan Baru"
      && (typeof orderVisibleInPosOrderList !== "function" || orderVisibleInPosOrderList(order))
      && !order.cancelledAt && !soTakeawayIsExpired(order) && !soTakeawayIsReleasedToKitchen(order);
  }

  async function soTakeawayProcessOrder(id) {
    const order = (state.orders || []).find(item => item.id === id);
    if (!soTakeawayCanProcessOrder(order) || soTakeawayProcessingIds.has(id)) return;
    if (!order.items?.length) return toast("Rincian pesanan belum tersedia. Muat ulang pesanan terlebih dahulu.", 4800);
    if (orderHasPendingLocalSync(order)) return toast("Pesanan masih menunggu sinkronisasi. Coba lagi setelah tersinkron.", 4800);
    if (!canAttemptSupabaseSync()) return toast("Periksa koneksi internet sebelum memproses pesanan.", 4800);
    soTakeawayProcessingIds.add(id);
    render();
    let releaseLock;
    try {
      releaseLock = await acquireOrderSyncLock(order);
      await ensureSupabaseProfile();
      const now = new Date().toISOString();
      let query = supabaseClient.from("orders").update({ status: "Sedang Disiapkan", confirmed_at: now, prepared_at: now, updated_at: now });
      query = order.supabaseId ? query.eq("id", order.supabaseId) : query.eq("order_number", order.number);
      const { data, error } = await query.eq("status", "Pesanan Baru")
        .is("cancelled_at", null).is("confirmed_at", null)
        .select("id,status,confirmed_at,prepared_at").maybeSingle();
      if (error) throw error;
      if (!data?.confirmed_at) {
        toast("Pesanan telah berubah di perangkat lain. Muat ulang daftar pesanan.", 4800);
        return;
      }
      const currentOrder = (state.orders || []).find(item => item.id === id) || order;
      currentOrder.status = data.status || "Sedang Disiapkan";
      currentOrder.confirmedAt = data.confirmed_at;
      currentOrder.preparedAt = data.prepared_at || data.confirmed_at;
      currentOrder.updatedAt = now;
      currentOrder.supabaseId = data.id;
      audit("Takeaway diterima kasir", order.number);
      saveState();
      broadcastRealtimeEvent("orders");
      toast("Pesanan sedang diproses. Pembayaran bisa dilakukan nanti.", 3600);
      notifyNativePushForOrder(currentOrder, { eventType: "new_order" })
        .catch(error => console.warn("Takeaway acceptance notification failed", error));
    } catch (error) {
      console.warn("Takeaway acceptance failed", error);
      toast("Pesanan belum berhasil diproses. Periksa koneksi lalu coba lagi.", 4800);
    } finally {
      if (releaseLock) releaseLock();
      soTakeawayProcessingIds.delete(id);
      render();
    }
  }

  async function soTakeawayGenerateNumber() {
    let result;
    try {
      result = await supabaseClient.rpc("allocate_customer_order_number", { p_prefix: "T" });
    } catch {
      result = null;
    }
    if (result?.error || typeof result?.data !== "string" || !/^T\d{3,18}$/.test(result.data)) {
      const failure = new Error("Gagal menyiapkan nomor pesanan Take Away.");
      failure.userMessage = "Belum bisa menyiapkan nomor pesanan. Periksa koneksi lalu coba lagi.";
      throw failure;
    }
    return result.data;
  }

  function soTakeawayActiveOrder() {
    let stored = null;
    try {
      stored = JSON.parse(sessionStorage.getItem(TAKEAWAY_ACTIVE_KEY) || "null");
    } catch {
      sessionStorage.removeItem(TAKEAWAY_ACTIVE_KEY);
    }
    const order = (state.orders || []).find(item => (
      soTakeawayIsOrder(item)
      && !soTakeawayIsPaid(item)
      && item.status !== "Dibatalkan"
      && !soTakeawayIsExpired(item)
      && (
        (stored?.id && item.id === stored.id)
        || (stored?.number && item.number === stored.number)
        || (stored?.takeawayNumber && soTakeawayNumber(item) === stored.takeawayNumber)
      )
    ));
    if (!order) sessionStorage.removeItem(TAKEAWAY_ACTIVE_KEY);
    return order || null;
  }

  function soTakeawaySetActiveOrder(order) {
    sessionStorage.setItem(TAKEAWAY_ACTIVE_KEY, JSON.stringify({
      id: order.id,
      number: order.number,
      takeawayNumber: soTakeawayNumber(order)
    }));
  }

  function soTakeawayMarkSnapshot(order, checkoutTotal = null) {
    const total = checkoutTotal !== null && Number.isFinite(Number(checkoutTotal)) ? Number(checkoutTotal) : orderTotal(order);
    sessionStorage.setItem("self_order_last_order", JSON.stringify({
      id: order?.id || "",
      number: order.number || soTakeawayNumber(order),
      takeawayNumber: soTakeawayNumber(order),
      createdAt: order.createdAt,
      checkoutTotal: total,
      total,
      orderTotal: orderTotal(order),
      paymentMethod: order.paymentMethod || "Bayar di Kasir",
      table: "Takeaway",
      customer: order.customer || "",
      pickupTime: order.pickupTime || "",
      orderMode: TAKEAWAY_MODE,
      status: order.status,
      paymentStatus: order.paymentStatus,
      confirmedAt: order.confirmedAt || null,
      preparedAt: order.preparedAt || null,
      completedAt: order.completedAt || null,
      takeawayStatus: order.takeawayStatus || "WAITING_ACCEPTANCE",
      expiresAt: "",
      items: (order.items || []).map(item => ({
        name: item.name || "Item",
        qty: Number(item.qty || 1),
        variantLabel: item.variantLabel || item.variant,
        addons: item.addons || [],
        note: item.note,
        lineTotal: typeof cartItemTotal === "function" ? cartItemTotal(item) : Number(item.price || 0) * Number(item.qty || 1)
      }))
    }));
  }

  function soTakeawayLastSnapshot() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem("self_order_last_order") || "null");
      return parsed?.orderMode === TAKEAWAY_MODE ? parsed : null;
    } catch {
      return null;
    }
  }

  function soTakeawayFindOrder(snapshot = soTakeawayLastSnapshot()) {
    if (!snapshot) return null;
    const id = String(snapshot.id || "").trim();
    const number = String(snapshot.number || "").trim();
    const takeawayNumber = String(snapshot.takeawayNumber || "").trim();
    return (state.orders || []).find(order => (
      soTakeawayIsOrder(order)
      && (
        (id && order.id === id)
        || (number && order.number === number)
        || (takeawayNumber && soTakeawayNumber(order) === takeawayNumber)
      )
    )) || null;
  }

  let dineInStatusLoading = false;
  let dineInStatusSnapshot = null;

  function dineInStatusLabel(snapshot, liveOrder) {
    const order = snapshot?.number && dineInStatusSnapshot?.number === snapshot.number
      ? dineInStatusSnapshot : liveOrder;
    if (["Dibatalkan", "Batal"].includes(order?.status) || order?.cancelledAt) return "Dibatalkan";
    if (["Selesai", "Siap Diambil"].includes(order?.status) || order?.completedAt) return "Selesai";
    if (soTakeawayIsReleasedToKitchen(order)) return "Diproses";
    return "Menunggu diproses";
  }

  async function refreshDineInStatus() {
    if (document.hidden || soTakeawayIsMode() || window.CustomerOrder?.isMode?.()
      || !(IS_SELF_ORDER_APP || view === "selforder")
      || sessionStorage.getItem("self_order_step") !== "success"
      || typeof selfOrderLastOrderSnapshot !== "function" || !supabaseReadable() || !localDbReady
      || dineInStatusLoading) return;
    const snapshot = selfOrderLastOrderSnapshot();
    if (!snapshot?.number || snapshot.orderMode === TAKEAWAY_MODE || window.FresinGateway?.isArchived?.(snapshot.number)) return;
    dineInStatusLoading = true;
    try {
      const { data, error } = await supabaseClient.from("orders")
        .select("order_number,status,payment_status,confirmed_at,prepared_at,completed_at,cancelled_at")
        .eq("order_number", snapshot.number).eq("type", "Dine In").limit(1).maybeSingle();
      if (error || !data || selfOrderLastOrderSnapshot()?.number !== snapshot.number) return;
      const liveOrder = selfOrderLastLiveOrder();
      const previous = dineInStatusLabel(snapshot, liveOrder);
      dineInStatusSnapshot = {
        number: data.order_number,
        status: data.status,
        paymentStatus: data.payment_status,
        confirmedAt: data.confirmed_at,
        preparedAt: data.prepared_at,
        completedAt: data.completed_at,
        cancelledAt: data.cancelled_at
      };
      window.FresinGateway?.updateOrderStatus?.(dineInStatusSnapshot);
      if (previous !== dineInStatusLabel(snapshot, liveOrder)
        && sessionStorage.getItem("self_order_step") === "success") {
        if (typeof isBlockingInteractionActive === "function" && isBlockingInteractionActive()) {
          deferredRealtimeRender = true;
        } else render();
      }
    } catch (error) {
      console.warn("Dine In status refresh failed", error);
    } finally {
      dineInStatusLoading = false;
    }
  }

  function soTakeawayShouldRefreshStatus() {
    if (document.hidden || !soTakeawayIsMode()) return false;
    if (!(IS_SELF_ORDER_APP || view === "selforder")) return false;
    if (sessionStorage.getItem("self_order_step") !== "success") return false;
    const snapshot = soTakeawayLastSnapshot();
    if (!snapshot || window.FresinGateway?.isArchived?.(snapshot.number)) return false;
    const order = soTakeawayFindOrder(snapshot);
    return !order || (!order.cancelledAt && !["Batal", "Dibatalkan"].includes(order.status) && !soTakeawayIsExpired(order) && !(soTakeawayIsCompleted(order) && soTakeawayIsPaid(order)));
  }

  async function soTakeawayRefreshActiveOrderFromSupabase(options = {}) {
    if (!soTakeawayShouldRefreshStatus()) return false;
    if (typeof supabaseReadable !== "function" || !supabaseReadable() || !localDbReady || soTakeawayStatusRefreshLoading) return false;
    const now = Date.now();
    if (!options.force && now - soTakeawayStatusRefreshAt < TAKEAWAY_STATUS_REFRESH_MS) return false;
    const snapshot = soTakeawayLastSnapshot();
    const number = String(snapshot?.number || snapshot?.takeawayNumber || "").trim();
    if (!number) return false;
    soTakeawayStatusRefreshLoading = true;
    soTakeawayStatusRefreshAt = now;
    try {
      const receipt = window.FresinGateway?.savedOrder?.(number);
      const orderQuery = supabaseClient.from("orders").select("*");
      const { data: orderRows, error: orderError } = await (receipt
        ? orderQuery.eq("order_number", number)
        : orderQuery.or(`order_number.eq.${number},service_info.eq.${number}`))
        .order("updated_at", { ascending: false })
        .limit(1);
      if (orderError) throw orderError;
      const orderRow = (orderRows || [])[0];
      if (!orderRow?.id) return false;
      if (soTakeawayLastSnapshot()?.number !== snapshot.number) return false;
      if (receipt) {
        const liveOrder = normalizeSupabaseLiveOrder(orderRow, [], new Map(), null);
        const current = soTakeawayFindOrder(snapshot);
        if (!current || ["status", "paymentStatus", "confirmedAt", "preparedAt", "completedAt", "cancelledAt", "takeawayStatus"]
          .some(key => liveOrder[key] !== current[key])) {
          mergeSupabaseLiveOrders([liveOrder]);
          render();
        }
        return true;
      }
      const [itemsResult, paymentsResult] = await Promise.all([
        supabaseClient.from("order_items").select("*").eq("order_id", orderRow.id).order("id", { ascending: true }),
        supabaseClient.from("payments").select("*").eq("order_id", orderRow.id).order("paid_at", { ascending: false }).limit(1)
      ]);
      if (itemsResult.error) throw itemsResult.error;
      if (paymentsResult.error) throw paymentsResult.error;
      let addonRows = [];
      const itemIds = (itemsResult.data || []).map(item => item.id).filter(Boolean);
      if (itemIds.length) {
        const { data, error } = await supabaseClient.from("order_item_addons").select("*").in("order_item_id", itemIds);
        if (error) throw error;
        addonRows = data || [];
      }
      const addonsByItemId = addonRows.reduce((map, addon) => {
        const list = map.get(addon.order_item_id) || [];
        list.push({
          id: addon.addon_id || addon.addon_name,
          name: addon.addon_name || "Tambahan",
          qty: Number(addon.qty || 1),
          price: Number(addon.price || 0),
          cost: Number(addon.cost || 0)
        });
        map.set(addon.order_item_id, list);
        return map;
      }, new Map());
      const liveOrder = normalizeSupabaseLiveOrder(
        orderRow,
        itemsResult.data || [],
        addonsByItemId,
        (paymentsResult.data || [])[0] || null
      );
      mergeSupabaseLiveOrders([liveOrder]);
      saveState();
      render();
      return true;
    } catch (error) {
      console.warn("Takeaway status refresh failed", error);
      return false;
    } finally {
      soTakeawayStatusRefreshLoading = false;
    }
  }

  function soTakeawayPaymentIcon({ paid = false, expired = false } = {}) {
    if (expired) return "!";
    if (paid) return "&#10003;";
    return `
      <span class="so-takeaway-wallet-icon" aria-hidden="true">
        <span class="so-takeaway-wallet-body"></span>
        <span class="so-takeaway-wallet-card"></span>
        <span class="so-takeaway-wallet-dot"></span>
      </span>
    `;
  }

  function soTakeawayDetailHtml({ number, customer, total, order, paymentCopy = "" }) {
    const delivery = String(order.customerOrderType || order.orderMode || order.customer_order_type || "").toUpperCase() === "DELIVERY" || order.type === "Delivery";
    const deliveryFee = Math.max(0, Number(order.deliveryFee ?? order.delivery_fee ?? 0) || 0);
    const productTotal = Math.max(0, (Number(total) || 0) - deliveryFee);
    return `
      <div class="self-order-success-detail so-takeaway-detail-card">
        <span><b>Nomor pesanan</b><strong class="so-takeaway-number-inline">${soTakeawayEscape(number)}</strong></span>
        <span><b>Nama pemesan</b><strong class="so-takeaway-customer-copy">${customer ? soTakeawayEscape(customer) : "-"}</strong></span>
        ${delivery ? `<span><b>Nominal pesanan</b><strong class="so-takeaway-detail-copy">${soTakeawayMoney(productTotal)}</strong></span><span><b>Nominal ongkir</b><strong class="so-takeaway-detail-copy">${soTakeawayMoney(deliveryFee)}</strong></span>` : ""}
        ${order.pickupTime ? `<span><b>Jam pengambilan</b><strong class="so-takeaway-pickup-copy">${soTakeawayEscape(order.pickupTime === "Secepatnya" ? "Sekarang" : order.pickupTime)}</strong></span>` : ""}
        <span class="so-takeaway-total-row"><b>Total pembayaran</b><strong>${soTakeawayMoney(total)}</strong></span>
        <span><b>Pembayaran</b><strong class="so-takeaway-payment-copy">${paymentCopy ? soTakeawayEscape(paymentCopy) : soTakeawayIsPaid(order) ? "Lunas" : "Nanti di kasir"}</strong></span>
      </div>
    `;
  }

  function soTakeawayStartNewOrder(event) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    sessionStorage.removeItem(TAKEAWAY_ACTIVE_KEY);
    sessionStorage.removeItem("self_order_last_order");
    sessionStorage.removeItem("so_takeaway_pickup_time");
    sessionStorage.removeItem("self_order_checkout_note");
    sessionStorage.removeItem("self_order_payment");
    if (window.FresinGateway?.restart) return window.FresinGateway.restart();
    sessionStorage.setItem("self_order_step", "menu");
    if (typeof pushSelfOrderHistory === "function") pushSelfOrderHistory("menu");
    selfOrderCart = [];
    saveSelfOrderCart();
    render();
    window.setTimeout(() => window.scrollTo?.({ top: 0, behavior: "smooth" }), 0);
  }

  function soTakeawayHandleNewOrderClick(event) {
    const button = event.target?.closest?.("[data-so-takeaway-new-order]");
    if (!button) return;
    soTakeawayStartNewOrder(event);
  }

  function soTakeawayResultHero({ title, note, tone = "waiting", inlineNote = false }) {
    const cancelled = tone === "cancelled";
    const statusChip = note ? `<div class="so-takeaway-status-highlight is-${soTakeawayEscape(tone)}" role="status" aria-live="polite"><span class="so-takeaway-status-chip">${soTakeawayEscape(note)}</span></div>` : "";
    return `<header class="so-takeaway-result-hero is-${soTakeawayEscape(tone)}">
      <span class="so-takeaway-result-spark" aria-hidden="true">✦</span>
      <div class="so-takeaway-result-heading">
        ${cancelled ? `<div class="so-takeaway-success-icon icon-asik is-cancelled" aria-hidden="true"><svg viewBox="0 0 96 96" fill="none"><circle cx="44" cy="45" r="36" fill="#fff1d8"/><path d="M12 44a33 33 0 0 1 47-30" stroke="#d9b16c" stroke-width="1.5" stroke-dasharray="3 5" stroke-linecap="round"/><path d="M28 21h29l12 12v39H28V21Z" fill="#fffaf0" stroke="#a5773c" stroke-width="2" stroke-linejoin="round"/><path d="M57 21v12h12" fill="#efd5a6"/><path d="M36 42h21M36 50h16M36 58h9" stroke="#bd9256" stroke-width="2.5" stroke-linecap="round"/><circle cx="67" cy="68" r="17" fill="#fbe8df" stroke="#b87b62" stroke-width="2"/><path d="m61 62 12 12m0-12L61 74" stroke="#ae654d" stroke-width="3" stroke-linecap="round"/></svg></div>` : `<div class="success-icon so-takeaway-success-icon icon-asik" aria-hidden="true">
          <svg viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="45" cy="46" r="37" fill="#fff1d8"/>
            <path d="M12 45a34 34 0 0 1 50-30" stroke="#d9b16c" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="3 5"/>
            <path d="M29 21h29l11 11v40H29V21Z" fill="#fffaf0" stroke="#a5773c" stroke-width="2" stroke-linejoin="round"/>
            <path d="M58 21v12h11" fill="#efd5a6"/>
            <path d="M58 21v12h11M37 42h20M37 49h16M37 56h10" stroke="#bd9256" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M29 72v-8h26" stroke="#a5773c" stroke-width="2" stroke-linecap="round"/>
            <circle cx="67" cy="68" r="17" fill="#e9f2df" stroke="#718e4d" stroke-width="2"/>
            <path d="m59 68 5 5 10-11" stroke="#4f7c41" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M77 17v7m-3.5-3.5h7" stroke="#e5bc73" stroke-width="2" stroke-linecap="round"/>
          </svg>
        </div>`}
        <div><span class="so-takeaway-result-eyebrow">Pizzain App</span><h2>${soTakeawayEscape(title)}</h2>${inlineNote ? statusChip : ""}</div>
      </div>
      ${inlineNote ? "" : statusChip}
    </header>`;
  }

  function soTakeawaySuccessActions(againAction) {
    const takeaway = againAction === "window.SOTakeaway.newOrder(event)";
    return `<div class="fresin-order-success-actions">
      <button class="self-order-secondary fresin-view-receipt" type="button" onclick="window.FresinGateway ? window.FresinGateway.showOrders() : window.SOTakeaway.openReceipt()">Lihat Pesanan</button>
      <button class="self-order-primary ${takeaway ? "so-takeaway-new-order-btn" : ""}" ${takeaway ? 'data-so-takeaway-new-order="1"' : ""} type="button" onclick="${soTakeawayEscape(againAction)}">Pesan Lagi</button>
    </div>`;
  }

  function soTakeawayReceiptOrder() {
    if (window.CustomerOrder?.isMode?.()) return window.CustomerOrder.currentOrder?.() || null;
    if (soTakeawayIsMode()) return soTakeawayActiveOrder() || soTakeawayFindOrder() || soTakeawayLastSnapshot();
    return (typeof selfOrderLastLiveOrder === "function" ? selfOrderLastLiveOrder() : null)
      || (typeof selfOrderLastOrderSnapshot === "function" ? selfOrderLastOrderSnapshot() : null);
  }

  function soTakeawayOpenReceipt() {
    if (!soTakeawayReceiptOrder()) return toast("Pesanan belum tersedia.");
    sessionStorage.setItem("self_order_step", "receipt");
    pushSelfOrderHistory("receipt");
    render();
    window.scrollTo?.({ top: 0, behavior: "smooth" });
  }

  function soTakeawayCloseReceipt() {
    sessionStorage.setItem("self_order_step", "success");
    if (typeof history !== "undefined") history.replaceState({ ...(history.state || {}), selfOrderStep: "success" }, "", location.href);
    render();
    window.scrollTo?.({ top: 0, behavior: "smooth" });
  }

  function soTakeawayRenderReceiptPage() {
    const order = soTakeawayReceiptOrder();
    if (!order) return `<main class="self-order-main fresin-receipt-page"><p>Pesanan belum tersedia.</p><button class="self-order-secondary" type="button" onclick="window.SOTakeaway.closeReceipt()">Kembali</button></main>`;
    const saved = window.FresinGateway?.savedOrder?.(order.number);
    if (saved) return soTakeawayRenderReceipt({
      ...saved,
      customer: order.customer,
      items: saved.items.map((item, index) => ({ ...item, note: order.items?.[index]?.note })),
      paymentStatus: order.paymentStatus || saved.paymentStatus
    }, false, true);
    return soTakeawayRenderReceipt(order);
  }

  function soTakeawayRenderReceipt(order, archived = false, saved = archived) {
    const items = order.items || [];
    const lineTotal = item => item.lineTotal ?? (typeof cartItemTotal === "function" ? cartItemTotal(item)
      : Number(item.qty || 0) * Number(item.price || 0)
        + (item.addons || []).reduce((sum, addon) => sum + Number(addon.price || 0) * Number(addon.qty || 0), 0));
    const subtotal = Number(order.subtotal ?? items.reduce((sum, item) => sum + lineTotal(item), 0));
    const discount = Number(order.discount || 0);
    const fee = Number(order.deliveryFee ?? order.delivery_fee ?? 0);
    const tax = Number(order.tax ?? order.tax_amount ?? 0);
    const service = Number(order.serviceFee ?? order.service_fee ?? 0);
    const total = saved ? order.total : Math.max(0, Number(order.grandTotal ?? order.total ?? 0), subtotal - discount + fee + tax + service);
    const delivery = order.type === "Delivery" || order.customerOrderType === "DELIVERY";
    // Courier settlement with the outlet does not confirm the customer's COD payment.
    const payment = soTakeawayIsPaid(order) && !(delivery && order.paymentProvider === "courier_cash") ? "Lunas" : "Belum Lunas";
    const store = state.settings?.selfOrderAppName || state.settings?.receiptStoreName || "Pizzain";
    const logo = productPhotoSource(state.settings?.receiptLogoDataUrl)
      || productPhotoSource(state.settings?.selfOrderProfileImageDataUrl);
    const logoImage = mediaImageTag(logo, "Logo usaha", "fresin-receipt-logo", 320, "eager");
    const emblem = `${logoImage}<span class="media-fallback-token"${logoImage ? " hidden" : ""}>${soTakeawayEscape(store.charAt(0))}</span>`;
    const rawNumber = String(order.number || "-").trim();
    const number = /^ORD-\d{8}-[A-Z0-9]+$/i.test(rawNumber)
      ? (typeof displayOrderNumber === "function" ? displayOrderNumber(rawNumber) : rawNumber.replace(/^ORD-\d{8}-/i, "#"))
      : rawNumber;
    const created = Date.parse(order.createdAt || "");
    return `<main class="self-order-main fresin-receipt-page">
      <article class="fresin-customer-receipt" aria-label="Rincian pesanan ${soTakeawayEscape(number)}">
        <header class="fresin-receipt-brand"><span class="fresin-receipt-emblem${logoImage ? " has-logo" : ""}">${emblem}</span><strong>${soTakeawayEscape(store)}</strong></header>
        <div class="fresin-receipt-meta"><strong>${soTakeawayEscape(number)}</strong><span>${soTakeawayEscape(delivery ? "Delivery" : order.type || "Takeaway")}</span>
          ${archived && order.finalStatus ? `<span>${soTakeawayEscape(order.finalStatus)}</span>` : ""}
          ${order.customer ? `<span>${soTakeawayEscape(order.customer)}</span>` : ""}
          ${Number.isFinite(created) ? `<span>${soTakeawayEscape(soTakeawayDateTime(order.createdAt))}</span>` : ""}
        </div>
        <div class="fresin-receipt-items">
          ${items.map(item => {
            const variant = String(item.variantLabel || item.variant || "").trim();
            return `<div class="fresin-receipt-item">
              <strong class="fresin-receipt-qty">${Number(item.qty || 0)}x</strong>
              <div><strong>${soTakeawayEscape(item.name || "Produk")}</strong>
                ${variant && !/^(regular|reguler)$/i.test(variant) ? `<small>${soTakeawayEscape(variant)}</small>` : ""}
                ${(item.addons || []).map(addon => {
                  const crust = addon.crust || (typeof addonSelectionType === "function" && addonSelectionType(addon) === "crust");
                  const name = String((saved ? addon.name : selfOrderAddonDisplayName(addon)) || "Tambahan");
                  const label = crust && !/\bcrust\b/i.test(name) ? `${name} Crust` : name;
                  return `<small>${Number(addon.qty || 1)}x ${soTakeawayEscape(label)}</small>`;
                }).join("")}
                ${item.note ? `<small>${soTakeawayEscape(item.note)}</small>` : ""}
              </div><b>${soTakeawayMoney(lineTotal(item))}</b>
            </div>`;
          }).join("") || '<p class="fresin-receipt-empty">Rincian item sedang dimuat. Kembali ke status untuk memperbarui pesanan.</p>'}
        </div>
        <div class="fresin-receipt-totals">
          ${discount ? `<span><b>Diskon</b><strong>− ${soTakeawayMoney(discount)}</strong></span>` : ""}
          ${fee ? `<span><b>Ongkir</b><strong>${soTakeawayMoney(fee)}</strong></span>` : ""}
          ${tax ? `<span><b>Pajak</b><strong>${soTakeawayMoney(tax)}</strong></span>` : ""}
          ${service ? `<span><b>Biaya layanan</b><strong>${soTakeawayMoney(service)}</strong></span>` : ""}
          <span class="fresin-receipt-grand"><b>Total</b><strong>${soTakeawayMoney(total)}</strong></span>
        </div>
        <div class="fresin-receipt-payment"><span>Pembayaran</span><strong>${soTakeawayEscape(payment)}</strong></div>
        <footer class="fresin-receipt-footer"><p>Terima kasih sudah memesan.</p></footer>
      </article>
      <button class="self-order-secondary fresin-receipt-back" type="button" onclick="${archived ? "history.back()" : "window.SOTakeaway.closeReceipt()"}">${archived ? "Kembali ke Pesanan Saya" : "Kembali ke status pesanan"}</button>
      ${!archived && window.CustomerOrder?.isMode?.() ? window.CustomerOrder.renderSupport() : ""}
    </main>`;
  }

  function soTakeawayStatusBar({ paid = false, expired = false, accepted = false, processing = false, completed = false } = {}) {
    const steps = expired
      ? [
        ["expired", "Kedaluwarsa", "Waktu pembayaran sudah habis.", true, "!"],
        ["payment", "Pembayaran", "Silakan buat pesanan baru.", false, "2"],
        ["process", "Proses", "Pesanan belum diproses.", false, "3"]
      ]
      : [
        ["accept", "Pesanan masuk", "Pesanan menunggu diproses.", true, "&#10003;"],
        ["process", "Diproses", "Pesanan sedang disiapkan.", accepted || processing || completed, processing || completed ? "&#10003;" : "2"],
        ["done", "Selesai", completed ? "Pesanan sudah selesai." : "Tunggu sampai pesanan siap diambil.", completed, completed ? "&#10003;" : "3"]
      ];
    return `
      <div class="so-takeaway-statusbar ${paid ? "is-paid" : ""} ${processing ? "is-processing" : ""} ${completed ? "is-completed" : ""} ${expired ? "is-expired" : ""}" aria-label="Status pesanan">
        ${steps.map(([id, label, description, active, icon]) => `
          <span class="${active ? "active" : ""}" data-step="${soTakeawayEscape(id)}">
            <i aria-hidden="true">${icon}</i>
            <b>${soTakeawayEscape(label)}</b>
            <small>${soTakeawayEscape(description)}</small>
          </span>
        `).join("")}
      </div>
    `;
  }

  function soTakeawayExpireWaitingOrders() {
    // Retained for existing callers; unpaid Take Away orders no longer expire automatically.
    return false;
  }

  function soTakeawayPrimeMode() {
    if (!soTakeawayIsMode()) return;
    sessionStorage.removeItem("self_order_table");
  }

  function soTakeawaySetPickupTiming(timing) {
    if (timing === "scheduled") {
      const outletTime = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).format(new Date());
      sessionStorage.setItem("so_takeaway_pickup_time", outletTime);
    } else sessionStorage.removeItem("so_takeaway_pickup_time");
    render();
    document.getElementById(timing === "scheduled" ? "soTakeawayPickupScheduled" : "soTakeawayPickupNow")?.focus();
  }

  function soTakeawaySavePickupTime() {
    const parts = ["Hour", "Minute"].map(part => {
      const input = document.getElementById(`soTakeawayPickup${part}`);
      const value = input?.value || "";
      const count = part === "Hour" ? 24 : 60;
      input?.closest(".so-takeaway-clock-column")?.querySelectorAll("[data-pickup-offset]").forEach(button => {
        button.textContent = soTakeawayPickupAdjacent(value, count, Number(button.dataset.pickupOffset));
      });
      return value ? value.padStart(2, "0") : "";
    });
    sessionStorage.setItem("so_takeaway_pickup_time", parts.join(":"));
  }

  function soTakeawayPickupAdjacent(value, count, offset) {
    const current = Math.min(count - 1, Math.max(0, Number(value)));
    return String((current + offset + count) % count).padStart(2, "0");
  }

  function soTakeawayStepPickupTime(part, offset) {
    const input = document.getElementById(`soTakeawayPickup${part}`);
    const count = part === "Hour" ? 24 : 60;
    const current = input.value === "" ? (offset > 0 ? -1 : 0)
      : Math.min(count - 1, Math.max(0, Number(input.value)));
    input.value = soTakeawayPickupAdjacent(current < 0 ? count - 1 : current, count, offset);
    soTakeawaySavePickupTime();
  }

  function soTakeawayStartPickupSwipe(event) {
    if (!event.isPrimary || event.button !== 0) return;
    const input = event.currentTarget;
    input.dataset.swipeStart = String(event.clientY);
    input.setPointerCapture(event.pointerId);
  }

  function soTakeawayEndPickupSwipe(event, part) {
    const input = event.currentTarget;
    const start = input.dataset.swipeStart;
    delete input.dataset.swipeStart;
    if (start === undefined) return;
    const distance = Number(start) - event.clientY;
    if (Math.abs(distance) < 12) return;
    soTakeawayStepPickupTime(part, Math.sign(distance) * Math.max(1, Math.round(Math.abs(distance) / 24)));
  }

  function soTakeawayRenderPayment() {
    sessionStorage.setItem("self_order_payment", "cash");
    const activeOrder = soTakeawayActiveOrder();
    const customer = sessionStorage.getItem("self_order_customer") || "";
    const phone = sessionStorage.getItem("so_takeaway_customer_phone") || "";
    const note = sessionStorage.getItem("self_order_checkout_note") || "";
    const pickupTime = sessionStorage.getItem("so_takeaway_pickup_time");
    const [pickupHour, pickupMinute] = (pickupTime || "").split(":");
    const submitLabel = selfOrderSubmitting
      ? `<span class="self-order-btn-spinner" aria-hidden="true"></span><span>Mengirim pesanan</span>`
      : "Buat Pesanan";
    const checkoutUi = typeof window !== "undefined" ? window.FresinGateway : null;
    return `
      <main class="self-order-main payment so-takeaway-payment ${checkoutUi?.checkoutItems ? "fresin-unified-checkout" : ""}">
        ${checkoutUi?.checkoutItems ? "" : `<div class="self-order-section-head">
          <div><span>Takeaway</span><h3>Total ${soTakeawayMoney(selfOrderSubtotal())}</h3></div>
        </div>`}
        ${activeOrder ? `
          <section class="so-takeaway-active-card">
            <div class="so-takeaway-active-copy">
              <span>Pesanan aktif</span>
              <strong>${soTakeawayEscape(soTakeawayNumber(activeOrder))}</strong>
            </div>
            <button class="so-takeaway-active-link" type="button" onclick="SOTakeaway.showActiveOrder()">Lihat pesanan</button>
          </section>
        ` : ""}
        <section class="self-order-payment-shell">
          <div class="self-order-checkout">
            ${checkoutUi?.checkoutServiceHeader?.() || ""}
            <label class="self-order-customer-field">
              <span class="self-order-field-label">Nama Pemesan</span>
              <input id="selfOrderCustomer" value="${soTakeawayEscape(customer)}" placeholder="Nama pemesan" required aria-required="true" aria-describedby="selfOrderCustomerError" oninput="sessionStorage.setItem('self_order_customer', this.value); selfOrderClearCustomerError(this)" />
              <small id="selfOrderCustomerError" class="self-order-customer-error" role="alert" hidden>Nama wajib diisi.</small>
            </label>
            <label class="wide">
              <span class="self-order-field-label">Nomor WhatsApp Aktif</span>
              <input id="soTakeawayCustomerPhone" type="tel" autocomplete="tel" value="${soTakeawayEscape(phone)}" placeholder="Nomor WhatsApp Aktif" required oninput="sessionStorage.setItem('so_takeaway_customer_phone', this.value)" />
            </label>
            <section class="wide so-takeaway-pickup-picker" aria-labelledby="soTakeawayPickupTitle">
              <h3 id="soTakeawayPickupTitle">Jam pengambilan</h3>
              <div class="so-takeaway-pickup-choices">
                <button id="soTakeawayPickupNow" type="button" aria-pressed="${pickupTime === null}" onclick="if (this.getAttribute('aria-pressed') === 'false') SOTakeaway.setPickupTiming('now')">Segera</button>
                <button id="soTakeawayPickupScheduled" type="button" aria-pressed="${pickupTime !== null}" onclick="if (this.getAttribute('aria-pressed') === 'false') SOTakeaway.setPickupTiming('scheduled')">Pilih jam</button>
              </div>
              ${pickupTime !== null ? `<div class="so-takeaway-pickup-clock">
                ${[["Hour", "Jam", 23, pickupHour], ["Minute", "Menit", 59, pickupMinute]].map(([part, label, max, value]) => `
                  <div class="so-takeaway-clock-column">
                    ${[-2, -1, 0, 1, 2].map(offset => offset ? `
                      <button class="so-takeaway-clock-option" type="button" data-pickup-offset="${offset}"
                        aria-label="${offset > 0 ? "Tambah" : "Kurangi"} ${label.toLowerCase()} ${Math.abs(offset)}"
                        onclick="SOTakeaway.stepPickupTime('${part}', ${offset})">${soTakeawayPickupAdjacent(value, max + 1, offset)}</button>
                    ` : `<input id="soTakeawayPickup${part}" type="number" inputmode="numeric" min="0" max="${max}" step="1" aria-label="${label}" placeholder="--" value="${soTakeawayEscape(value || "")}" oninput="SOTakeaway.savePickupTime()" onpointerdown="SOTakeaway.startPickupSwipe(event)" onpointerup="SOTakeaway.endPickupSwipe(event, '${part}')" onpointercancel="delete this.dataset.swipeStart" />`).join("")}
                  </div>
                `).join('<span aria-hidden="true">:</span>')}
                <small class="so-takeaway-clock-zone">WIB</small>
              </div>` : ""}
            </section>
            <label class="wide"><span class="self-order-field-label">Catatan</span><textarea id="selfOrderCheckoutNote" placeholder="Catatan pesanan (opsional)" rows="2" oninput="sessionStorage.setItem('self_order_checkout_note', this.value)">${soTakeawayEscape(note)}</textarea></label>
          </div>
        </section>
        ${checkoutUi?.checkoutItems ? checkoutUi.checkoutItems() + checkoutUi.checkoutTotals() : typeof renderSelfOrderUpsellCard === "function" ? renderSelfOrderUpsellCard("payment") : ""}
        <button class="self-order-primary self-order-finish" type="button" onclick="selfOrderCreateOrder()" ${selfOrderSubmitting ? `disabled aria-busy="true"` : ""}>${submitLabel}</button>
        ${selfOrderSubmitError ? `<p class="self-order-submit-error" role="alert">${soTakeawayEscape(selfOrderSubmitError)}</p>` : ""}
      </main>
    `;
  }

  function soTakeawayRenderSuccess() {
    const snapshot = soTakeawayLastSnapshot();
    if (!snapshot) return null;
    const liveOrder = soTakeawayFindOrder(snapshot);
    const order = liveOrder || snapshot;
    const paid = soTakeawayIsPaid(order) || String(order.status || snapshot.status || "") === "PAID";
    const expired = soTakeawayIsExpired(order) || String(order.status || snapshot.status || "") === "EXPIRED";
    const processing = soTakeawayIsReleasedToKitchen(order);
    const completed = soTakeawayIsCompleted(order);
    const accepted = soTakeawayIsReleasedToKitchen(order);
    const cancelled = order.status === "Dibatalkan" || Boolean(order.cancelledAt);
    const number = String(soTakeawayNumber(order) || snapshot.takeawayNumber || snapshot.number || "-").trim();
    const customer = String(order.customer || snapshot.customer || "").trim();
    const total = liveOrder ? orderTotal(liveOrder) : Number(snapshot.checkoutTotal ?? snapshot.total ?? 0);
    const title = expired
      ? "Pesanan telah kedaluwarsa"
      : cancelled ? "Pesanan dibatalkan" : "Pesanan berhasil dibuat";
    const note = expired
      ? "Silakan buat pesanan baru jika masih ingin melakukan pemesanan."
      : cancelled ? (order.cancelReason || "Pesanan ini telah dibatalkan.")
        : completed ? "Pesanan sudah selesai dan siap diambil."
        : processing ? "Pesanan sedang disiapkan oleh dapur."
        : "Menunggu kasir menerima pesanan anda.";
    const statusTone = expired || cancelled ? "cancelled" : completed ? "completed" : processing ? "processing" : "waiting";
    return `
      <main class="self-order-main success so-takeaway-success">
        <section class="self-order-success-card so-takeaway-status-card ${paid ? "is-paid" : "is-pending"} ${expired ? "is-expired" : ""}">
          ${soTakeawayResultHero({ title, note, tone: statusTone })}
          ${soTakeawayDetailHtml({ number, customer, total, order })}
          ${cancelled ? "" : soTakeawayStatusBar({ paid, expired, accepted, processing, completed })}
          ${soTakeawaySuccessActions("window.SOTakeaway.newOrder(event)")}
        </section>
      </main>
    `;
  }

  async function soTakeawayCreateOrder() {
    if (selfOrderSubmitting) return;
    if (!state.cashSession.open) return toast("Kas belum dibuka. Minta bantuan staff.");
    if (!selfOrderCart.length) return toast("Keranjang masih kosong.");

    const existingActiveOrder = soTakeawayActiveOrder();
    if (existingActiveOrder) {
      soTakeawayMarkSnapshot(existingActiveOrder);
      sessionStorage.setItem("self_order_step", "success");
      pushSelfOrderHistory("success");
      render();
      return;
    }

    if (await window.FresinOnlineHours?.check() === false) return;
    if (selfOrderSubmitting) return;
    selfOrderSubmitError = "";
    const customerInput = document.getElementById("selfOrderCustomer");
    const customer = String(customerInput?.value || sessionStorage.getItem("self_order_customer") || "").trim();
    if (!customer) return selfOrderShowCustomerError(customerInput);
    const phoneInput = document.getElementById("soTakeawayCustomerPhone");
    const customerPhone = soTakeawayWhatsAppNumber(phoneInput?.value || sessionStorage.getItem("so_takeaway_customer_phone"));
    if (!customerPhone) {
      selfOrderSubmitError = "Isi nomor WhatsApp yang valid.";
      render();
      document.getElementById("soTakeawayCustomerPhone")?.focus();
      return;
    }
    const pickupTime = sessionStorage.getItem("so_takeaway_pickup_time") ?? "Secepatnya";
    if (pickupTime !== "Secepatnya" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(pickupTime)) {
      selfOrderSubmitError = "Pilih jam pengambilan yang valid.";
      render();
      document.getElementById("soTakeawayPickupHour")?.focus();
      return;
    }
    if (!canAttemptSupabaseSync()) {
      selfOrderSubmitError = "Self Order Takeaway membutuhkan koneksi internet. Periksa koneksi lalu coba lagi.";
      render();
      return;
    }

    let renderedCompletion = false;
    selfOrderSubmitting = true;
    selfOrderSubmitStartedAt = Date.now();
    try {
      sessionStorage.setItem("self_order_payment", "cash");
      render();
      await new Promise(resolve => window.setTimeout(resolve, 0));
      const subtotal = selfOrderSubtotal();
      const checkoutTotal = subtotal;
      const note = String(document.getElementById("selfOrderCheckoutNote")?.value || sessionStorage.getItem("self_order_checkout_note") || "").trim();
      const orderCreatedAt = await getSupabaseServerTimeIso();
      const takeawayNumber = await soTakeawayGenerateNumber();
      const publicOrderToken = Array.from(window.crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, "0")).join("");
      const orderItems = tagOrderBatchItems(selfOrderCart.map(item => ({ ...item })), 1, note, orderCreatedAt);
      const order = {
        id: uid(),
        number: takeawayNumber,
        source: "Self Order",
        type: "Take Away",
        orderMode: TAKEAWAY_MODE,
        takeawayNumber,
        publicOrderToken,
        takeawayStatus: "WAITING_ACCEPTANCE",
        takeawayExpiresAt: "",
        customer,
        customerPhone,
        pickupTime,
        serviceInfo: takeawayNumber,
        note,
        status: "Pesanan Baru",
        paymentStatus: "Belum dibayar",
        paymentMethod: "Bayar di Kasir",
        receivedAmount: 0,
        changeAmount: 0,
        printReceipt: false,
        items: orderItems,
        subtotal,
        discount: 0,
        tax: 0,
        serviceFee: 0,
        deliveryFee: 0,
        grandTotal: subtotal,
        createdAt: orderCreatedAt,
        updatedAt: orderCreatedAt,
        confirmedAt: null,
        preparedAt: null,
        readyAt: null,
        completedAt: null,
        cancelledAt: null,
        preparedItems: {}
      };
      const stockValidation = validateLimitedStockItems(orderItems);
      if (!stockValidation.ok) {
        selfOrderSubmitError = limitedStockMessage(stockValidation.product, stockValidation.variantKey, stockValidation.available);
        return;
      }
      const stockCommit = await commitLimitedStockReservations(orderItems, order.number, "Self Order");
      if (!stockCommit.accepted) {
        const failedProduct = stockCommit.product || stockValidation.product;
        selfOrderSubmitError = limitedStockFailureMessage(failedProduct, stockCommit.variantKey || "", stockCommit);
        return;
      }
      order.limitedStockCommitToken = stockCommit.token || "";
      state.orders.unshift(order);
      saveState();
      const synced = await submitSelfOrderConfirmed(order);
      if (!synced) {
        if (stockCommit.token) await restoreLimitedStockCommit(order.number, "submit_failed");
        state.orders = state.orders.filter(item => item.id !== order.id);
        state.syncQueue = (state.syncQueue || []).filter(item => item.orderId !== orderSyncQueueId(order));
        saveState();
        selfOrderSubmitError = "Gagal mengirim pesanan, cek koneksi anda lalu coba lagi";
        return;
      }
      audit("Self order takeaway dibuat", `${order.number} ${order.customer} ${soTakeawayMoney(orderTotal(order))}`);
      selfOrderCart = [];
      saveSelfOrderCart();
      sessionStorage.removeItem("self_order_customer");
      sessionStorage.removeItem("so_takeaway_customer_phone");
      sessionStorage.removeItem("so_takeaway_pickup_time");
      sessionStorage.removeItem("self_order_checkout_note");
      soTakeawaySetActiveOrder(order);
      soTakeawayMarkSnapshot(order, checkoutTotal);
      window.FresinGateway?.rememberOrder?.(order, "takeaway", checkoutTotal);
      sessionStorage.setItem("self_order_step", "success");
      pushSelfOrderHistory("success");
      saveState();
      rotateLimitedStockReservationToken("Self Order");
      await loadMasterDataFromSupabase({ reason: "so-takeaway-submit", force: true, silent: true });
      broadcastRealtimeEvent("orders");
      broadcastRealtimeEvent("products");
      render();
      renderedCompletion = true;
    } catch (error) {
      console.error("Self order takeaway submit failed", error);
      selfOrderSubmitError = error?.userMessage || "Gagal mengirim pesanan, cek koneksi anda lalu coba lagi";
    } finally {
      selfOrderSubmitting = false;
      selfOrderSubmitStartedAt = 0;
      if (!renderedCompletion) render();
    }
  }

  function soTakeawayIsDelivery(order) {
    return String(order?.customerOrderType || order?.orderMode || order?.customer_order_type || "").toUpperCase() === "DELIVERY"
      || String(order?.type || "").toLowerCase() === "delivery";
  }

  function soTakeawayServiceLabel(order) {
    if (soTakeawayIsDelivery(order)) return "Delivery";
    const mode = String(order?.customerOrderType || order?.orderMode || order?.customer_order_type || "").toUpperCase();
    const online = ["PICKUP_PREORDER", "TAKEAWAY"].includes(mode)
      || String(order?.source || "").trim().toLowerCase().includes("self order")
      || [order?.serviceInfo, order?.service_info].includes("Takeaway-Rumah");
    return online ? "Takeaway Online" : "Takeaway";
  }

  function soTakeawayDeliveryStatusLabel(order) {
    const status = order.customerOrderStatus || order.customer_order_status || "";
    if (status === "CANCELLED" || order.status === "Dibatalkan") return "Dibatalkan";
    if (status === "COMPLETED") return "Selesai diantar";
    if (status === "DELIVERING") return "Sedang diantar";
    if (status === "PICKED_UP") return "Diambil kurir";
    if (status === "READY_FOR_PICKUP" || ["Siap Diambil", "Selesai"].includes(order.status)) return "Siap diambil kurir";
    if (status === "PREPARING" || order.status === "Sedang Disiapkan") return "Diproses dapur";
    return "Baru";
  }

  function soTakeawayPosDeliveryNote(note) {
    const text = String(note || "").trim();
    return text.split(/\s*(?:Kurir membayar harga produk di outlet|Pin lokasi\s*:|Patokan alamat\s*:|Jam pengambilan\s*:|Koordinat\s*:|Alamat (?:penerima|pengantaran)\s*:)/i)[0].trim();
  }

  function soTakeawayWhatsAppContact(order) {
    const service = order.serviceInfo || order.service_info || "";
    const source = String(order.source || "").trim().toLowerCase();
    const mode = String(order.customerOrderType || order.orderMode || order.customer_order_type || "").trim().toUpperCase();
    const onlinePickup = mode === "PICKUP_PREORDER" || service === "Takeaway-Rumah"
      || (source === "self order" && order.type === TAKEAWAY_TYPE);
    const rawPhone = String(order.customerPhone || order.customer_phone || "").trim();
    const phone = soTakeawayWhatsAppNumber(rawPhone);
    if (!onlinePickup || soTakeawayIsDelivery(order) || !phone) return {};

    const chatUrl = `https://wa.me/${phone}`;
    const canConfirm = order.status === "Pesanan Baru" && !order.confirmedAt && !order.confirmed_at
      && !order.cancelledAt && !order.cancelled_at && !soTakeawayIsExpired(order);
    const icon = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 11.7a8.5 8.5 0 0 1-12.6 7.5L3.5 20.5l1.3-4.3a8.5 8.5 0 1 1 15.7-4.5Z"/><path d="M9.1 8.1c-1 .1-1.4 1.1-.9 2.3 1 2.4 3 4.1 5.1 4.8 1.4.4 2.3-.1 2.4-1.2l-2.1-1.2-.8.8c-1.4-.6-2.4-1.5-3-2.8l.7-.8-1.4-1.9Z"/></svg>`;
    let confirmation = "";
    if (canConfirm) {
      const message = [
        `Halo Kak ${customerDisplayName(order.customer) || ""}, saya dari Pizzain.`,
        "",
        `Konfirmasi pesanan Take Away ${order.number || soTakeawayNumber(order)}:`,
        ...(order.items || []).map(item => `- ${orderItemInlineLabel(item)}${item.variantLabel ? ` (${item.variantLabel})` : ""}`),
        `Total: ${soTakeawayMoney(orderTotal(order))}`,
        ...(order.pickupTime ? [`Jam pengambilan: ${order.pickupTime}`] : []),
        "",
        "Apakah rincian pesanan ini sudah benar, Kak?"
      ].join("\n");
      confirmation = `<a class="btn green so-takeaway-whatsapp-confirm" href="${chatUrl}?text=${encodeURIComponent(message)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${icon} Konfirmasi</a>`;
    }
    const chat = !canConfirm && soTakeawayIsReleasedToKitchen(order)
      ? `<a class="btn so-takeaway-whatsapp-chat" href="${chatUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()" aria-label="Chat WhatsApp pelanggan" title="Chat WhatsApp">
      ${icon} Chat
    </a>` : "";
    return {
      phoneChip: `<span class="so-takeaway-whatsapp-number" aria-label="Nomor WhatsApp ${soTakeawayEscape(rawPhone)}">${soTakeawayEscape(rawPhone)}</span>`,
      actions: confirmation + chat
    };
  }

  function soTakeawayOrderCard(order, options = {}) {
    const qty = (order.items || []).reduce((sum, item) => sum + Number(item.qty || 0), 0);
    const expanded = sessionStorage.getItem(`orders_expanded_${order.id}`) === "1";
    const delivery = soTakeawayIsDelivery(order);
    const statusLabel = delivery ? soTakeawayDeliveryStatusLabel(order) : soTakeawayStatusLabel(order);
    const effectiveStatus = typeof orderWorkStatus === "function" ? orderWorkStatus(order) : order.status;
    const cardStatus = ["Dibatalkan", "Kedaluwarsa"].includes(statusLabel) ? "is-cancelled"
      : statusLabel === "Selesai" || effectiveStatus === "Selesai" ? "is-done"
      : effectiveStatus === "Sedang Disiapkan" ? "is-process"
      : order.status === "Pesanan Baru" ? "is-new" : "";
    const serviceLabel = soTakeawayServiceLabel(order);
    const contact = soTakeawayWhatsAppContact(order);
    const header = `<span class="so-takeaway-type-chip">${serviceLabel}</span><strong class="so-takeaway-order-number">${soTakeawayEscape(customerDisplayName(order.customer) || "-")}</strong>`;
    const cardNote = soTakeawayPosDeliveryNote(order.note);
    const pickupNote = !delivery && order.pickupTime
      ? `<p class="orders-item-group-note so-takeaway-pickup-note"><b>Jam pengambilan:</b> ${soTakeawayEscape(order.pickupTime)}</p>` : "";
    const searchAttributes = Object.prototype.hasOwnProperty.call(options, "searchQuery")
      ? `data-order-search="${soTakeawayEscape(orderSearchText(order))}" ${orderMatchesSearch(order, options.searchQuery) ? "" : "hidden"}` : "";
    const processing = soTakeawayProcessingIds.has(order.id);
    const processAction = !delivery && soTakeawayCanProcessOrder(order)
      ? `<button class="btn so-takeaway-process-btn" type="button" ${processing ? 'disabled aria-busy="true"' : ""} onclick="event.preventDefault(); event.stopPropagation(); SOTakeaway.processOrder('${order.id}')">${processing ? "Memproses..." : "Proses Pesanan"}</button>` : "";
    const paid = soTakeawayIsPaid(order);
    const released = soTakeawayIsReleasedToKitchen(order);
    const active = order.status !== "Dibatalkan" && !soTakeawayIsExpired(order);
    const workAction = active && !processAction && (delivery || released)
      && typeof orderWorkAction === "function" ? orderWorkAction(order) : "";
    const canPay = !paid && active && (delivery || released);
    const deliveryStatus = order.customerOrderStatus || order.customer_order_status || "";
    const kitchenStarted = delivery
      ? soTakeawayKitchenAccepted(order) || ["PREPARING", "READY_FOR_PICKUP", "PICKED_UP", "DELIVERING", "COMPLETED"].includes(deliveryStatus)
      : released;
    const canPrintKitchen = active && cardStatus !== "is-cancelled" && kitchenStarted && (order.items || order.cart || []).length;
    const customerReceiptAction = paid
      ? `<button class="btn" type="button" onclick="event.preventDefault(); event.stopPropagation(); this.closest('details')?.removeAttribute('open'); printOrderCardReceipt(${soTakeawayEscape(JSON.stringify(order.id))})">Struk Pelanggan</button>` : "";
    const printAction = paid || canPrintKitchen ? `
      <details class="orders-print-dropdown" onclick="event.stopPropagation()">
        <summary class="btn green orders-print-receipt-btn">Print Struk</summary>
        <div class="orders-print-options">
          ${canPrintKitchen ? kitchenPrintButtons(order.id, "orders-kitchen-print-btn") : ""}
          ${customerReceiptAction}
        </div>
      </details>` : "";
    const deleteAction = typeof canDeleteOrderCard === "function" && canDeleteOrderCard(order)
      ? `<button class="btn red" type="button" onclick="event.preventDefault(); event.stopPropagation(); openDeleteOrderDialog('${order.id}')">Hapus</button>`
      : "";
    if (options.compactUnpaid && !expanded) {
      return `
        <article class="orders-card unpaid-compact-card so-takeaway-card" ${searchAttributes} onclick="toggleOrderItems('${order.id}', true)">
          <div class="unpaid-compact-head">
            <div class="so-takeaway-order-heading">${header}</div>
            <b>${soTakeawayMoney(orderTotal(order))}</b>
          </div>
          <div class="unpaid-compact-meta">
            <span>${soTakeawayEscape(soTakeawayNumber(order))}</span>
            ${contact.phoneChip || ""}
            <span class="so-takeaway-badge">${soTakeawayEscape(statusLabel)}</span>
          </div>
          ${pickupNote}
          ${cardNote ? `<p class="orders-item-group-note"><b>Catatan:</b> ${soTakeawayEscape(cardNote)}</p>` : ""}
          ${contact.actions ? `<div class="orders-card-actions">${contact.actions}</div>` : ""}
          ${processAction || workAction}
          ${canPay ? `<button class="btn green so-takeaway-pay-btn" type="button" onclick="event.preventDefault(); event.stopPropagation(); payUnpaidOrder('${order.id}')">Bayar</button>` : ""}
          ${printAction ? `<div class="orders-card-actions">${printAction}</div>` : ""}
          ${deleteAction}
        </article>
      `;
    }
    const groups = groupedOrderItems(order);
    const firstOrderNote = soTakeawayPosDeliveryNote(orderGroupNote(order, groups.find(group => group.batch === 1)));
    const itemPreview = groups.map(group => {
      const groupNote = group.batch === 1 ? "" : soTakeawayPosDeliveryNote(orderGroupNote(order, group));
      return `
        <div class="orders-item-group">
          ${groups.length > 1 ? `<small>${soTakeawayEscape(group.label)}</small>` : ""}
          ${groupNote ? `<p class="orders-item-group-note"><b>Catatan:</b> ${soTakeawayEscape(groupNote)}</p>` : ""}
          ${group.items.map(item => `
            <div class="orders-item-line">
              <span><b>${soTakeawayEscape(orderItemInlineLabel(item))}</b>${orderItemNoteHtml(item, "orders-item-note")}</span>
              <strong>${soTakeawayMoney(cartItemTotal(item))}</strong>
            </div>
          `).join("")}
        </div>
      `;
    }).join("");
    const actions = [
      contact.actions,
      processAction || workAction,
      canPay
        ? `<button class="btn green" type="button" onclick="event.preventDefault(); event.stopPropagation(); payUnpaidOrder('${order.id}')">Bayar</button>`
        : "",
      printAction,
      typeof canCancelOrder === "function" && canCancelOrder(order)
        ? `<button class="btn red" type="button" onclick="event.preventDefault(); event.stopPropagation(); openCancelOrderDialog('${order.id}', ${options.returnToUnpaid ? "true" : "false"})">Batalkan</button>` : "",
      deleteAction
    ].filter(Boolean).join("");
    return `
      <article class="orders-card unpaid-detail-card so-takeaway-card ${cardStatus} ${expanded ? "is-expanded" : ""}" ${searchAttributes} ${options.returnToUnpaid ? `onclick="toggleOrderItems('${order.id}', true)"` : ""}>
        <div class="orders-card-head">
          <div class="so-takeaway-card-identity">
            <div class="order-title-row so-takeaway-order-heading">${orderSequenceBadge(options.sequenceNumber)}${header}</div>
          </div>
          <span class="orders-status-pill ready">${soTakeawayEscape(statusLabel)}</span>
        </div>
        <div class="so-takeaway-order-meta-line">
          <span class="so-takeaway-order-time">${soTakeawayDateTime(order.createdAt)}</span>
          <div class="orders-card-meta">
            <span>${soTakeawayEscape(soTakeawayNumber(order))}</span>
            ${contact.phoneChip || ""}
            <span>${soTakeawayIsPaid(order) ? "Lunas" : "Belum dibayar"}</span>
          </div>
        </div>
        ${pickupNote}
        ${firstOrderNote ? `<p class="orders-item-group-note"><b>Catatan:</b> ${soTakeawayEscape(firstOrderNote)}</p>` : ""}
        <div class="orders-card-items">${itemPreview || `<span class="muted">Belum ada rincian item.</span>`}</div>
        <div class="orders-card-total"><span>${qty} barang</span><strong>${soTakeawayMoney(orderTotal(order))}</strong></div>
        ${actions ? `<div class="orders-card-actions">${actions}</div>` : ""}
      </article>
    `;
  }

  function soTakeawayInstall() {
    soTakeawayPrimeMode();

    const baseRenderSelfOrderTopbar = renderSelfOrderTopbar;
    renderSelfOrderTopbar = function () {
      if (!soTakeawayIsMode()) return baseRenderSelfOrderTopbar();
      const appName = state.settings.selfOrderAppName || state.settings.receiptStoreName || "Kasirin Cafe";
      const outletName = state.settings.selfOrderOutletName || state.outlet || "Outlet Utama";
      const profileImage = String(state.settings.selfOrderProfileImageDataUrl || state.settings.receiptLogoDataUrl || "").trim();
      return `
        <header class="self-order-topbar so-takeaway-topbar">
          <button type="button" class="self-order-icon-btn ${profileImage ? "has-photo" : ""}" onclick="selfOrderShowMenu()" aria-label="Menu">
            ${profileImage ? mediaImageTag(profileImage, "Foto profil self order", "", 240) : navIcon("selforder")}
          </button>
          <div>
            <strong>${soTakeawayEscape(appName)}</strong>
            <span>${soTakeawayEscape(outletName)}</span>
          </div>
          <button type="button" class="fresin-gateway-support-button" onclick="FresinGateway.showSupport()">Kontak Support</button>
        </header>
      `;
    };

    const baseRenderSelfOrderPayment = renderSelfOrderPayment;
    renderSelfOrderPayment = function () {
      return soTakeawayIsMode() ? soTakeawayRenderPayment() : baseRenderSelfOrderPayment();
    };

    const baseRenderSelfOrderSuccess = renderSelfOrderSuccess;
    renderSelfOrderSuccess = function () {
      const takeawaySuccess = soTakeawayRenderSuccess();
      return takeawaySuccess || baseRenderSelfOrderSuccess();
    };

    const baseSelfOrderShowPayment = selfOrderShowPayment;
    selfOrderShowPayment = async function () {
      if (!soTakeawayIsMode()) return baseSelfOrderShowPayment();
      if (!selfOrderCart.length) return toast("Keranjang masih kosong.");
      const stockReady = await ensureLimitedStockCartReservations(selfOrderCart, "Self Order");
      if (!stockReady.ok) {
        return toast(limitedStockFailureMessage(stockReady.product, stockReady.variantKey, stockReady));
      }
      sessionStorage.setItem("self_order_step", "payment");
      pushSelfOrderHistory("payment");
      render();
    };

    const baseSelfOrderCreateOrder = selfOrderCreateOrder;
    selfOrderCreateOrder = async function () {
      return soTakeawayIsMode() ? soTakeawayCreateOrder() : baseSelfOrderCreateOrder();
    };

    const baseOpenHeldOrders = openHeldOrders;
    openHeldOrders = function (options = {}) {
      if (soTakeawayExpireWaitingOrders()) render();
      return baseOpenHeldOrders(options);
    };

    const baseUnpaidOrders = unpaidOrders;
    unpaidOrders = function () {
      soTakeawayExpireWaitingOrders();
      return baseUnpaidOrders().filter(order => !soTakeawayIsOrder(order) || !soTakeawayIsExpired(order));
    };

    const baseOrderCenterCard = orderCenterCard;
    orderCenterCard = function (order, options = {}) {
      if (soTakeawayIsOrder(order)) return soTakeawayOrderCard(order, options);
      const contact = soTakeawayWhatsAppContact(order);
      return baseOrderCenterCard(order, { ...options, contact });
    };

    const basePayUnpaidOrder = payUnpaidOrder;
    payUnpaidOrder = function (id) {
      const order = state.orders.find(item => item.id === id);
      if (typeof orderUsesOutletPayment === "function" && orderUsesOutletPayment(order)) return basePayUnpaidOrder(id);
      if (!soTakeawayIsOrder(order)) return basePayUnpaidOrder(id);
      cart = (order.items || []).map(item => ({ ...item }));
      clearPosDraft();
      sessionStorage.setItem("pos_pay_unpaid_id", id);
      sessionStorage.setItem("pos_order_type", TAKEAWAY_TYPE);
      sessionStorage.setItem("pos_customer_name", order.customer || "");
      sessionStorage.setItem("pos_service_info", soTakeawayNumber(order));
      sessionStorage.setItem("pos_order_note", order.note || "");
      sessionStorage.setItem("pos_cart_step", "payment");
      sessionStorage.setItem("pos_mobile_view", "cart");
      sessionStorage.setItem("so_takeaway_paying_id", id);
      closeModal({ skipHistory: true });
      view = "pos";
      setAppHash("pos", { replace: true });
      render();
    };

    if (typeof renderKitchen === "function") {
      const baseRenderKitchen = renderKitchen;
      renderKitchen = function () {
        soTakeawayExpireWaitingOrders();
        return baseRenderKitchen();
      };
    }

    if (typeof kitchenOrderIsVisible === "function") {
      const baseKitchenOrderIsVisible = kitchenOrderIsVisible;
      kitchenOrderIsVisible = function (order, filter, visibleStatuses) {
        if (soTakeawayIsOrder(order) && !soTakeawayIsReleasedToKitchen(order) && !order.cancelledAt && order.status !== "Dibatalkan") return false;
        return baseKitchenOrderIsVisible(order, filter, visibleStatuses);
      };
    }

    if (typeof kitchenOrderHasSequence === "function") {
      const baseKitchenOrderHasSequence = kitchenOrderHasSequence;
      kitchenOrderHasSequence = function (order) {
        if (soTakeawayIsOrder(order) && !soTakeawayIsReleasedToKitchen(order)) return false;
        return baseKitchenOrderHasSequence(order);
      };
    }

    const baseOrderDisplayTitle = orderDisplayTitle;
    orderDisplayTitle = function (order) {
      if (!soTakeawayIsOrder(order)) return baseOrderDisplayTitle(order);
      const number = soTakeawayNumber(order);
      const customer = customerDisplayName(order?.customer);
      if (soTakeawayIsDelivery(order)) return `Delivery · ${customer || number}`;
      return customer ? `TAKEAWAY · ${number} - ${customer}` : `TAKEAWAY · ${number}`;
    };

    const baseCompactOrderStatus = compactOrderStatus;
    compactOrderStatus = function (status) {
      if (status === "Menunggu Pembayaran") return { label: "Menunggu Bayar", className: "ready" };
      return baseCompactOrderStatus(status);
    };

    const baseOrderPushNotificationCategories = orderPushNotificationCategories;
    orderPushNotificationCategories = function (order = {}) {
      if (soTakeawayIsOrder(order) && !soTakeawayIsReleasedToKitchen(order)
        && !(typeof orderNeedsCashierConfirmation === "function" && orderNeedsCashierConfirmation(order))) return [];
      return baseOrderPushNotificationCategories(order);
    };

    const baseNotifyNativePushForOrder = notifyNativePushForOrder;
    notifyNativePushForOrder = async function (order, options = {}) {
      if (soTakeawayIsOrder(order) && !soTakeawayIsReleasedToKitchen(order)
        && !(typeof orderNeedsCashierConfirmation === "function" && orderNeedsCashierConfirmation(order))) return false;
      return baseNotifyNativePushForOrder(order, options);
    };

    if (typeof detectNewIncomingOrders === "function") {
      const baseDetectNewIncomingOrders = detectNewIncomingOrders;
      detectNewIncomingOrders = function (orders = [], previousKeys = orderNotificationKnownKeys) {
        return baseDetectNewIncomingOrders(orders, previousKeys)
          .filter(order => view !== "kitchen" || !soTakeawayIsOrder(order) || soTakeawayIsReleasedToKitchen(order)
            || (typeof orderNeedsCashierConfirmation === "function" && orderNeedsCashierConfirmation(order)));
      };
    }

    window.SOTakeaway = {
      isMode: soTakeawayIsMode,
      isOrder: soTakeawayIsOrder,
      processOrder: soTakeawayProcessOrder,
      setPickupTiming: soTakeawaySetPickupTiming,
      savePickupTime: soTakeawaySavePickupTime,
      stepPickupTime: soTakeawayStepPickupTime,
      startPickupSwipe: soTakeawayStartPickupSwipe,
      endPickupSwipe: soTakeawayEndPickupSwipe,
      canFinishAfterAcceptance: order => soTakeawayIsOrder(order) && !soTakeawayIsDelivery(order)
        && !soTakeawayIsExpired(order) && soTakeawayIsReleasedToKitchen(order),
      renderDetails: soTakeawayDetailHtml,
      renderHero: soTakeawayResultHero,
      renderSuccessActions: soTakeawaySuccessActions,
      renderReceipt: soTakeawayRenderReceipt,
      renderReceiptPage: soTakeawayRenderReceiptPage,
      renderSavedReceipt: order => soTakeawayRenderReceipt(order, true),
      openReceipt: soTakeawayOpenReceipt,
      closeReceipt: soTakeawayCloseReceipt,
      renderProgress: soTakeawayStatusBar,
      dineInStatusLabel,
      showActiveOrder() {
        const order = soTakeawayActiveOrder();
        if (!order) return toast("Tidak ada pesanan Takeaway aktif.");
        soTakeawayMarkSnapshot(order);
        sessionStorage.setItem("self_order_step", "success");
        pushSelfOrderHistory("success");
        render();
      },
      newOrder: soTakeawayStartNewOrder,
      expireWaitingOrders: soTakeawayExpireWaitingOrders
    };

    if (!window.__soTakeawayNewOrderClickBound) {
      document.addEventListener("click", soTakeawayHandleNewOrderClick);
      window.__soTakeawayNewOrderClickBound = true;
    }

    if (soTakeawayIsMode() && (IS_SELF_ORDER_APP || view === "selforder")) {
      window.setTimeout(() => render(), 0);
    }

    if (!window.__soTakeawayStatusRefreshTimer) {
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) {
          soTakeawayRefreshActiveOrderFromSupabase({ force: true });
          refreshDineInStatus();
        }
      });
      window.__soTakeawayStatusRefreshTimer = window.setInterval(() => {
        soTakeawayRefreshActiveOrderFromSupabase();
        refreshDineInStatus();
      }, TAKEAWAY_STATUS_REFRESH_MS);
      window.setTimeout(() => {
        soTakeawayRefreshActiveOrderFromSupabase({ force: true });
        refreshDineInStatus();
      }, 1200);
    }
  }

  if (typeof renderSelfOrderTopbar === "function") {
    soTakeawayInstall();
  } else {
    window.addEventListener("load", soTakeawayInstall, { once: true });
  }
}());

(function () {
  "use strict";

  const HOME_ACTIVE_KEY = "customer_home_active_orders";
  const HOME_CHECKOUT_KEY = "customer_home_checkout";
  const HOME_PAYMENT_PROVIDER = "duitku";
  const HOME_STATUS_REFRESH_MS = 15000;
  const HOME_DRIVER_SEARCH_DURATION_MS = 5 * 60 * 1000;
  const HOME_MAPLIBRE_ASSETS = [
    {
      id: "cdnjs",
      css: "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.12.0/maplibre-gl.css",
      js: "https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/5.12.0/maplibre-gl.js"
    },
    {
      id: "unpkg",
      css: "https://unpkg.com/maplibre-gl@5.12.0/dist/maplibre-gl.css",
      js: "https://unpkg.com/maplibre-gl@5.12.0/dist/maplibre-gl.js"
    }
  ];
  // Temporary QRIS integration test gate. Remove after Duitku QRIS is live.
  const HOME_TEMP_DUMMY_PAYMENT_MARKER = "TEST DRIVER";
  const HOME_CONFIG = {
    defaultDeliveryFee: 10000,
    storeLatitude: 5.3792658,
    storeLongitude: 95.9585395,
    baseDeliveryRadiusKm: 4,
    baseDeliveryFee: 10000,
    extraDeliveryFeePerKm: 2500,
    mapInitialZoom: 16,
    driverWhatsapp: "6281234567890",
    driverName: "Andi"
  };
  let homeStatusRefreshLoading = false;
  let homeStatusRefreshAt = 0;
  let homeStatusNeedsRefresh = true;
  let homeStatusRefreshFailed = false;
  let homeStatusRefreshRevision = 0;
  let homeCheckoutErrors = {};
  let homeCheckoutValidationAttempted = false;
  let homeSupportVisible = false;
  let homeAutoLocationRequested = false;
  let homeDriverSearchTickTimer = null;
  const homePaymentRequests = new Set();
  const HOME_ROUTE_CACHE_KEY = "pizzain_delivery_route_v1";
  let homeRouteRequest = null;
  let homeRouteSnapshot = null;

  function homeParams() {
    try {
      const search = new URLSearchParams(location.search || "");
      const hashQuery = String(location.hash || "").split("?")[1] || "";
      return { search, hash: hashQuery ? new URLSearchParams(hashQuery) : new URLSearchParams() };
    } catch {
      return { search: new URLSearchParams(), hash: new URLSearchParams() };
    }
  }

  function homeIsMode() {
    if (window.KASIRIN_DELIVERY_APP === true) return true;
    const path = String(location.pathname || "").toLowerCase();
    const { search, hash } = homeParams();
    const modeValues = [search.get("mode"), search.get("type"), hash.get("mode"), hash.get("type")]
      .map(value => String(value || "").toLowerCase().replace(/[\s_-]+/g, ""));
    if (window.PIZZAIN_UNIFIED_ORDER === true) {
      const legacyTakeaway = search.get("mode") === "takeaway" && search.get("legacy") === "1";
      return !legacyTakeaway && !modeValues.includes("dinein") && !selfOrderTableCodeFromUrl();
    }
    return path === "/delivery/" || path === "/delivery" || path.startsWith("/delivery/status/")
      || path === "/order/" || path === "/order" || path.startsWith("/order/status/")
      || modeValues.includes("homeorder") || modeValues.includes("delivery");
  }

  function homeStatusTokenFromPath() {
    const match = String(location.pathname || "").match(/\/(?:delivery|order)\/status\/([^/?#]+)/i);
    return match ? decodeURIComponent(match[1]) : "";
  }

  function homeEscape(value) {
    return typeof escapeHtml === "function"
      ? escapeHtml(value)
      : String(value || "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
  }

  function homeMoney(value) {
    return typeof money === "function" ? money(value) : `Rp${Number(value || 0).toLocaleString("id-ID")}`;
  }

  function homeSupportContact() {
    const settings = state.settings || {};
    return {
      storeName: String(settings.selfOrderAppName || settings.receiptStoreName || state.outlet || "Kasirin Cafe").trim(),
      email: String(window.CUSTOMER_ORDER_SUPPORT_EMAIL || settings.customerSupportEmail || settings.supportEmail || settings.receiptEmail || "").trim(),
      phone: String(window.CUSTOMER_ORDER_SUPPORT_PHONE || settings.customerSupportPhone || settings.supportPhone || settings.receiptPhone || "").trim(),
      address: String(window.CUSTOMER_ORDER_SUPPORT_ADDRESS || settings.customerSupportAddress || settings.supportAddress || settings.receiptAddress || "").trim(),
      mapsUrl: String(window.CUSTOMER_ORDER_SUPPORT_MAPS_URL || settings.customerSupportMapsUrl || settings.supportMapsUrl || "").trim()
    };
  }

  function homeSupportEmailHref(email) {
    const value = String(email || "").trim();
    return value ? `mailto:${value}` : "";
  }

  function homeSupportWhatsappHref(phone) {
    const digits = String(phone || "").replace(/\D/g, "");
    if (!digits) return "";
    const normalized = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
    return `https://wa.me/${normalized}`;
  }

  function homeRenderSupportItem(kind, label, value, href = "") {
    const content = `
      <span>${homeEscape(label)}</span>
      <strong>${homeEscape(value || `${label} belum diatur`)}</strong>
    `;
    return href
      ? `<a class="customer-home-support-item ${homeEscape(kind)}" href="${homeEscape(href)}" ${kind === "address" || kind === "whatsapp" ? 'target="_blank" rel="noopener"' : ""}>${content}</a>`
      : `<div class="customer-home-support-item ${homeEscape(kind)} is-muted">${content}</div>`;
  }

  function homeRenderSupportContact({ visible = homeSupportVisible } = {}) {
    const contact = homeSupportContact();
    const profileImage = String(state.settings?.selfOrderProfileImageDataUrl || state.settings?.receiptLogoDataUrl || "").trim();
    const logo = profileImage ? mediaImageTag(profileImage, "Logo kontak support", "", 120) : navIcon("selforder");
    return `
      <section id="customerHomeSupport" class="customer-home-support" tabindex="-1" aria-label="Kontak support" ${visible ? "" : "hidden"} onkeydown="if(event.key==='Escape'){CustomerOrder.hideSupport();event.stopPropagation();}">
        <div class="customer-home-support-head">
          <span class="customer-home-support-logo ${profileImage ? "has-photo" : ""}" aria-hidden="true">${logo}</span>
          <div class="customer-home-support-copy">
            <strong>Kontak Support</strong>
            <p>Hubungi kami jika ada kendala.</p>
          </div>
          <button class="customer-home-support-close" type="button" aria-label="Tutup kontak support" onclick="CustomerOrder.hideSupport()">×</button>
        </div>
        <div class="customer-home-support-grid">
          ${homeRenderSupportItem("email", "Email", contact.email, homeSupportEmailHref(contact.email))}
          ${homeRenderSupportItem("whatsapp", "WhatsApp", contact.phone, homeSupportWhatsappHref(contact.phone))}
          ${homeRenderSupportItem("address", "Alamat", contact.address, contact.mapsUrl)}
        </div>
      </section>
    `;
  }

  function homeAppendSupportContact(markup) {
    const content = String(markup || "");
    if (content.includes('id="customerHomeSupport"')) return content;
    if (!content.includes("</main>")) return `${content}${homeRenderSupportContact()}`;
    return content.replace(/<\/main>\s*$/, `${homeRenderSupportContact()}</main>`);
  }

  function homeScrollToSupport() {
    homeSupportVisible = true;
    const scroll = () => {
      const section = document.getElementById("customerHomeSupport");
      if (!section) return false;
      section.hidden = false;
      section.scrollIntoView({ behavior: "smooth", block: "start" });
      section.focus?.({ preventScroll: true });
      return true;
    };
    if (scroll()) return;
    sessionStorage.setItem("self_order_step", "menu");
    render();
    window.setTimeout(scroll, 80);
  }

  function homeHideSupport() {
    homeSupportVisible = false;
    const gateway = document.getElementById("fresinGatewaySupport");
    if (gateway && !gateway.hidden && window.FresinGateway?.hideSupport) return window.FresinGateway.hideSupport();
    const section = document.getElementById("customerHomeSupport");
    if (section) section.hidden = true;
    document.querySelector(".customer-home-support-chip")?.focus({ preventScroll: true });
  }

  function homeOrderTotal(order) {
    const explicitTotal = Number(order?.grandTotal ?? order?.grand_total ?? 0);
    const subtotal = Number(order?.subtotal || 0);
    const discount = Number(order?.discount || 0);
    const tax = Number(order?.tax ?? order?.tax_amount ?? 0);
    const serviceFee = Number(order?.serviceFee ?? order?.service_fee ?? 0);
    const componentTotal = subtotal - discount + tax + serviceFee + homeDeliveryFee(order);
    return Math.max(0, explicitTotal, componentTotal);
  }

  function homeDeliveryFee(order) {
    return Number(order?.deliveryFee ?? order?.delivery_fee ?? 0) || 0;
  }

  function homeOrderSubtotal(order) {
    const subtotal = Number(order?.subtotal ?? 0);
    if (Number.isFinite(subtotal) && subtotal > 0) return subtotal;
    return Math.max(0, homeOrderTotal(order) - homeDeliveryFee(order));
  }

  function homeIsPaid(order) {
    if (typeof orderIsPaid === "function") return orderIsPaid(order);
    return String(order?.paymentStatus || "").toLowerCase() === "lunas";
  }

  function homeIsOrder(order) {
    return Boolean(order) && ["PICKUP_PREORDER", "DELIVERY"].includes(order.customerOrderType || order.orderMode);
  }

  function homeIsPayLaterOrder(order) {
    return homeIsOrder(order) && ["cash_at_outlet", "courier_cash"].includes(String(order?.paymentProvider || order?.payment_provider || "").toLowerCase());
  }

  function homeKitchenBlocked(order) {
    if (!homeIsOrder(order)) return false;
    if (homeIsPayLaterOrder(order)) return !order.confirmedAt
      && !["Sedang Disiapkan", "Siap Diambil", "Selesai"].includes(order.status);
    return !homeIsPaid(order) || ["SCHEDULED", "SEARCHING_DRIVER", "NO_DRIVER_AVAILABLE"].includes(homeCustomerStatus(order));
  }

  function homeCartHasItems() {
    return Array.isArray(selfOrderCart) && selfOrderCart.length > 0;
  }

  function homeShowEmptyCartNotice() {
    toast("Keranjang masih kosong.");
    return false;
  }

  function homePreventEmptyCartAccess(showToast = false) {
    if (!homeIsMode() || selfOrderStep() !== "cart" || homeCartHasItems()) return false;
    sessionStorage.setItem("self_order_step", "menu");
    sessionStorage.removeItem("self_order_product_id");
    if (showToast) homeShowEmptyCartNotice();
    homeReplaceSelfOrderHistoryStep("menu");
    return true;
  }

  function homeOrderKind(order) {
    return order?.customerOrderType || order?.orderMode || "";
  }

  const HOME_DELIVERY_PAYMENT_READY_STATUSES = ["DRIVER_ASSIGNED", "PREPARING", "READY_FOR_PICKUP", "PICKED_UP", "DELIVERING", "COMPLETED"];

  function homeDeliveryCanPay(order) {
    return HOME_DELIVERY_PAYMENT_READY_STATUSES.includes(homeCustomerStatus(order));
  }

  function homeStartDriverSearchSession(order, nowMs = Date.now()) {
    if (!order) return order;
    const startedAt = new Date(nowMs).toISOString();
    order.customerOrderStatus = "SEARCHING_DRIVER";
    order.driverSearchStartedAt = startedAt;
    order.driverSearchExpiresAt = new Date(nowMs + HOME_DRIVER_SEARCH_DURATION_MS).toISOString();
    order.driverSearchExpiredAt = "";
    order.driverId = "";
    order.driverName = "";
    order.driverWhatsapp = "";
    order.updatedAt = startedAt;
    return order;
  }

  function homeDriverSearchTimestamp(value) {
    const time = Date.parse(value || "");
    return Number.isFinite(time) ? time : 0;
  }

  function homeDriverSearchRemainingMs(order) {
    return Math.max(0, homeDriverSearchTimestamp(order?.driverSearchExpiresAt) - Date.now());
  }

  function homeDriverSearchTimeLabel(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function homeDriverSearchProgress(order) {
    const started = homeDriverSearchTimestamp(order?.driverSearchStartedAt);
    const expires = homeDriverSearchTimestamp(order?.driverSearchExpiresAt);
    if (!started || !expires || expires <= started) return 0;
    const elapsed = Math.min(Math.max(0, Date.now() - started), expires - started);
    return Math.round((elapsed / (expires - started)) * 100);
  }

  function homeQueueDriverSearchSync(order) {
    if (!order) return;
    window.setTimeout(async () => {
      if (homeIsPayLaterOrder(order)) {
        // Search updates must never replace a courier assignment made on another device.
        try {
          const { data, error } = await supabaseClient.from("orders")
            .update({ customer_order_status: order.customerOrderStatus, updated_at: order.updatedAt })
            .eq("id", order.supabaseId)
            .in("customer_order_status", ["SEARCHING_DRIVER", "NO_DRIVER_AVAILABLE"])
            .or("driver_id.is.null,driver_id.eq.")
            .select("id").maybeSingle();
          if (error || !data?.id) await homeRefreshActiveOrderFromSupabase({ force: true });
          else broadcastRealtimeEvent("orders");
        } catch (error) {
          console.warn("Driver search status sync failed", error);
        }
        return;
      }
      await syncOrderToSupabase(order, { silent: true });
      await homeSyncOrderExtras(order);
      broadcastRealtimeEvent("orders");
    }, 0);
  }

  async function homeExpireDriverSearchSession(order) {
    if (!order || homeOrderKind(order) !== "DELIVERY" || homeIsPaid(order) || order.driverId
      || homeCustomerStatus(order) !== "SEARCHING_DRIVER" || homeLifecycleCustomerStatus(order)) return null;
    const now = new Date().toISOString();
    // Confirm expiry on the server before showing failure. A concurrent driver
    // acceptance or a restarted search must win over this customer's old timer.
    let query = supabaseClient.from("orders")
      .update({ customer_order_status: "NO_DRIVER_AVAILABLE", updated_at: now })
      .eq("id", order.supabaseId)
      .eq("customer_order_status", "SEARCHING_DRIVER")
      .or("driver_id.is.null,driver_id.eq.");
    if (order.updatedAt) query = query.eq("updated_at", order.updatedAt);
    const { data, error } = await query.select("*").maybeSingle();
    if (error) throw error;
    if (data?.id) broadcastRealtimeEvent("orders");
    return data;
  }

  function homeEnsureDriverSearchSession(order) {
    if (!order || homeOrderKind(order) !== "DELIVERY" || homeIsPaid(order) || homeCustomerStatus(order) !== "SEARCHING_DRIVER") return false;
    if (!homeDriverSearchTimestamp(order.driverSearchStartedAt) || !homeDriverSearchTimestamp(order.driverSearchExpiresAt)) {
      const startedMs = homeDriverSearchTimestamp(order.createdAt) || homeDriverSearchTimestamp(order.updatedAt) || Date.now();
      homeStartDriverSearchSession(order, startedMs);
      saveState();
    }
    // Rendering a cached order must never declare a driver search unsuccessful.
    if (homeDriverSearchRemainingMs(order) <= 0) homeStatusNeedsRefresh = true;
    return false;
  }

  function homeStatusRank(status) {
    return {
      WAITING_PAYMENT: 0,
      SCHEDULED: 1,
      SEARCHING_DRIVER: 1,
      NO_DRIVER_AVAILABLE: 1,
      DRIVER_ASSIGNED: 2,
      PREPARING: 3,
      READY: 4,
      READY_FOR_PICKUP: 4,
      PICKED_UP: 5,
      DELIVERING: 6,
      COMPLETED: 7,
      PAYMENT_EXPIRED: 8
    }[status] ?? -1;
  }

  function homeLifecycleCustomerStatus(order) {
    const status = String(order?.status || order?.order_status || "").trim().toLowerCase();
    const delivery = homeOrderKind(order) === "DELIVERY";
    if (status === "selesai" || order?.completedAt || order?.completed_at) return delivery ? "READY_FOR_PICKUP" : "COMPLETED";
    if (status === "siap diambil" || order?.readyAt || order?.ready_at) return delivery ? "READY_FOR_PICKUP" : "READY";
    if (status === "sedang disiapkan" || status === "dikonfirmasi" || order?.preparedAt || order?.prepared_at
      || (!delivery && (order?.confirmedAt || order?.confirmed_at))) return "PREPARING";
    return "";
  }

  function homePreferAdvancedCustomerStatus(current, lifecycle) {
    const stored = String(current || "").trim();
    const live = String(lifecycle || "").trim();
    if (!stored) return live;
    if (!live) return stored;
    return homeStatusRank(live) > homeStatusRank(stored) ? live : stored;
  }

  function homeCheckout() {
    try {
      const parsed = JSON.parse(sessionStorage.getItem(HOME_CHECKOUT_KEY) || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function homeSetCheckout(patch) {
    sessionStorage.setItem(HOME_CHECKOUT_KEY, JSON.stringify({ ...homeCheckout(), ...patch }));
  }

  function homeCheckoutFieldError(field) {
    if (!homeCheckoutValidationAttempted) return "";
    const message = String(homeCheckoutErrors[field] || "").trim();
    return message ? `<p class="customer-home-field-error" id="customerHome${field}Error" role="alert">${homeEscape(message)}</p>` : "";
  }

  function homeCheckoutInvalidAttrs(field) {
    return homeCheckoutValidationAttempted && homeCheckoutErrors[field] ? `aria-invalid="true" aria-describedby="customerHome${field}Error"` : "";
  }

  function homeClearCheckoutErrors(fields = []) {
    if (!fields.length || !Object.keys(homeCheckoutErrors).length) return;
    const next = { ...homeCheckoutErrors };
    const inputIds = {
      Name: "customerHomeName",
      Phone: "customerHomePhone",
      PickupTime: "customerHomePickupTime",
      AddressNote: "customerHomeAddressNote",
      Location: "customerHomeLocationButton"
    };
    fields.forEach(field => {
      delete next[field];
      const input = document.getElementById(inputIds[field] || "");
      const error = document.getElementById(`customerHome${field}Error`);
      input?.removeAttribute("aria-invalid");
      input?.removeAttribute("aria-describedby");
      input?.closest("label, section")?.classList.remove("invalid");
      error?.remove();
    });
    homeCheckoutErrors = next;
  }

  function homeResetCheckoutValidation() {
    homeCheckoutErrors = {};
    homeCheckoutValidationAttempted = false;
  }

  function homeActiveRefs() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HOME_ACTIVE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function homeSaveActiveOrder(order) {
    const ref = {
      id: order.id || "",
      number: order.number || "",
      token: order.publicOrderToken || "",
      type: homeOrderKind(order),
      createdAt: order.createdAt || new Date().toISOString()
    };
    const refs = [ref, ...homeActiveRefs().filter(item => item.token !== ref.token && item.id !== ref.id)].slice(0, 6);
    localStorage.setItem(HOME_ACTIVE_KEY, JSON.stringify(refs));
  }

  function homeFindOrderByToken(token = "") {
    const clean = String(token || "").trim();
    if (!clean) return null;
    const refs = homeActiveRefs();
    const ref = refs.find(item => item.token === clean);
    return (state.orders || []).find(order => homeIsOrder(order) && (
      order.publicOrderToken === clean
      || (ref?.id && order.id === ref.id)
      || (ref?.number && order.number === ref.number)
    )) || null;
  }

  function homeActiveOrders() {
    const refs = homeActiveRefs();
    return refs
      .map(ref => homeFindOrderByToken(ref.token))
      .filter(Boolean)
      .filter(order => {
        const status = homeCustomerStatus(order);
        if (String(order.status || "") === "Dibatalkan") return false;
        if (status === "COMPLETED") return false;
        return homeOrderKind(order) === "DELIVERY" || String(order.status || "") !== "Selesai";
      });
  }

  function homeCurrentOrder() {
    const token = homeStatusTokenFromPath() || sessionStorage.getItem("customer_home_last_token") || "";
    return homeFindOrderByToken(token) || homeActiveOrders()[0] || null;
  }

  function homeGenerateToken() {
    if (window.crypto?.getRandomValues) {
      const bytes = new Uint8Array(18);
      window.crypto.getRandomValues(bytes);
      return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    }
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
  }

  async function homeGenerateNumber(prefix) {
    if (!["D", "P"].includes(prefix)) throw new Error("Jenis nomor pesanan tidak valid.");
    const { data, error } = await supabaseClient.rpc("allocate_customer_order_number", { p_prefix: prefix });
    if (error || typeof data !== "string" || !new RegExp(`^${prefix}\\d{3,18}$`).test(data)) {
      console.warn("Customer order number allocation failed", error || "Invalid number response");
      const failure = new Error("Gagal menyiapkan nomor pesanan.");
      failure.userMessage = "Belum bisa menyiapkan nomor pesanan. Periksa koneksi lalu coba lagi.";
      throw failure;
    }
    return data;
  }

  function homeCoordinate(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function homeDeliveryConfig() {
    return {
      storeLatitude: homeCoordinate(window.DELIVERY_STORE_LATITUDE) ?? homeCoordinate(state.settings.deliveryStoreLatitude) ?? HOME_CONFIG.storeLatitude,
      storeLongitude: homeCoordinate(window.DELIVERY_STORE_LONGITUDE) ?? homeCoordinate(state.settings.deliveryStoreLongitude) ?? HOME_CONFIG.storeLongitude,
      baseRadiusKm: Math.max(0, homeCoordinate(window.DELIVERY_BASE_RADIUS_KM) ?? HOME_CONFIG.baseDeliveryRadiusKm),
      baseFee: Math.max(0, Number(window.DEFAULT_DELIVERY_FEE || HOME_CONFIG.baseDeliveryFee || HOME_CONFIG.defaultDeliveryFee || 0)),
      extraFeePerKm: Math.max(0, Number(window.DELIVERY_EXTRA_FEE_PER_KM || HOME_CONFIG.extraDeliveryFeePerKm || 0)),
      mapInitialZoom: Math.max(3, homeCoordinate(window.DELIVERY_MAP_INITIAL_ZOOM) ?? HOME_CONFIG.mapInitialZoom)
    };
  }

  function homeLocationMapZoom(checkout = homeCheckout()) {
    const { mapInitialZoom } = homeDeliveryConfig();
    return checkout.locationSource === "gps" ? mapInitialZoom - 1 : mapInitialZoom;
  }

  function homeDeliveryRouteKey(checkout) {
    if (checkout.method !== "DELIVERY" || checkout.locationStatus !== "ready") return "";
    const latitude = homeCoordinate(checkout.latitude);
    const longitude = homeCoordinate(checkout.longitude);
    return latitude === null || longitude === null ? "" : `${latitude},${longitude}`;
  }

  function homeDeliveryQuote(checkout = homeCheckout()) {
    const key = homeDeliveryRouteKey(checkout);
    if (!key) return { distanceKm: null, fee: 0, extraKm: 0 };
    let saved = homeRouteSnapshot;
    if (!saved) {
      try { saved = JSON.parse(sessionStorage.getItem(HOME_ROUTE_CACHE_KEY) || "null"); } catch {}
    }
    const now = Date.now();
    if (!saved || saved.key !== key || saved.at > now || now - saved.at >= 30 * 60 * 1000
      || !Number.isSafeInteger(saved.distanceMeters) || saved.distanceMeters < 0) {
      return { distanceKm: null, fee: 0, extraKm: 0 };
    }
    const config = homeDeliveryConfig();
    const distanceKm = saved.distanceMeters / 1000;
    const extraKm = Math.max(0, Math.ceil(distanceKm - config.baseRadiusKm));
    return { distanceKm, distanceMeters: saved.distanceMeters, fee: config.baseFee + extraKm * config.extraFeePerKm, extraKm };
  }

  async function homeEnsureDeliveryRoute(checkout) {
    const key = homeDeliveryRouteKey(checkout);
    if (!key || Number.isFinite(homeDeliveryQuote(checkout).distanceKm)) return;
    if (homeRouteRequest?.key === key) return homeRouteRequest.promise;
    homeRouteRequest?.controller.abort();
    const controller = new AbortController();
    const promise = (async () => {
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/pizzain-delivery-route`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ latitude: homeCoordinate(checkout.latitude), longitude: homeCoordinate(checkout.longitude) }),
          signal: controller.signal
        });
        if (!response.ok) return;
        const { distanceMeters } = await response.json();
        if (!Number.isSafeInteger(distanceMeters) || distanceMeters < 0 || homeDeliveryRouteKey(homeCheckout()) !== key) return;
        homeRouteSnapshot = { key, distanceMeters, at: Date.now() };
        try { sessionStorage.setItem(HOME_ROUTE_CACHE_KEY, JSON.stringify(homeRouteSnapshot)); } catch {}
      } catch {
        // The location step keeps the user on the same pin so they can retry.
      } finally {
        clearTimeout(timeout);
        if (homeRouteRequest?.controller === controller) homeRouteRequest = null;
      }
    })();
    homeRouteRequest = { key, controller, promise };
    return promise;
  }

  function homeCalculateDeliveryFee(checkout = homeCheckout()) {
    const mode = String(window.DELIVERY_FEE_MODE || "radius").toLowerCase();
    if (mode === "free") return 0;
    if (mode === "fixed") return Number(window.DEFAULT_DELIVERY_FEE || HOME_CONFIG.defaultDeliveryFee || 0);
    return homeDeliveryQuote(checkout).fee;
  }

  function homeHasPinnedLocation(checkout = homeCheckout()) {
    return homeCoordinate(checkout.latitude) !== null && homeCoordinate(checkout.longitude) !== null;
  }

  function homeLocationUiState(checkout = homeCheckout()) {
    const pinned = homeHasPinnedLocation(checkout);
    const status = String(checkout.locationStatus || "");
    const loading = status === "loading";
    const adjusted = pinned && status === "adjusted";
    const confirmed = pinned && status === "ready";
    const currentLocationSelected = confirmed && (checkout.locationSource === "gps"
      || (!checkout.locationSource && Number(checkout.locationAccuracy) > 0));
    return {
      pinned,
      loading,
      adjusted,
      confirmed,
      currentLocationSelected,
      currentButton: loading ? "Mengambil lokasi…" : currentLocationSelected ? "Lokasi anda sudah dipilih" : "Pilih lokasi saya saat ini",
      title: !pinned
        ? "Lokasi belum dipilih"
        : adjusted
          ? "Lokasi perlu ditetapkan"
          : "Lokasi sudah dipilih",
      body: !pinned
        ? "Silahkan tetapkan pin lokasi sesuai alamat"
        : adjusted
          ? "Pin sudah digeser. Tekan Tetapkan Lokasi untuk menyimpan titik ini."
          : "Titik pengantaran sudah ditetapkan.",
      button: loading ? "Mengambil lokasi..." : confirmed ? "Lokasi sudah dipilih" : "Tetapkan Lokasi",
      buttonAction: adjusted ? "CustomerOrder.confirmPinnedLocation()" : "CustomerOrder.pinCurrentLocation()",
      buttonDisabled: loading || confirmed
    };
  }

  function homeGoogleMapsUrl(checkout = homeCheckout()) {
    const latitude = homeCoordinate(checkout.latitude);
    const longitude = homeCoordinate(checkout.longitude);
    if (latitude === null || longitude === null) return "";
    return `https://www.google.com/maps?q=${latitude},${longitude}`;
  }

  let homeMapLibrePromise = null;
  let homeMapLibreMap = null;
  let homeMapLibreMarker = null;

  function homeGeoapifyApiKey() {
    return String(window.GEOAPIFY_API_KEY || window.KASIRIN_GEOAPIFY_API_KEY || state.settings?.deliveryGeoapifyApiKey || "").trim();
  }

  function homeGeoapifyStyleUrl() {
    const key = homeGeoapifyApiKey();
    const style = String(window.GEOAPIFY_MAP_STYLE || "osm-bright").trim() || "osm-bright";
    return key
      ? `https://maps.geoapify.com/v1/styles/${encodeURIComponent(style)}/style.json?apiKey=${encodeURIComponent(key)}`
      : "";
  }

  function homeGeoapifyStaticMapUrl(latitude, longitude) {
    const key = homeGeoapifyApiKey();
    if (!key) return "";
    const style = String(window.GEOAPIFY_STATIC_MAP_STYLE || window.GEOAPIFY_MAP_STYLE || "osm-bright").trim() || "osm-bright";
    const params = new URLSearchParams({
      style,
      width: "720",
      height: "520",
      scaleFactor: "2",
      format: "png",
      center: `lonlat:${longitude},${latitude}`,
      zoom: String(homeLocationMapZoom()),
      marker: `lonlat:${longitude},${latitude};type:material;color:#2f5592;size:large;icon:map-marker-alt;icontype:awesome;whitecircle:no`,
      apiKey: key
    });
    return `https://maps.geoapify.com/v1/staticmap?${params.toString()}`;
  }

  function homeRenderMapLoading(message = "Memuat peta...") {
    return `<div class="customer-home-map-loading" role="status" aria-live="polite"><span>${homeEscape(message)}</span></div>`;
  }

  function homeRenderStaticLocationMap(latitude, longitude) {
    const imageUrl = homeGeoapifyStaticMapUrl(latitude, longitude);
    if (!imageUrl) return homeRenderMapLoading("API key Geoapify belum diatur.");
    return `
      <div class="customer-home-static-map">
        ${homeRenderMapLoading()}
        <img src="${homeEscape(imageUrl)}" alt="Peta lokasi pengantaran" loading="eager" onload="if (this.naturalWidth > 0) { this.parentElement.dataset.ready = '1'; this.parentElement.querySelector('.customer-home-map-loading')?.remove(); }" />
        <button class="customer-home-static-map-action" type="button" onclick="CustomerOrder.pinCurrentLocation()">Lokasi terkini</button>
      </div>
    `;
  }

  function homeShowStaticLocationMapFallback(element, latitude, longitude, error) {
    if (error) console.warn("Peta lokasi interaktif gagal dimuat", error);
    try {
      if (homeMapLibreMap?.getContainer && homeMapLibreMap.getContainer() === element) {
        homeMapLibreMap.remove();
      }
    } catch {}
    homeMapLibreMap = null;
    homeMapLibreMarker = null;
    element.dataset.ready = "";
    element.dataset.mapError = "1";
    const pin = homeCheckout();
    latitude = homeCoordinate(pin.latitude) ?? latitude;
    longitude = homeCoordinate(pin.longitude) ?? longitude;
    element.innerHTML = homeRenderStaticLocationMap(latitude, longitude);
  }

  function homeEnsureMapLibreStylesheet(asset) {
    if (document.getElementById(`customerHomeMapLibreCss-${asset.id}`)) return;
    const stylesheet = document.createElement("link");
    stylesheet.id = `customerHomeMapLibreCss-${asset.id}`;
    stylesheet.rel = "stylesheet";
    stylesheet.href = asset.css;
    document.head.appendChild(stylesheet);
  }

  function homeLoadMapLibreScript(asset) {
    return new Promise((resolve, reject) => {
      if (window.maplibregl?.Map) {
        resolve(window.maplibregl);
        return;
      }
      const scriptId = `customerHomeMapLibreJs-${asset.id}`;
      document.getElementById(scriptId)?.remove();
      const script = document.createElement("script");
      let settled = false;
      const finish = callback => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        callback();
      };
      const timeout = window.setTimeout(() => {
        finish(() => {
          script.remove();
          reject(new Error(`MapLibre CDN ${asset.id} timeout.`));
        });
      }, 10000);
      script.id = scriptId;
      script.async = true;
      script.src = asset.js;
      script.onload = () => finish(() => {
        if (window.maplibregl?.Map) {
          resolve(window.maplibregl);
          return;
        }
        script.remove();
        reject(new Error(`MapLibre CDN ${asset.id} tidak lengkap.`));
      });
      script.onerror = () => finish(() => {
        script.remove();
        reject(new Error(`MapLibre CDN ${asset.id} gagal dimuat.`));
      });
      document.head.appendChild(script);
    });
  }

  function homeLoadMapLibre() {
    if (window.maplibregl?.Map) return Promise.resolve(window.maplibregl);
    if (homeMapLibrePromise) return homeMapLibrePromise;
    homeMapLibrePromise = (async () => {
      let lastError = null;
      for (const asset of HOME_MAPLIBRE_ASSETS) {
        try {
          homeEnsureMapLibreStylesheet(asset);
          return await homeLoadMapLibreScript(asset);
        } catch (error) {
          lastError = error;
          console.warn("MapLibre asset failed", asset.id, error);
        }
      }
      homeMapLibrePromise = null;
      throw lastError || new Error("MapLibre gagal dimuat.");
    })().catch(error => {
      homeMapLibrePromise = null;
      throw error;
    });
    return homeMapLibrePromise;
  }

  function homeRefreshLocationPinState() {
    const ui = homeLocationUiState();
    const section = document.querySelector(".customer-home-location-pin");
    const title = document.getElementById("customerHomeLocationTitle");
    const body = document.getElementById("customerHomeLocationBody");
    const button = document.getElementById("customerHomeLocationButton");
    const currentButton = document.getElementById("customerHomeCurrentLocationButton");
    if (section) {
      section.classList.toggle("is-pinned", ui.pinned);
      section.classList.toggle("needs-confirmation", ui.adjusted);
    }
    if (title) title.textContent = ui.title;
    if (body) {
      body.textContent = document.querySelector(".customer-home-location-step") && !ui.confirmed && !ui.loading
        ? "Pilih lokasimu saat ini atau\ngeser pin ke tujuanmu dan pilih Tetapkan lokasi."
        : ui.body;
      body.classList.toggle("warning", ui.adjusted);
    }
    if (button) {
      button.hidden = ui.currentLocationSelected && !document.querySelector(".customer-home-location-step");
      button.textContent = ui.button;
      button.disabled = ui.buttonDisabled;
      button.classList.toggle("is-confirmed", ui.confirmed);
      button.setAttribute("onclick", ui.buttonAction);
    }
    if (currentButton) {
      currentButton.textContent = document.querySelector(".customer-home-location-step") && !ui.loading ? "Lokasi saat ini" : ui.currentButton;
      currentButton.disabled = ui.loading;
      currentButton.classList.toggle("is-confirmed", ui.currentLocationSelected);
    }
  }

  function homeUpdateLocationFromLatLng(latLng, options = {}) {
    const latitude = Number(typeof latLng.lat === "function" ? latLng.lat() : latLng.lat);
    const longitude = Number(typeof latLng.lng === "function" ? latLng.lng() : latLng.lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    homeSetCheckout({
      latitude,
      longitude,
      location: `https://www.google.com/maps?q=${latitude},${longitude}`,
      locationAccuracy: 0,
      locationPinnedAt: new Date().toISOString(),
      locationStatus: options.status || "adjusted",
      locationSource: "pin"
    });
    homeRefreshLocationPinState();
    render();
  }

  function homePinCurrentLocation(options = {}) {
    if (!navigator.geolocation) {
      if (!options.silentError) selfOrderSubmitError = "Browser belum mendukung pin lokasi otomatis.";
      render();
      return;
    }
    selfOrderSubmitError = "";
    homeSetCheckout({ locationStatus: "loading" });
    homeClearCheckoutErrors(["Location"]);
    render();
    navigator.geolocation.getCurrentPosition(position => {
      const latitude = Number(position.coords.latitude);
      const longitude = Number(position.coords.longitude);
      homeSetCheckout({
        latitude,
        longitude,
        location: `https://www.google.com/maps?q=${latitude},${longitude}`,
        locationAccuracy: Number(position.coords.accuracy || 0),
        locationPinnedAt: new Date().toISOString(),
        locationStatus: "ready",
        locationSource: "gps"
      });
      selfOrderSubmitError = "";
      if (homeMapLibreMap && homeMapLibreMarker) {
        homeMapLibreMarker.setLngLat([longitude, latitude]);
        homeMapLibreMap.jumpTo({ center: [longitude, latitude], zoom: homeLocationMapZoom() });
      } else {
        const mapElement = document.getElementById("customerHomeMapLibreMap");
        if (mapElement?.dataset.mapError === "1") mapElement.innerHTML = homeRenderStaticLocationMap(latitude, longitude);
      }
      render();
    }, error => {
      homeSetCheckout({ locationStatus: "error" });
      if (!options.silentError) {
        selfOrderSubmitError = error?.code === 1
          ? "Izin lokasi ditolak. Aktifkan izin lokasi browser lalu coba lagi."
          : "Gagal mengambil lokasi. Coba lagi di area dengan sinyal GPS lebih baik.";
      }
      render();
    }, {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 60000
    });
  }

  function homeMaybeAutoPinCurrentLocation() {
    if (homeAutoLocationRequested || !homeIsMode() || selfOrderStep() !== "payment" || homeCheckout().deliveryStage !== "details") return;
    const checkout = homeCheckout();
    if ((checkout.method || "PICKUP_PREORDER") !== "DELIVERY") return;
    if (homeHasPinnedLocation(checkout)) return;
    if (["loading", "error"].includes(String(checkout.locationStatus || ""))) return;
    homeAutoLocationRequested = true;
    homePinCurrentLocation({ silentError: true });
  }

  function homeInitMapLibreLocationMap() {
    const element = document.getElementById("customerHomeMapLibreMap");
    if (!element || ["1", "loading"].includes(element.dataset.ready) || element.dataset.mapError === "1") return;
    const checkout = homeCheckout();
    const outlet = homeDeliveryConfig();
    const latitude = homeCoordinate(checkout.latitude) ?? outlet.storeLatitude;
    const longitude = homeCoordinate(checkout.longitude) ?? outlet.storeLongitude;
    if (latitude === null || longitude === null) {
      element.innerHTML = homeRenderMapLoading("Gunakan Lokasi saat ini untuk memuat peta.");
      return;
    }
    const styleUrl = homeGeoapifyStyleUrl();
    if (!styleUrl) {
      element.innerHTML = homeRenderMapLoading("API key Geoapify belum diatur.");
      return;
    }
    if (!element.querySelector(".customer-home-map-loading")) element.innerHTML = homeRenderMapLoading();
    try {
      if (homeMapLibreMap?.getContainer && homeMapLibreMap.getContainer() !== element) {
        homeMapLibreMap.remove();
        homeMapLibreMap = null;
        homeMapLibreMarker = null;
      }
    } catch {
      homeMapLibreMap = null;
      homeMapLibreMarker = null;
    }
    element.dataset.ready = "loading";
    element.dataset.mapError = "";
    homeLoadMapLibre()
      .then(maplibregl => {
        if (!document.body.contains(element)) return;
        const currentPin = homeCheckout();
        const center = [homeCoordinate(currentPin.longitude) ?? longitude, homeCoordinate(currentPin.latitude) ?? latitude];
        const map = new maplibregl.Map({
          container: element,
          style: styleUrl,
          center,
          zoom: homeLocationMapZoom(currentPin),
          attributionControl: { compact: true },
          cooperativeGestures: false,
          dragRotate: false,
          pitchWithRotate: false
        });
        if (!element.closest?.(".customer-home-location-step")) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
        const markerElement = document.createElement("div");
        markerElement.className = "customer-home-maplibre-pin";
        markerElement.hidden = true;
        const marker = new maplibregl.Marker({
          element: markerElement,
          draggable: true
        }).setLngLat(center).addTo(map);
        homeMapLibreMap = map;
        homeMapLibreMarker = marker;
        map.dragPan.enable();
        map.touchZoomRotate.enable();
        map.touchZoomRotate.disableRotation();
        map.doubleClickZoom.enable();
        map.boxZoom.enable();
        let mapReadyForUserInput = false;
        let userAdjustedMap = false;
        let interactiveMapSettled = false;
        let mapResourceFailed = false;
        const fallBackToStaticMap = error => {
          if (interactiveMapSettled) return;
          interactiveMapSettled = true;
          window.clearTimeout(interactiveMapTimeout);
          if (homeMapLibreMap !== map || !document.body.contains(element)) return;
          homeShowStaticLocationMapFallback(element, latitude, longitude, error);
        };
        const interactiveMapTimeout = window.setTimeout(() => {
          fallBackToStaticMap(new Error("MapLibre timeout."));
        }, 12000);
        // Failed tiles also count as loaded in MapLibre. Keep the spinner until
        // a complete frame is rendered without resource errors; otherwise use the fallback.
        const showReadyMap = () => {
          if (interactiveMapSettled || mapResourceFailed || !map.loaded() || !map.areTilesLoaded()) return;
          if (homeMapLibreMap !== map || !document.body.contains(element)) return;
          interactiveMapSettled = true;
          window.clearTimeout(interactiveMapTimeout);
          map.off("idle", showReadyMap);
          element.dataset.ready = "1";
          element.dataset.mapError = "";
          markerElement.hidden = false;
          element.querySelector(".customer-home-map-loading")?.remove();
          const attribution = element.querySelector(".maplibregl-ctrl-attrib");
          attribution?.removeAttribute("open");
          attribution?.classList.remove("maplibregl-compact-show");
          window.setTimeout(() => { mapReadyForUserInput = true; }, 250);
        };
        map.on("idle", showReadyMap);
        map.once("remove", () => {
          interactiveMapSettled = true;
          window.clearTimeout(interactiveMapTimeout);
        });
        map.on("error", event => {
          if (!interactiveMapSettled) mapResourceFailed = true;
          console.warn("MapLibre runtime warning", event?.error || event);
        });
        const markUserAdjustedMap = event => {
          if (mapReadyForUserInput && event?.originalEvent) userAdjustedMap = true;
        };
        const normalizeLngLat = lngLat => ({
          lng: Number(lngLat.lng ?? lngLat[0]),
          lat: Number(lngLat.lat ?? lngLat[1])
        });
        const syncPosition = (lngLat, options = {}) => {
          if (!userAdjustedMap && !options.force) return;
          const point = normalizeLngLat(lngLat);
          if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) return;
          marker.setLngLat(point);
          if (options.pan !== false) map.panTo(point);
          homeUpdateLocationFromLatLng({ lat: point.lat, lng: point.lng });
          userAdjustedMap = false;
        };
        const syncCenterMarker = () => {
          marker.setLngLat(map.getCenter());
        };
        marker.on("dragstart", markUserAdjustedMap);
        marker.on("dragend", () => syncPosition(marker.getLngLat(), { force: true }));
        map.on("dragstart", markUserAdjustedMap);
        map.on("drag", syncCenterMarker);
        map.on("dragend", () => syncPosition(map.getCenter(), { pan: false }));
        map.on("zoomstart", markUserAdjustedMap);
        map.on("zoom", syncCenterMarker);
        map.on("zoomend", () => syncPosition(map.getCenter(), { pan: false }));
        map.on("click", event => {
          markUserAdjustedMap();
          syncPosition(event.lngLat, { force: true });
        });
        const locateControl = {
          onAdd() {
            const container = document.createElement("div");
            const button = document.createElement("button");
            container.className = "customer-home-map-locate-control maplibregl-ctrl";
            container.dataset.motion = homeParams().search.get("motion") === "on" ? "on" : "auto";
            button.type = "button";
            button.innerHTML = '<span class="customer-home-locate-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/></svg></span><span class="customer-home-locate-label">Lokasi terkini</span>';
            button.setAttribute("aria-label", "Pusatkan lokasi saya saat ini");
            button.title = "Pusatkan lokasi saya";
            button.addEventListener("click", event => {
              event.preventDefault();
              event.stopPropagation();
              container.classList.add("is-used");
              window.CustomerOrder?.pinCurrentLocation();
            });
            container.appendChild(button);
            this._container = container;
            return container;
          },
          onRemove() {
            this._container?.remove();
          }
        };
        map.addControl(locateControl, element.closest?.(".customer-home-location-step") ? "bottom-left" : "top-left");
        setTimeout(() => map.resize(), 0);
      })
      .catch(error => {
        homeShowStaticLocationMapFallback(element, latitude, longitude, error);
      });
  }

  function homePaymentProvider() {
    const { search } = homeParams();
    return String(window.PAYMENT_PROVIDER || search.get("payment_provider") || window.CUSTOMER_ORDER_PAYMENT_PROVIDER || HOME_PAYMENT_PROVIDER).toLowerCase();
  }

  function homePaymentUrlFromPayload(payload) {
    if (!payload || typeof payload !== "object") return "";
    return String(payload.paymentUrl || payload.payment_url || "").trim();
  }

  function homePaymentPayloadAmount(payload) {
    if (!payload || typeof payload !== "object") return 0;
    const amount = Number(payload.paymentAmount || payload.amount || 0);
    return Number.isFinite(amount) ? Math.round(amount) : 0;
  }

  function homePaymentGatewayPayload(order) {
    const payload = order?.paymentGatewayPayload && typeof order.paymentGatewayPayload === "object" && !Array.isArray(order.paymentGatewayPayload)
      ? { ...order.paymentGatewayPayload }
      : {};
    const paymentUrl = String(homePaymentUrlFromPayload(payload) || order?.paymentUrl || "").trim();
    if (paymentUrl) payload.paymentUrl = paymentUrl;
    return payload;
  }

  function homePaymentNeedsRefresh(order) {
    const gatewayPayload = homePaymentGatewayPayload(order);
    const paymentUrl = order?.paymentUrl || homePaymentUrlFromPayload(gatewayPayload);
    const storedAmount = homePaymentPayloadAmount(gatewayPayload);
    const currentAmount = Math.round(homeOrderTotal(order));
    if (!paymentUrl && !order?.paymentQrUrl) return true;
    return Boolean(order?.paymentReference && storedAmount !== currentAmount);
  }

  function homeIsDevelopmentPayment() {
    const { search } = homeParams();
    return homePaymentProvider() === "mock"
      || search.get("dev") === "1"
      || search.get("payment_provider") === "mock"
      || (homeIsLocalPreviewHost() && search.get("mock_payment") === "1");
  }

  function homeIsLocalPreviewHost() {
    const host = String(location.hostname || "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || location.protocol === "file:";
  }

  function homeTemporaryDummyPaymentEnabled() {
    const { search, hash } = homeParams();
    return search.get("dummy_paid") === "1" || hash.get("dummy_paid") === "1";
  }

  function homeIsTemporaryDummyPaymentOrder(order) {
    if (!order || homeIsPaid(order)) return false;
    const text = [
      order.customer,
      order.customerName,
      order.customerPhone,
      order.note,
      order.deliveryNote,
      order.serviceInfo
    ].map(value => String(value || "").toUpperCase()).join(" ");
    return text.includes(HOME_TEMP_DUMMY_PAYMENT_MARKER);
  }

  function homeCanUseTemporaryDummyPayment(order) {
    if (!homeTemporaryDummyPaymentEnabled()) return false;
    return homeIsLocalPreviewHost() || homeIsTemporaryDummyPaymentOrder(order);
  }

  const PaymentService = {
    createPayment(order) {
      if (homeIsPayLaterOrder(order)) return { provider: order.paymentProvider, amount: homeOrderTotal(order), status: "manual", qrUrl: "", paymentUrl: "" };
      const gatewayPayload = homePaymentGatewayPayload(order);
      order.paymentProvider = homePaymentProvider();
      return {
        provider: order.paymentProvider,
        reference: order.paymentReference,
        amount: homeOrderTotal(order),
        qrUrl: order.paymentQrUrl || "",
        paymentUrl: homePaymentUrlFromPayload(gatewayPayload) || order.paymentUrl || "",
        status: order.paymentGatewayStatus || "",
        error: order.paymentError || "",
        loading: order.paymentLoading === true
      };
    },
    async ensurePayment(order) {
      const provider = homePaymentProvider();
      if (homeIsPayLaterOrder(order)) return false;
      if (!order || homeIsPaid(order) || provider !== "duitku") return false;
      if (homeOrderKind(order) === "DELIVERY" && !homeDeliveryCanPay(order)) return false;
      const gatewayPayload = homePaymentGatewayPayload(order);
      const paymentUrl = homePaymentUrlFromPayload(gatewayPayload) || order.paymentUrl;
      const storedAmount = homePaymentPayloadAmount(gatewayPayload);
      const currentAmount = Math.round(homeOrderTotal(order));
      if ((order.paymentQrUrl || paymentUrl) && order.paymentReference && storedAmount === currentAmount) return true;
      if (!supabaseReadable() || !supabaseClient?.functions?.invoke) {
        order.paymentError = "Koneksi pembayaran belum siap.";
        saveState();
        render();
        return false;
      }
      const key = order.publicOrderToken || order.number || order.id;
      if (!key || homePaymentRequests.has(key)) return false;
      homePaymentRequests.add(key);
      order.paymentLoading = true;
      order.paymentError = "";
      saveState();
      try {
        const functionName = "create-duitku-payment";
        const { data, error } = await supabaseClient.functions.invoke(functionName, {
          body: {
            publicOrderToken: order.publicOrderToken,
            orderNumber: order.number,
            returnUrl: window.location.href
          }
        });
        if (error) throw error;
        if (!data?.ok) throw new Error(data?.error || "Gagal membuat pembayaran Duitku.");
        order.paymentProvider = data.provider || provider;
        order.paymentReference = data.reference || order.paymentReference || "";
        order.paymentGatewayTransactionId = data.transactionId || order.paymentGatewayTransactionId || "";
        order.paymentGatewayStatus = data.transactionStatus || order.paymentGatewayStatus || "pending";
        order.paymentQrUrl = data.qrUrl || order.paymentQrUrl || "";
        order.paymentUrl = data.paymentUrl || order.paymentUrl || "";
        if (order.paymentUrl) order.paymentGatewayPayload = { ...homePaymentGatewayPayload(order), paymentUrl: order.paymentUrl, paymentAmount: data.amount || currentAmount };
        order.paymentExpiryTime = data.expiryTime || order.paymentExpiryTime || "";
        order.paymentError = "";
        await homeSyncOrderExtras(order);
        return true;
      } catch (error) {
        console.warn(`${provider} payment creation failed`, error);
        order.paymentError = error?.message || "Gagal membuat pembayaran Duitku. Coba lagi.";
        return false;
      } finally {
        order.paymentLoading = false;
        homePaymentRequests.delete(key);
        saveState();
        render();
      }
    },
    checkPayment(order) {
      return { paid: homeIsPaid(order), reference: order?.paymentReference || "" };
    },
    handleWebhook() {
      return false;
    },
    expirePayment(order) {
      if (homeIsPayLaterOrder(order)) return false;
      if (!order || homeIsPaid(order)) return false;
      order.customerOrderStatus = "PAYMENT_EXPIRED";
      return true;
    }
  };

  function PaymentQRCode(payment) {
    if (payment.qrUrl) {
      return `
        <div class="customer-home-qris-card">
          <img src="${homeEscape(payment.qrUrl)}" alt="QRIS pembayaran" />
          <span>Scan QRIS ini dari aplikasi e-wallet atau mobile banking.</span>
        </div>
      `;
    }
    if (payment.paymentUrl) {
      return `
        <div class="customer-home-qris-placeholder duitku">
          <strong>Pembayaran Duitku siap.</strong>
          <span>Selesaikan QRIS melalui halaman aman Duitku sandbox.</span>
          <a class="customer-home-duitku-link" href="${homeEscape(payment.paymentUrl)}" target="_blank" rel="noopener">Buka Pembayaran Duitku</a>
        </div>
      `;
    }
    if (payment.error) {
      return `
        <div class="customer-home-qris-placeholder error">
          <strong>QRIS belum berhasil dibuat.</strong>
          <span>${homeEscape(payment.error)}</span>
          <button class="self-order-secondary" type="button" onclick="CustomerOrder.retryPayment()">Coba Lagi</button>
        </div>
      `;
    }
    return `<div class="customer-home-qris-placeholder">${payment.loading ? "Membuat QRIS pembayaran..." : "Menyiapkan QRIS pembayaran..."}</div>`;
  }

  function homePrimeMode() {
    if (!homeIsMode()) return;
    sessionStorage.removeItem("self_order_table");
    if (homeStatusTokenFromPath()) {
      sessionStorage.setItem("customer_home_last_token", homeStatusTokenFromPath());
      sessionStorage.setItem("self_order_step", "success");
    }
  }

  function homeRenderTopbar() {
    const branding = selfOrderBranding();
    const appName = branding.name;
    const outletName = branding.outlet;
    const profileImage = branding.image;
    const step = selfOrderStep();
    const showBack = !["menu", "success", "detail"].includes(step);
    return `
      <header class="self-order-topbar customer-home-topbar">
        ${showBack
          ? `<button type="button" class="self-order-icon-btn customer-home-topbar-back" onclick="CustomerOrder.goBack()" aria-label="Kembali">${navIcon("back")}</button>`
          : ["success", "detail"].includes(step)
            ? `<span class="self-order-icon-btn ${profileImage ? "has-photo" : ""}">${profileImage ? mediaImageTag(profileImage, "Logo usaha", "", 240, "eager", branding.fallbackImage) : navIcon("selforder")}</span>`
            : `<button type="button" class="self-order-icon-btn ${profileImage ? "has-photo" : ""}" onclick="selfOrderShowMenu()" aria-label="Menu">${profileImage ? mediaImageTag(profileImage, "Foto profil self order", "", 240, "eager", branding.fallbackImage) : navIcon("selforder")}</button>`}
        <div>
          <strong>${homeEscape(appName)}</strong>
          <span>${homeEscape(outletName)}</span>
        </div>
        <button type="button" class="customer-home-support-chip" onclick="CustomerOrder.scrollToSupport()" aria-label="Lihat kontak support">Kontak Support</button>
      </header>
    `;
  }

  function homeDeliveryIconSvg() {
    return `
      <svg class="customer-home-service-svg delivery" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <path class="speed" d="M6 20h14M3 28h16M9 36h10" />
        <rect class="box" x="22" y="13" width="22" height="22" rx="5" />
        <path class="body" d="M18 39h29l6-12h5v10h-4" />
        <path class="front" d="M47 27h8" />
        <circle class="wheel" cx="26" cy="44" r="7" />
        <circle class="wheel" cx="51" cy="44" r="7" />
        <circle class="hub" cx="26" cy="44" r="3" />
        <circle class="hub" cx="51" cy="44" r="3" />
      </svg>
    `;
  }

  function homeTakeawayIconSvg() {
    return `
      <svg class="customer-home-service-svg pickup" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
        <path class="handle" d="M17 26l3-13h24l3 13" />
        <rect class="handle-grip" x="25" y="8" width="14" height="8" rx="3" />
        <path class="basket" d="M11 25h42l-6 28H17L11 25Z" />
        <path class="slot" d="M23 32v13M32 32v13M41 32v13" />
      </svg>
    `;
  }

  function homeRenderCart() {
    const subtotal = selfOrderSubtotal();
    const checkout = homeCheckout();
    const method = checkout.method || "PICKUP_PREORDER";
    homeSetCheckout({ method });
    const serviceStrip = typeof window !== "undefined" && window.FresinGateway?.serviceStrip
      ? window.FresinGateway.serviceStrip(method === "DELIVERY" ? "delivery" : "pickup") : "";
    return `
      <main class="self-order-main cart customer-home-cart">
        ${serviceStrip || `<div class="self-order-section-head self-order-cart-head">
          <h3 class="self-order-cart-title">Pesanan <span class="self-order-cart-count">${selfOrderItemsTotal()} item</span></h3>
        </div>`}
        <section class="self-order-cart-list">
          ${selfOrderCart.map(item => {
            const product = typeof state !== "undefined" ? state.products?.find(product => product.id === item.productId) : null;
            const photo = typeof productImageOrToken === "function" ? productImageOrToken(product || item, "customer-home-cart-photo", 420) : `<span class="customer-home-cart-photo self-order-product-token">${homeEscape(String(item.name || "").slice(0, 2))}</span>`;
            return `
            <article class="self-order-cart-item has-photo">
              <div class="customer-home-cart-visual">${photo}</div>
              <div class="customer-home-cart-copy">
                <strong>${homeEscape(item.name)}</strong>
                ${(item.addons || []).length ? `<small>${item.addons.map(addon => `+ ${homeEscape(selfOrderAddonDisplayName(addon))} ${Number(addon.qty || 0)}x`).join(" ")}</small>` : ""}
                ${orderItemNoteHtml(item, "self-order-cart-item-note")}
                <b>${homeMoney(cartItemTotal(item))}</b>
              </div>
              <div class="self-order-qty">
                <div class="self-order-qty-stepper">
                  <button type="button" onclick="selfOrderChangeQty('${item.lineId}', -1)">-</button>
                  <span>${Number(item.qty || 0)}</span>
                  <button type="button" onclick="selfOrderChangeQty('${item.lineId}', 1)">+</button>
                </div>
                <button type="button" class="danger" onclick="selfOrderRemoveItem('${item.lineId}')" aria-label="Hapus"><svg class="self-order-remove-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
              </div>
            </article>
          `; }).join("") || empty("Keranjang masih kosong.")}
        </section>
        <section class="self-order-summary customer-home-summary-card">
          <div class="total"><span>Total Pesanan</span><strong>${homeMoney(subtotal)}</strong></div>
        </section>
        ${typeof renderSelfOrderUpsellCard === "function" ? renderSelfOrderUpsellCard("cart") : ""}
        <button class="self-order-primary self-order-cart-pay" type="button" onclick="selfOrderShowPayment()" ${selfOrderCart.length && method !== "DELIVERY" ? "" : "disabled"}>${method === "DELIVERY" ? "Checkout Delivery belum dibuka" : "Checkout"}</button>
        ${homeRenderSupportContact()}
      </main>
    `;
  }

  function homeInputValue(id, key = id) {
    return homeEscape(document.getElementById(id)?.value || homeCheckout()[key] || "");
  }

  function homeRenderDeliveryLocationStep(checkout) {
    const ui = homeLocationUiState(checkout);
    return `<main class="self-order-main payment customer-home-location-step">
      <section class="customer-home-location-map-area" aria-label="Pin Lokasi Pengantaran">
        <div class="customer-home-location-map-heading"><h2>Mau diantar ke mana?</h2></div>
        <div id="customerHomeMapLibreMap" class="customer-home-maplibre-map">${homeRenderMapLoading()}</div>
      </section>
      <section class="customer-home-location-sheet">
        <span class="customer-home-location-sheet-handle" aria-hidden="true"></span>
        <div class="customer-home-location-step-actions">
          <button id="customerHomeCurrentLocationButton" type="button" onclick="CustomerOrder.pinCurrentLocation()" ${ui.loading ? "disabled" : ""}>${ui.loading ? "Mengambil lokasi…" : "Lokasi saat ini"}</button>
          <button id="customerHomeLocationButton" type="button" class="${ui.confirmed ? "is-confirmed" : ""}" onclick="CustomerOrder.confirmPinnedLocation()" ${ui.loading || ui.confirmed ? "disabled" : ""}>${ui.confirmed ? "Lokasi ditetapkan ✓" : "Tetapkan lokasi"}</button>
        </div>
        <p id="customerHomeLocationBody" class="customer-home-location-sheet-status">${ui.confirmed || ui.loading ? homeEscape(ui.body) : "Pilih lokasimu saat ini atau\ngeser pin ke tujuanmu dan pilih Tetapkan lokasi."}</p>
        ${homeCheckoutFieldError("Location")}
        <label class="customer-home-location-landmark"><span class="sr-only">Patokan alamat</span><textarea id="customerHomeAddressNote" required aria-required="true" rows="2" placeholder="Patokan alamat, contoh: rumah pagar hitam, depan apotek (wajib)" oninput="CustomerOrder.captureCheckout('AddressNote')" ${homeCheckoutInvalidAttrs("AddressNote")}>${homeEscape(checkout.addressNote || "")}</textarea></label>
        ${homeCheckoutFieldError("AddressNote")}
        <button class="self-order-primary self-order-cart-pay customer-home-location-next" type="button" onclick="CustomerOrder.continueDeliveryLocation()" ${homeRouteRequest?.key === homeDeliveryRouteKey(checkout) ? "disabled" : ""}>${homeRouteRequest?.key === homeDeliveryRouteKey(checkout) ? "Menghitung rute…" : "Lanjut"}</button>
        ${selfOrderSubmitError ? `<p class="self-order-submit-error" role="alert">${homeEscape(selfOrderSubmitError)}</p>` : ""}
      </section>
    </main>`;
  }

  async function homeContinueDeliveryLocation() {
    CustomerOrder.captureCheckout('AddressNote');
    const checkout = homeCheckout();
    const errors = {};
    if (!homeHasPinnedLocation(checkout) || checkout.locationStatus !== "ready") errors.Location = "Tetapkan lokasi pengantaran terlebih dahulu.";
    if (!String(checkout.addressNote || "").trim()) errors.AddressNote = "Isi patokan agar driver mudah menemukan alamatmu.";
    homeCheckoutErrors = errors;
    homeCheckoutValidationAttempted = true;
    selfOrderSubmitError = "";
    if (Object.keys(errors).length) { render(); return; }
    const routeKey = homeDeliveryRouteKey(checkout);
    if (homeRouteRequest?.key === routeKey) return;
    const request = homeEnsureDeliveryRoute(checkout);
    if (homeRouteRequest?.key === routeKey) render();
    await request;
    const current = homeCheckout();
    if (homeDeliveryRouteKey(current) !== routeKey || current.deliveryStage === "details") return;
    if (!Number.isFinite(homeDeliveryQuote(current).distanceKm)) {
      selfOrderSubmitError = "Rute motor belum bisa dihitung. Coba lagi.";
      render();
      return;
    }
    homeSetCheckout({ deliveryStage: "details" });
    history.pushState({ ...(history.state || {}), selfOrderStep: "payment", homeDeliveryStage: "details" }, "", location.href);
    render();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function homeEditDeliveryLocation() {
    CustomerOrder.captureCheckout();
    homeSetCheckout({ deliveryStage: "location" });
    selfOrderSubmitError = "";
    if (history.state?.homeDeliveryStage === "details") history.back();
    else render();
  }

  function homeRenderCheckout() {
    const checkout = homeCheckout();
    const method = checkout.method || "PICKUP_PREORDER";
    const delivery = method === "DELIVERY";
    const quote = delivery && checkout.locationStatus === "ready" && Number.isFinite(homeDeliveryQuote(checkout).distanceKm) ? homeDeliveryQuote(checkout) : null;
    if (delivery && (checkout.deliveryStage !== "details" || !quote)) return homeRenderDeliveryLocationStep(checkout);
    const fee = delivery ? (quote ? homeCalculateDeliveryFee(checkout) : null) : 0;
    const subtotal = selfOrderSubtotal();
    const total = fee == null ? null : subtotal + fee;
    const pickupTime = checkout.pickupTime || "Secepatnya";
    const pickupNow = checkout.pickupTiming !== "scheduled" && !/^\d{2}:\d{2}$/.test(pickupTime);
    const errors = homeCheckoutErrors || {};
    const finishLabel = selfOrderSubmitting ? "Mengirim pesanan..." : "Buat Pesanan";
    const serviceStrip = delivery
      ? `<section class="customer-home-delivery-heading"><span class="customer-home-delivery-heading-icon" aria-hidden="true">${window.FresinGateway?.checkoutServiceArt?.("delivery") || homeDeliveryIconSvg()}</span><div><strong>Diantar (Delivery)</strong><small>Diantar oleh driver ke alamatmu</small></div></section>`
      : window.FresinGateway?.serviceStrip ? window.FresinGateway.serviceStrip("pickup", { change: false, checkout: true }) : "";
    const pickupHeader = serviceStrip || `<div class="fresin-service-strip is-pickup is-checkout-header"><span><span class="fresin-service-strip-icon">${homeTakeawayIconSvg()}</span><span class="fresin-service-strip-copy">Ambil di Outlet <small>mengambil sendiri pesanan di outlet</small></span></span></div>`;
    return `
      <main class="self-order-main payment customer-home-checkout">
        <section class="self-order-payment-shell customer-home-checkout-shell ${method === "PICKUP_PREORDER" ? "has-service-header" : ""}">
          ${method === "PICKUP_PREORDER" ? pickupHeader : ""}
          <div class="self-order-checkout">
            ${method === "PICKUP_PREORDER" ? "" : serviceStrip || `<section class="customer-home-service-strip ${method === "DELIVERY" ? "delivery" : "pickup"}">
              <span class="customer-home-service-icon ${method === "DELIVERY" ? "delivery" : "pickup"}">${method === "DELIVERY" ? homeDeliveryIconSvg() : homeTakeawayIconSvg()}</span>
              <div class="customer-home-service-copy">
                <strong>${method === "DELIVERY" ? "Delivery" : "Ambil Sendiri"}</strong>
                <small>${method === "DELIVERY" ? "Diantar oleh driver (dikenakan Ongkir)" : "Ambil pesanan langsung di outlet"}</small>
              </div>
            </section>`}
            <div class="customer-home-field-grid">
              <label class="self-order-customer-field ${errors.Name ? "invalid" : ""}"><span class="sr-only">Nama Penerima</span><input id="customerHomeName" autocomplete="name" value="${homeInputValue("customerHomeName", "name")}" placeholder="Nama penerima" oninput="CustomerOrder.captureCheckout('Name')" ${homeCheckoutInvalidAttrs("Name")} />${homeCheckoutFieldError("Name")}</label>
            </div>
            ${method === "PICKUP_PREORDER" ? `<section class="customer-home-pickup-timing" aria-labelledby="customerHomePickupHeading">
              <div class="customer-home-pickup-heading">
                <span class="customer-home-pickup-clock" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none"><circle cx="16" cy="16" r="11" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M16 9v7l4 2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M7 4 4 7m21-3 3 3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></span>
                <strong id="customerHomePickupHeading">Jam pengambilan</strong>
              </div>
              <div class="customer-home-timing-options" role="group" aria-label="Waktu pengambilan">
                <button type="button" aria-pressed="${pickupNow}" onclick="CustomerOrder.setPickupTiming('now')">Segera</button>
                <button type="button" aria-pressed="${!pickupNow}" onclick="CustomerOrder.setPickupTiming('scheduled')">Pilih jam</button>
              </div>
              ${pickupNow ? '<small>Disiapkan secepatnya setelah diterima kasir.</small>' : `<label class="self-order-customer-field ${errors.PickupTime ? "invalid" : ""}"><span class="sr-only">Pilih jam pengambilan</span><span class="customer-home-pickup-time-row"><input id="customerHomePickupTime" type="time" value="${/^\d{2}:\d{2}$/.test(pickupTime) ? homeEscape(pickupTime) : ""}" onclick="CustomerOrder.openPickupTimePicker()" oninput="CustomerOrder.captureCheckout('PickupTime')" ${homeCheckoutInvalidAttrs("PickupTime")} /><span class="customer-home-pickup-zone">WIB</span></span>${homeCheckoutFieldError("PickupTime")}</label>`}
            </section>` : ""}
            <label class="wide"><span class="sr-only">Catatan Pesanan</span><textarea id="customerHomeNote" placeholder="Catatan pesanan (opsional)" oninput="CustomerOrder.captureCheckout()">${homeInputValue("customerHomeNote", "note")}</textarea></label>
          </div>
        </section>
        ${homeRenderCheckoutItems()}
        ${homeRenderReview({ method, subtotal, fee, total, checkout, quote })}
        <button class="self-order-primary self-order-finish" type="button" onclick="CustomerOrder.createWaitingPayment()" ${selfOrderSubmitting ? `disabled aria-busy="true"` : delivery && !quote ? "disabled" : ""}>${homeEscape(finishLabel)}</button>
        ${selfOrderSubmitError ? `<p class="self-order-submit-error" role="alert">${homeEscape(selfOrderSubmitError)}</p>` : ""}
        ${homeRenderSupportContact()}
      </main>
    `;
  }

  function homeRenderCheckoutItems() {
    if (!Array.isArray(selfOrderCart) || !selfOrderCart.length) return "";
    return `<section class="customer-home-checkout-items" aria-labelledby="customerHomeItemsHeading">
      <header><div><h3 id="customerHomeItemsHeading">Pesananmu</h3></div><span>${selfOrderCart.reduce((sum, item) => sum + Number(item.qty || 0), 0)} item</span></header>
      <div class="customer-home-checkout-items-list">${selfOrderCart.map(item => {
        const product = typeof state !== "undefined" ? state.products?.find(product => product.id === item.productId) : null;
        const photo = typeof productImageOrToken === "function" ? productImageOrToken(product || item, "customer-home-checkout-item-photo", 420) : `<span class="customer-home-checkout-item-photo self-order-product-token">${homeEscape(String(item.name || "").slice(0, 2))}</span>`;
        const details = [item.variantLabel || item.variantName || item.variant, ...(item.addons || []).map(addon => `${selfOrderAddonDisplayName(addon)}${Number(addon.qty) > 1 ? ` ×${Number(addon.qty)}` : ""}`)].filter(Boolean).join(" · ");
        return `<article class="customer-home-checkout-item"><div class="customer-home-checkout-item-visual">${photo}<span>${Number(item.qty || 0)}×</span></div><div class="customer-home-checkout-item-copy"><strong>${homeEscape(item.name)}</strong>${details ? `<small>${homeEscape(details)}</small>` : ""}${item.note ? `<small>${homeEscape(item.note)}</small>` : ""}</div><b>${homeMoney(cartItemTotal(item))}</b></article>`;
      }).join("")}</div>
    </section>`;
  }

  function homeRenderReview({ method, subtotal, fee, total, checkout, quote }) {
    const totalOnly = method !== "DELIVERY";
    return `
      <section class="customer-home-review ${totalOnly ? "is-total-only" : ""}">
        ${totalOnly ? `<div class="customer-home-review-row"><span>Total Pesanan</span><strong>${homeMoney(subtotal)}</strong></div>` : ""}
        ${totalOnly ? "" : `
          <div class="customer-home-review-row"><span>Total Pesanan</span><strong>${homeMoney(subtotal)}</strong></div>
          <div class="customer-home-review-row"><span>Biaya Pengantaran</span><strong>${fee == null ? "—" : homeMoney(fee)}</strong></div>
          ${quote ? "" : '<p role="status">Tetapkan pin untuk menghitung ongkir.</p>'}
        `}
        <div class="customer-home-total-row"><span>Pembayaran</span><strong>${total == null ? "—" : homeMoney(total)}</strong></div>
      </section>
    `;
  }

  function homeValidateCheckout(checkout) {
    const errors = {};
    if (!String(checkout.name || "").trim()) errors.Name = "Nama penerima wajib diisi.";
    if (!String(checkout.phone || "").trim()) errors.Phone = "Nomor WhatsApp wajib diisi.";
    if (checkout.method === "PICKUP_PREORDER" && checkout.pickupTime && checkout.pickupTime !== "Secepatnya"
      && !/^([01]\d|2[0-3]):[0-5]\d$/.test(checkout.pickupTime)) errors.PickupTime = "Jam pengambilan tidak valid.";
    if (checkout.method === "PICKUP_PREORDER" && checkout.pickupTiming === "scheduled" && !checkout.pickupTime)
      errors.PickupTime = "Pilih jam pengambilan atau pilih Segera.";
    if (checkout.method === "DELIVERY" && !homeHasPinnedLocation(checkout)) errors.Location = "Pilih pin lokasi pengantaran.";
    if (checkout.method === "DELIVERY" && String(checkout.locationStatus || "") === "adjusted") errors.Location = "Tekan Tetapkan Lokasi setelah menggeser pin.";
    if (checkout.method === "DELIVERY" && !String(checkout.addressNote || "").trim()) errors.AddressNote = "Patokan alamat wajib diisi.";
    if (checkout.method === "DELIVERY") {
      const outlet = homeDeliveryConfig();
      if (outlet.storeLatitude === null || outlet.storeLongitude === null) {
        errors.Location = "Lokasi outlet belum diatur. Pilih Ambil di toko atau hubungi outlet.";
      }
    }
    return errors;
  }

  function homeSetPickupTiming(timing) {
    CustomerOrder.captureCheckout();
    const checkout = homeCheckout();
    const now = timing !== "scheduled";
    homeSetCheckout({ pickupTiming: now ? "now" : "scheduled",
      pickupTime: now ? "Secepatnya" : (/^\d{2}:\d{2}$/.test(checkout.pickupTime || "") ? checkout.pickupTime : "") });
    homeClearCheckoutErrors(["PickupTime"]);
    render();
    if (!now) homeOpenPickupTimePicker();
  }

  function homeOpenPickupTimePicker() {
    const input = document.getElementById("customerHomePickupTime");
    if (!input) return;
    try {
      if (typeof input.showPicker === "function") {
        input.showPicker();
        return;
      }
    } catch { /* Embedded browsers can require focus instead of showPicker. */ }
    input.focus();
  }

  async function homeCreateWaitingPayment() {
    if (selfOrderSubmitting) return;
    if (await window.FresinOnlineHours?.check() === false) return;
    if (selfOrderSubmitting) return;
    if (!state.cashSession.open) return toast("Kas belum dibuka. Minta bantuan staff.");
    if (!selfOrderCart.length) return toast("Keranjang masih kosong.");
    CustomerOrder.captureCheckout();
    const checkout = { method: "PICKUP_PREORDER", ...homeCheckout() };
    const validationErrors = homeValidateCheckout(checkout);
    if (Object.keys(validationErrors).length) {
      homeCheckoutErrors = validationErrors;
      homeCheckoutValidationAttempted = true;
      selfOrderSubmitError = "";
      render();
      return;
    }
    if (!canAttemptSupabaseSync()) {
      selfOrderSubmitError = "Pemesanan dari rumah membutuhkan koneksi internet. Periksa koneksi lalu coba lagi.";
      render();
      return;
    }
    const deliveryQuote = checkout.method === "DELIVERY" ? homeDeliveryQuote(checkout) : null;
    if (checkout.method === "DELIVERY" && !Number.isFinite(deliveryQuote?.distanceKm)) {
      homeSetCheckout({ deliveryStage: "location" });
      selfOrderSubmitError = "Hitung ulang rute pengantaran untuk melanjutkan.";
      render();
      return;
    }
    let renderedCompletion = false;
    homeResetCheckoutValidation();
    selfOrderSubmitError = "";
    selfOrderSubmitting = true;
    selfOrderSubmitStartedAt = Date.now();
    try {
      render();
      await new Promise(resolve => window.setTimeout(resolve, 0));
      const subtotal = selfOrderSubtotal();
      const deliveryFee = deliveryQuote ? homeCalculateDeliveryFee(checkout) : 0;
      const total = subtotal + deliveryFee;
      const orderCreatedAt = await getSupabaseServerTimeIso();
      const prefix = checkout.method === "DELIVERY" ? "D" : "P";
      const number = await homeGenerateNumber(prefix);
      const mapsUrl = homeGoogleMapsUrl(checkout);
      const latitude = homeCoordinate(checkout.latitude);
      const longitude = homeCoordinate(checkout.longitude);
      const pickupTime = checkout.method === "PICKUP_PREORDER" ? (checkout.pickupTime || "Secepatnya") : "";
      const noteParts = [
        String(checkout.note || "").trim()
      ].filter(Boolean);
      const orderItems = tagOrderBatchItems(selfOrderCart.map(item => ({ ...item })), 1, checkout.note || "", orderCreatedAt);
      const order = {
        id: uid(),
        number,
        source: "Self Order",
        type: checkout.method === "DELIVERY" ? "Delivery" : "Take Away",
        customerOrderType: checkout.method,
        orderMode: checkout.method,
        customerOrderStatus: checkout.method === "DELIVERY" ? "SEARCHING_DRIVER" : "WAITING_ACCEPTANCE",
        publicOrderToken: homeGenerateToken(),
        customer: checkout.name,
        customerPhone: checkout.phone,
        pickupTime,
        deliveryAddress: checkout.method === "DELIVERY" ? "Pin lokasi Google Maps" : "",
        deliveryNote: checkout.method === "DELIVERY" ? checkout.addressNote : "",
        deliveryLocation: checkout.method === "DELIVERY" ? mapsUrl : "",
        deliveryLatitude: checkout.method === "DELIVERY" ? latitude : null,
        deliveryLongitude: checkout.method === "DELIVERY" ? longitude : null,
        deliveryDistanceMeters: deliveryQuote?.distanceMeters ?? null,
        serviceInfo: checkout.method === "DELIVERY" ? "Delivery" : homeParams().search.get("origin") === "outlet" ? "Takeaway Outlet" : "Takeaway-Rumah",
        note: noteParts.join("\n"),
        status: "Pesanan Baru",
        paymentStatus: "Belum dibayar",
        paymentMethod: checkout.method === "DELIVERY" ? "Bayar ke Kurir" : "Bayar di Outlet",
        paymentProvider: checkout.method === "DELIVERY" ? "courier_cash" : "cash_at_outlet",
        paymentReference: "",
        receivedAmount: 0,
        changeAmount: 0,
        printReceipt: false,
        items: orderItems,
        subtotal,
        discount: 0,
        tax: 0,
        serviceFee: 0,
        deliveryFee,
        deliveryDistanceKm: deliveryQuote?.distanceKm ?? null,
        grandTotal: total,
        createdAt: orderCreatedAt,
        updatedAt: orderCreatedAt,
        confirmedAt: null,
        preparedAt: null,
        readyAt: null,
        completedAt: null,
        cancelledAt: null,
        preparedItems: {},
        pendingPushEventType: ""
      };
      if (checkout.method === "DELIVERY") homeStartDriverSearchSession(order, Date.parse(orderCreatedAt) || Date.now());
      if (!homeIsPayLaterOrder(order)) PaymentService.createPayment(order);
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
        selfOrderSubmitError = order.syncError === "Nomor pesanan sudah digunakan. Silakan coba lagi."
          ? order.syncError : "Gagal membuat pesanan, cek koneksi lalu coba lagi.";
        return;
      }
      if (!homeIsPayLaterOrder(order)) await homeSyncOrderExtras(order);
      audit("Customer order dibuat", `${order.number} ${order.customer} ${homeMoney(homeOrderTotal(order))}`);
      selfOrderCart = [];
      saveSelfOrderCart();
      sessionStorage.removeItem(HOME_CHECKOUT_KEY);
      sessionStorage.removeItem("self_order_customer");
      sessionStorage.removeItem("self_order_checkout_note");
      homeSaveActiveOrder(order);
      window.FresinGateway?.rememberOrder?.(order, homeOrderKind(order) === "DELIVERY" ? "delivery" : "pickup", homeOrderTotal(order));
      sessionStorage.setItem("customer_home_last_token", order.publicOrderToken);
      sessionStorage.setItem("self_order_step", "success");
      pushSelfOrderHistory("success");
      saveState();
      rotateLimitedStockReservationToken("Self Order");
      await loadMasterDataFromSupabase({ reason: "customer-home-submit", force: true, silent: true });
      broadcastRealtimeEvent("orders");
      broadcastRealtimeEvent("products");
      render();
      renderedCompletion = true;
    } catch (error) {
      console.error("Customer order submit failed", error);
      selfOrderSubmitError = error?.userMessage || "Gagal membuat pesanan, cek koneksi lalu coba lagi.";
    } finally {
      selfOrderSubmitting = false;
      selfOrderSubmitStartedAt = 0;
      if (!renderedCompletion) render();
    }
  }

  async function homeSyncOrderExtras(order) {
    if (!order?.supabaseId || !supabaseReadable()) return false;
    const gatewayPayload = homePaymentGatewayPayload(order);
    const payload = {
      customer_order_type: homeOrderKind(order),
      customer_order_status: order.customerOrderStatus || "",
      customer_phone: order.customerPhone || "",
      pickup_time: order.pickupTime || null,
      delivery_address: order.deliveryAddress || "",
      delivery_note: order.deliveryNote || "",
      delivery_location: order.deliveryLocation || "",
      delivery_latitude: order.deliveryLatitude,
      delivery_longitude: order.deliveryLongitude,
      payment_provider: order.paymentProvider || "",
      payment_reference: order.paymentReference || "",
      payment_gateway_transaction_id: order.paymentGatewayTransactionId || "",
      payment_gateway_status: order.paymentGatewayStatus || "",
      payment_qr_url: order.paymentQrUrl || "",
      payment_expiry_time: order.paymentExpiryTime || null,
      public_order_token: order.publicOrderToken || "",
      driver_id: order.driverId || ""
    };
    if (Object.keys(gatewayPayload).length) payload.payment_gateway_payload = gatewayPayload;
    let nextPayload = { ...payload };
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const { error } = await supabaseClient.from("orders").update(nextPayload).eq("id", order.supabaseId);
      if (!error) return true;
      if (!isSupabaseMissingRelationOrColumnError(error)) {
        console.warn("Customer order extra sync failed", error);
        return false;
      }
      const column = typeof missingSchemaColumnName === "function" ? missingSchemaColumnName(error) : "";
      if (column && Object.prototype.hasOwnProperty.call(nextPayload, column)) {
        delete nextPayload[column];
        continue;
      }
      return false;
    }
    return false;
  }

  function homeCustomerStatus(order) {
    const stored = String(order.customerOrderStatus || "").trim();
    const lifecycle = homeLifecycleCustomerStatus(order);
    if (stored === "CANCELLED" || order.cancelledAt || /^(batal|dibatalkan)$/i.test(String(order.status || "").trim())) {
      return "CANCELLED";
    }
    if (homeIsPayLaterOrder(order)) {
      if (homeOrderKind(order) === "DELIVERY") return homePreferAdvancedCustomerStatus(stored, lifecycle) || "SEARCHING_DRIVER";
      return lifecycle || (order.confirmedAt ? "ACCEPTED" : "WAITING_ACCEPTANCE");
    }
    if (homeOrderKind(order) === "DELIVERY") {
      if (!homeIsPaid(order)) return homePreferAdvancedCustomerStatus(stored === "WAITING_PAYMENT" ? "" : stored, lifecycle) || "SEARCHING_DRIVER";
    }
    if (!homeIsPaid(order)) return "WAITING_PAYMENT";
    if (stored && stored !== "WAITING_PAYMENT") return homePreferAdvancedCustomerStatus(stored, lifecycle);
    if (lifecycle) return lifecycle;
    if (homeOrderKind(order) === "DELIVERY") return "SEARCHING_DRIVER";
    return String(order.pickupTime || "").toLowerCase() === "secepatnya" ? "PREPARING" : "SCHEDULED";
  }

  async function homeMarkPaid() {
    const order = homeCurrentOrder();
    if (!order || !homeIsDevelopmentPayment()) return;
    await homeApplyPaidState(order, {
      method: "Mock QRIS",
      provider: homePaymentProvider(),
      referencePrefix: "MOCK",
      breakdownLabel: "Mock"
    });
  }

  async function homeMarkTemporaryDummyPaid() {
    const order = homeCurrentOrder();
    if (!homeCanUseTemporaryDummyPayment(order)) return;
    await homeApplyPaidState(order, {
      method: "Dummy QRIS",
      provider: "manual_test",
      referencePrefix: "DUMMY-TEST",
      breakdownLabel: "ManualTest",
      gatewayStatus: "manual_test_paid"
    });
  }

  async function homeApplyPaidState(order, options = {}) {
    if (!order || homeIsPaid(order) || homeIsPayLaterOrder(order)) return;
    const now = new Date().toISOString();
    const currentCustomerStatus = homeCustomerStatus(order);
    order.paymentStatus = "Lunas";
    order.paymentMethod = options.method || "QRIS";
    order.paymentProvider = options.provider || homePaymentProvider();
    order.paymentReference = order.paymentReference || `${options.referencePrefix || "MANUAL"}-${order.number}`;
    order.paymentGatewayStatus = options.gatewayStatus || order.paymentGatewayStatus || "manual_paid";
    order.paymentBreakdown = { QRIS: homeOrderTotal(order), [options.breakdownLabel || "Manual"]: homeOrderTotal(order) };
    order.paidAt = now;
    order.confirmedAt = now;
    order.updatedAt = now;
    order.customerOrderStatus = homeOrderKind(order) === "DELIVERY"
      ? (HOME_DELIVERY_PAYMENT_READY_STATUSES.includes(currentCustomerStatus) ? currentCustomerStatus : "SEARCHING_DRIVER")
      : (String(order.pickupTime || "").toLowerCase() === "secepatnya" ? "PREPARING" : "SCHEDULED");
    order.pendingPushEventType = homeCustomerStatus(order) === "SCHEDULED" || homeCustomerStatus(order) === "SEARCHING_DRIVER" ? "" : "new_order";
    saveState();
    await syncOrderToSupabase(order, { silent: true });
    await homeSyncOrderExtras(order);
    broadcastRealtimeEvent("orders");
    render();
  }

  async function homeSetStatus(status) {
    const order = homeCurrentOrder();
    if (!order || homeIsPayLaterOrder(order) || !homeIsDevelopmentPayment()) return;
    const now = new Date().toISOString();
    order.customerOrderStatus = status;
    order.updatedAt = now;
    if (status === "DRIVER_ASSIGNED") {
      order.driverId = "MOCK_DRIVER";
      order.driverName = HOME_CONFIG.driverName;
      order.driverWhatsapp = HOME_CONFIG.driverWhatsapp;
      order.driverSearchMatchedAt = now;
      order.driverSearchExpiredAt = "";
      order.status = "Pesanan Baru";
      order.pendingPushEventType = homeIsPaid(order) ? "new_order" : "";
    }
    if (status === "PREPARING") {
      order.status = "Sedang Disiapkan";
      order.preparedAt = order.preparedAt || now;
      order.pendingPushEventType = homeIsPaid(order) ? (order.pendingPushEventType || "new_order") : "";
    }
    if (status === "READY" || status === "READY_FOR_PICKUP") {
      order.status = "Siap Diambil";
      order.readyAt = order.readyAt || now;
    }
    if (status === "DELIVERING") order.status = "Pesanan Diantar";
    if (status === "COMPLETED") {
      order.status = "Selesai";
      order.completedAt = order.completedAt || now;
    }
    saveState();
    await syncOrderToSupabase(order, { silent: true });
    await homeSyncOrderExtras(order);
    broadcastRealtimeEvent("orders");
    render();
  }

  async function homeRetryDriverSearch() {
    const order = homeCurrentOrder();
    if (!order || homeOrderKind(order) !== "DELIVERY" || homeIsPaid(order)) return;
    homeStartDriverSearchSession(order);
    saveState();
    if (homeIsPayLaterOrder(order)) {
      homeQueueDriverSearchSync(order);
      render();
      return;
    }
    await syncOrderToSupabase(order, { silent: true });
    await homeSyncOrderExtras(order);
    broadcastRealtimeEvent("orders");
    render();
  }

  function homeScheduleDriverSearchTick() {
    if (homeDriverSearchTickTimer) {
      window.clearTimeout(homeDriverSearchTickTimer);
      homeDriverSearchTickTimer = null;
    }
    if (!homeIsMode() || document.hidden) return;
    if (selfOrderStep() !== "success") return;
    const order = homeCurrentOrder();
    if (!order || homeOrderKind(order) !== "DELIVERY") return;
    if (homeStatusNeedsRefresh) {
      homeRefreshActiveOrderFromSupabase();
      return;
    }
    if (homeIsPaid(order)) return;
    homeEnsureDriverSearchSession(order);
    if (homeCustomerStatus(order) !== "SEARCHING_DRIVER") return;
    const remainingMs = homeDriverSearchRemainingMs(order);
    homeDriverSearchTickTimer = window.setTimeout(() => {
      homeDriverSearchTickTimer = null;
      const activeOrder = homeCurrentOrder();
      if (activeOrder) homeEnsureDriverSearchSession(activeOrder);
      render();
    }, Math.max(250, Math.min(1000, remainingMs + 25)));
  }

  function homeStatusLabel(order) {
    const status = homeCustomerStatus(order);
    const labels = {
      WAITING_PAYMENT: "Menunggu Pembayaran",
      WAITING_ACCEPTANCE: "Menunggu Kasir",
      ACCEPTED: "Diterima Kasir",
      CANCELLED: "Dibatalkan",
      SCHEDULED: "Pesanan Dijadwalkan",
      SEARCHING_DRIVER: "Mencari Driver",
      NO_DRIVER_AVAILABLE: "Driver Belum Tersedia",
      DRIVER_ASSIGNED: "Driver Ditemukan",
      PREPARING: "Sedang Disiapkan",
      READY: "Siap Diambil",
      READY_FOR_PICKUP: "Siap Diambil Driver",
      PICKED_UP: "Diambil Driver",
      DELIVERING: "Pesanan Diantar",
      COMPLETED: "Selesai",
      PAYMENT_EXPIRED: "Pembayaran Kedaluwarsa"
    };
    return labels[status] || status || "-";
  }

  function homeProgress(order) {
    const status = homeCustomerStatus(order);
    const delivery = homeOrderKind(order) === "DELIVERY";
    const paid = homeIsPaid(order);
    const completed = status === "COMPLETED";
    const driverFound = ["DRIVER_ASSIGNED", "PREPARING", "READY_FOR_PICKUP", "PICKED_UP", "DELIVERING", "COMPLETED"].includes(status);
    const driverUnavailable = status === "NO_DRIVER_AVAILABLE";
    const preparing = ["PREPARING", "READY_FOR_PICKUP", "PICKED_UP", "DELIVERING", "COMPLETED"].includes(status);
    const delivering = ["DELIVERING", "COMPLETED"].includes(status);
    const processing = paid && !completed;
    if (delivery) {
      const paymentReady = homeDeliveryCanPay(order);
      const steps = [
        ["driver", driverFound ? "Driver ditemukan" : driverUnavailable ? "Driver belum tersedia" : "Mencari driver", driverFound ? "Driver ditemukan sebelum pembayaran dibuka. Selesaikan pembayaran agar pesanan masuk ke outlet." : driverUnavailable ? "Belum ada driver yang menerima. Kamu bisa mencoba mencari driver lagi." : "Kami sedang mencarikan driver yang tersedia. Pembayaran akan tersedia setelah driver ditemukan.", driverFound || status === "SEARCHING_DRIVER" || status === "NO_DRIVER_AVAILABLE" || !paymentReady, driverFound ? "✓" : "1"],
        ["payment", paid ? "Pembayaran diterima" : paymentReady ? "Menunggu pembayaran" : "Menunggu driver", paid ? "Pembayaran berhasil dikonfirmasi. Pesananmu sudah masuk ke sistem outlet." : paymentReady ? "Selesaikan pembayaran agar pesanan diproses oleh outlet." : "Pembayaran tersedia setelah driver ditemukan.", paid || paymentReady, paid ? "✓" : "2"],
        ["prepare", preparing ? "Pesanan disiapkan" : "Menunggu disiapkan", preparing ? "Outlet sudah menyiapkan pesanan. Driver akan mengambil order dari outlet untuk diantar ke alamat tujuan." : "Pesanan akan mulai disiapkan setelah order diterima outlet dan driver sudah masuk ke alur pengantaran.", preparing, preparing ? "✓" : "3"],
        ["deliver", "Pesanan diantar", delivering ? "Driver sedang mengantar pesanan ke alamat tujuan. Siapkan penerima dan pantau WhatsApp jika ada kendala." : "Status ini aktif setelah driver mengambil pesanan dari outlet.", delivering, delivering ? "✓" : "4"],
        ["done", "Selesai", completed ? "Pesanan sudah sampai di alamat tujuan. Terima kasih sudah memesan." : "Tunggu sampai pesanan sampai di alamat tujuan. Status akan berubah selesai setelah driver menyelesaikan pengantaran.", completed, completed ? "✓" : "5"]
      ];
      const activeStep = [...steps].reverse().find(([, , , active]) => active) || steps[0];
      return `
        <div class="customer-home-progress-wrap">
          <div class="customer-home-progress customer-home-statusbar is-delivery ${paid ? "is-paid" : ""} ${processing ? "is-processing" : ""} ${completed ? "is-completed" : ""}" aria-label="Status pesanan">
            ${steps.map(([id, label, description, active, icon]) => `
              <span class="${active ? "active" : ""}" data-step="${homeEscape(id)}" title="${homeEscape(description)}">
                <i aria-hidden="true">${homeEscape(icon)}</i>
                <b>${homeEscape(label)}</b>
              </span>
            `).join("")}
          </div>
          <div class="customer-home-progress-detail">
            <p>${homeEscape(activeStep[2])}</p>
          </div>
        </div>
      `;
    }
    const processText = delivery
      ? (status === "SEARCHING_DRIVER" || status === "NO_DRIVER_AVAILABLE"
        ? "Mencari driver"
        : status === "DRIVER_ASSIGNED"
          ? "Driver ditemukan"
          : status === "DELIVERING"
            ? "Pesanan diantar"
            : "Pesanan diproses")
      : (status === "READY" ? "Siap diambil" : "Diproses");
    const processDescription = delivery
      ? (status === "DELIVERING"
        ? "Driver sedang mengantar pesanan ke alamat tujuan."
        : status === "DRIVER_ASSIGNED"
          ? "Driver sudah ditugaskan untuk pesananmu."
          : status === "SEARCHING_DRIVER" || status === "NO_DRIVER_AVAILABLE"
            ? "Kami sedang mencarikan driver."
            : "Pesanan masuk antrean setelah pembayaran diterima.")
      : (status === "READY"
        ? "Pesanan sudah bisa diambil di outlet."
        : "Pesanan masuk antrean setelah pembayaran diterima.");
    const steps = [
      ["payment", paid ? "Pembayaran diterima" : "Menunggu pembayaran", paid ? "Pembayaran berhasil dikonfirmasi." : "Selesaikan pembayaran agar pesanan diproses.", true, paid ? "✓" : "1"],
      ["process", processing ? processText : "Menunggu diproses", processing ? processDescription : "Pesanan diproses setelah pembayaran diterima.", paid, processing ? "✓" : "2"],
      ["done", "Selesai", completed ? "Pesanan sudah selesai." : delivery ? "Tunggu sampai pesanan sampai di alamat." : "Tunggu sampai pesanan siap diambil.", completed, completed ? "✓" : "3"]
    ];
    const activeStep = [...steps].reverse().find(([, , , active]) => active) || steps[0];
    return `
      <div class="customer-home-progress-wrap">
        <div class="customer-home-progress customer-home-statusbar ${paid ? "is-paid" : ""} ${processing ? "is-processing" : ""} ${completed ? "is-completed" : ""}" aria-label="Status pesanan">
          ${steps.map(([id, label, description, active, icon]) => `
            <span class="${active ? "active" : ""}" data-step="${homeEscape(id)}" title="${homeEscape(description)}">
              <i aria-hidden="true">${homeEscape(icon)}</i>
              <b>${homeEscape(label)}</b>
            </span>
          `).join("")}
        </div>
        <div class="customer-home-progress-detail">
          <p>${homeEscape(activeStep[2])}</p>
        </div>
      </div>
    `;
  }

  function homeCashProgress(order) {
    const status = homeCustomerStatus(order);
    const accepted = Boolean(order.confirmedAt || order.preparedAt || ["PREPARING", "READY", "READY_FOR_PICKUP", "DELIVERING", "COMPLETED"].includes(status));
    const processing = Boolean(order.preparedAt || ["PREPARING", "READY", "READY_FOR_PICKUP", "DELIVERING", "COMPLETED"].includes(status));
    const completed = status === "COMPLETED";
    if (homeOrderKind(order) !== "DELIVERY") return window.SOTakeaway.renderProgress({ paid: homeIsPaid(order), expired: false, accepted, processing, completed });
    const matched = Boolean(order.driverId || !["SEARCHING_DRIVER", "NO_DRIVER_AVAILABLE"].includes(status));
    const prepared = Boolean(order.readyAt || ["READY", "READY_FOR_PICKUP", "PICKED_UP", "DELIVERING", "COMPLETED"].includes(status));
    const collected = ["PICKED_UP", "DELIVERING", "COMPLETED"].includes(status);
    const steps = [["Driver", matched], ["Disiapkan", prepared], ["Menjemput", collected], ["Diantar", completed], ["Selesai", completed]];
    const nextStep = steps.findIndex(([, done]) => !done);
    const currentStep = nextStep < 0 ? steps.length - 1 : nextStep;
    return `<div class="customer-home-progress customer-home-statusbar is-delivery" aria-label="Status pesanan">${steps.map(([label], index) => {
      const done = completed || index < currentStep;
      const current = !completed && index === currentStep;
      return `<span class="${done ? "done" : current ? "active current" : ""}" ${current ? 'aria-current="step"' : ""}><i aria-hidden="true">${done ? "✓" : index + 1}</i><b>${label}</b></span>`;
    }).join("")}</div>`;
  }

  function homeRenderCashStatus(order) {
    const status = homeCustomerStatus(order);
    const delivery = homeOrderKind(order) === "DELIVERY";
    const cancelled = status === "CANCELLED";
    const note = cancelled ? (order.cancelReason || "Pesanan dibatalkan.")
      : status === "COMPLETED" ? (delivery ? "Pesanan selesai. Terima kasih sudah memesan." : "Pesanan selesai, silakan ambil ke outlet segera ya.")
      : status === "DELIVERING" ? "Kurir sedang mengantar pesananmu."
      : ["READY", "READY_FOR_PICKUP"].includes(status) ? (delivery ? "Pesanan siap diambil kurir." : "Pesanan siap diambil di outlet.")
      : status === "PREPARING" ? "Pesanan sedang disiapkan oleh dapur."
      : delivery && status === "SEARCHING_DRIVER" ? "Sedang mencari kurir untuk pesananmu."
      : status === "NO_DRIVER_AVAILABLE" ? "Belum ada kurir yang menerima pesanan."
      : delivery ? (order.confirmedAt ? "Pesananmu sudah diteruskan ke dapur." : "Menunggu kurir memproses pesananmu.")
      : order.confirmedAt ? "Kasir sudah menerima pesananmu." : "Menunggu kasir menerima pesananmu.";
    const paymentCopy = delivery ? "Bayar ke kurir" : homeIsPaid(order) ? "Lunas" : "Bayar saat ambil di outlet";
    return `<main class="self-order-main success so-takeaway-success customer-home-cash-status${delivery ? " is-delivery" : ""}">
      <section class="self-order-success-card so-takeaway-status-card ${homeIsPaid(order) ? "is-paid" : "is-pending"}">
        ${window.SOTakeaway.renderHero({ title: cancelled ? "Pesanan dibatalkan" : delivery && status === "COMPLETED" ? "Pesanan terkirim" : "Pesanan berhasil dibuat", note: "", tone: cancelled ? "cancelled" : "waiting" })}
        ${window.SOTakeaway.renderDetails({ number: order.number, customer: order.customer, total: homeOrderTotal(order), order, paymentCopy })}
        ${!cancelled && delivery && ["SEARCHING_DRIVER", "NO_DRIVER_AVAILABLE"].includes(status) ? homeRenderDriverSearchPanel(order) : ""}
        <section class="customer-home-progress-card" aria-label="Status pesanan terkini">
          ${cancelled ? "" : homeCashProgress(order)}
          <p class="customer-home-current-status ${cancelled ? "is-cancelled" : ""}" role="status" aria-live="polite">${cancelled ? '<strong>Keterangan pembatalan</strong>' : ""}<span>${homeEscape(note)}</span></p>
        </section>
        ${delivery ? homeDriverCard(order) : ""}
        ${window.SOTakeaway.renderSuccessActions("CustomerOrder.startNewOrder()")}
      </section>${homeRenderSupportContact()}</main>`;
  }

  function homeDetailedProgress(order) {
    const status = homeCustomerStatus(order);
    const delivery = homeOrderKind(order) === "DELIVERY";
    const steps = delivery
      ? [
        ["SEARCHING_DRIVER", "Mencari driver"],
        ["DRIVER_ASSIGNED", "Driver ditemukan"],
        ["WAITING_PAYMENT", "Pembayaran berhasil"],
        ["PREPARING", "Pesanan disiapkan"],
        ["READY_FOR_PICKUP", "Siap diambil driver"],
        ["DELIVERING", "Pesanan diantar"],
        ["COMPLETED", "Selesai"]
      ]
      : [
        ["WAITING_PAYMENT", "Pesanan dikonfirmasi"],
        ["SCHEDULED", "Pesanan dijadwalkan"],
        ["PREPARING", "Sedang disiapkan"],
        ["READY", "Siap diambil"],
        ["COMPLETED", "Selesai"]
      ];
    const activeIndex = Math.max(0, steps.findIndex(([id]) => id === status));
    return `
      <div class="customer-home-progress">
        ${steps.map(([id, label], index) => {
          const done = homeIsPaid(order) && index < activeIndex;
          const active = homeIsPaid(order) ? index === activeIndex : index === 0;
          return `<span class="${done ? "done" : active ? "active" : ""}"><i>${done ? "✓" : active ? "●" : "○"}</i><b>${homeEscape(label)}</b></span>`;
        }).join("")}
      </div>
    `;
  }

  function homePaymentPage(order) {
    const payment = PaymentService.createPayment(order);
    if (!homeIsPaid(order) && payment.provider === "duitku" && homePaymentNeedsRefresh(order) && !payment.error && !payment.loading) {
      window.setTimeout(() => PaymentService.ensurePayment(order), 0);
    }
    return `
      <section class="customer-home-payment-card">
        <div class="customer-home-total-row"><span>Total Pembayaran</span><strong>${homeMoney(payment.amount)}</strong></div>
        ${PaymentQRCode(payment)}
        ${homeCanUseTemporaryDummyPayment(order) ? `
          <div class="customer-home-dummy-panel">
            <small>Testing sementara integrasi QRIS</small>
            <strong>Hanya untuk order bertanda TEST DRIVER.</strong>
            <button class="self-order-primary" type="button" onclick="CustomerOrder.dummyPaymentSuccess()">Anggap Terbayar untuk Test</button>
          </div>
        ` : ""}
      </section>
    `;
  }

  function homeOrderItemTotal(item) {
    if (typeof cartItemTotal === "function") return cartItemTotal(item);
    const addonsTotal = (item?.addons || []).reduce((sum, addon) => sum + Number(addon.price || 0) * Number(addon.qty || 0), 0);
    return (Number(item?.price || 0) * Number(item?.qty || 0)) + addonsTotal;
  }

  function homeOrderSummaryCard(order) {
    const kind = homeOrderKind(order);
    const items = order?.items || order?.cart || [];
    return `
      <div class="self-order-success-detail customer-home-order-summary">
        <span><b>Nomor pesanan</b><strong>${homeEscape(order?.number || "-")}</strong></span>
        <span><b>Layanan</b><strong>${kind === "DELIVERY" ? "Delivery" : "Ambil Sendiri"}</strong></span>
        <span class="customer-home-order-summary-total">
          <b>Total Pembayaran</b><strong>${homeMoney(homeOrderTotal(order))}</strong>
        </span>
        <details class="customer-home-payment-breakdown">
          <summary><span>Lihat detail</span></summary>
          <div>
            ${items.length ? items.map(item => `
              <span class="customer-home-payment-breakdown-item">
                <b>${Number(item.qty || 0)}x ${homeEscape(item.name || "Produk")}</b>
                <strong>${homeMoney(homeOrderItemTotal(item))}</strong>
              </span>
            `).join("") : `<span class="customer-home-payment-breakdown-item"><b>Pesanan</b><strong>${homeMoney(homeOrderSubtotal(order))}</strong></span>`}
            ${kind === "DELIVERY" ? `<span class="customer-home-payment-breakdown-fee"><b>Ongkir</b><strong>${homeMoney(homeDeliveryFee(order))}</strong></span>` : ""}
            <span class="customer-home-payment-breakdown-grand"><b>Total</b><strong>${homeMoney(homeOrderTotal(order))}</strong></span>
          </div>
        </details>
      </div>
    `;
  }

  function homeDriverCard(order) {
    if (homeOrderKind(order) !== "DELIVERY" || !["DRIVER_ASSIGNED", "PREPARING", "READY_FOR_PICKUP", "PICKED_UP", "DELIVERING", "COMPLETED"].includes(homeCustomerStatus(order))) return "";
    const driverName = order.driverName || HOME_CONFIG.driverName;
    const phone = String(order.driverWhatsapp || HOME_CONFIG.driverWhatsapp || "").replace(/[^0-9]/g, "");
    const text = encodeURIComponent(`Halo Kak ${driverName}, saya customer pesanan ${order.number}.`);
    return `
      <div class="customer-home-driver-card">
        <div class="customer-home-driver-main">
          <span class="customer-home-driver-avatar" aria-hidden="true"><svg viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="45" cy="44" r="35" fill="#fff0d6"/>
            <path d="M16 43a31 31 0 0 1 46-26" stroke="#d6ae6a" stroke-width="1.5" stroke-dasharray="3 4" stroke-linecap="round"/>
            <path d="M24 78c1-15 9-23 22-23s21 8 22 23" fill="#dfb16b" stroke="#a1763e" stroke-width="2"/>
            <path d="m37 59 9 9 9-9m-9 9v10" stroke="#fff9ec" stroke-width="3" stroke-linecap="round"/>
            <path d="M31 36h30v11c0 10-7 17-15 17s-15-7-15-17V36Z" fill="#fff9ec" stroke="#a1763e" stroke-width="2"/>
            <path d="M28 38v-6a18 18 0 0 1 36 0v6H28Z" fill="#c69a59" stroke="#a1763e" stroke-width="2"/>
            <path d="M46 15v12M28 38h36" stroke="#fff1d6" stroke-width="3" stroke-linecap="round"/>
            <path d="M39 46h1m12 0h1m-11 9c3 2 5 2 8 0" stroke="#a1763e" stroke-width="2" stroke-linecap="round"/>
            <circle cx="72" cy="67" r="14" fill="#eef4e4" stroke="#809951" stroke-width="2"/>
            <path d="m66 67 4 4 8-9" stroke="#5b8044" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
          </svg></span>
          <div>
            <small>Detail driver</small>
            <strong>${homeEscape(driverName)}</strong>
          </div>
          ${phone ? `
            <span class="customer-home-driver-contact">
              <small>Jika ada kendala pesanan</small>
              <a class="customer-home-driver-whatsapp" href="https://wa.me/${homeEscape(phone)}?text=${text}" target="_blank" rel="noopener">Hubungi Driver</a>
            </span>
          ` : ""}
        </div>
      </div>
    `;
  }

  function homeDevStatusButtons(order) {
    const delivery = homeOrderKind(order) === "DELIVERY";
    if (!homeIsDevelopmentPayment() || (!delivery && !homeIsPaid(order))) return "";
    const buttons = delivery && !homeIsPaid(order)
      ? [
        ["DRIVER_ASSIGNED", "Simulasi Driver Ditemukan"]
      ]
      : delivery
      ? [
        ["DRIVER_ASSIGNED", "Simulasi Driver Ditemukan"],
        ["PREPARING", "Simulasi Dapur Proses"],
        ["READY_FOR_PICKUP", "Siap Diambil Driver"],
        ["DELIVERING", "Pesanan Diantar"],
        ["COMPLETED", "Selesai"]
      ]
      : [
        ["PREPARING", "Simulasi Mulai Disiapkan"],
        ["READY", "Siap Diambil"],
        ["COMPLETED", "Selesai"]
      ];
    return `
      <div class="customer-home-dev-panel">
        <small>Development status simulator</small>
        ${buttons.map(([status, label]) => `<button class="self-order-secondary" type="button" onclick="CustomerOrder.setStatus('${status}')">${homeEscape(label)}</button>`).join("")}
      </div>
    `;
  }

  function homeRenderDriverSearchPanel(order) {
    const status = homeCustomerStatus(order);
    const expired = status === "NO_DRIVER_AVAILABLE";
    const remainingMs = homeDriverSearchRemainingMs(order);
    const progress = expired ? 100 : homeDriverSearchProgress(order);
    const radarMotion = new URLSearchParams(location.search).get("motion") === "off" ? "off" : "on";
    return `
      <section class="customer-home-driver-search-panel ${expired ? "is-expired" : ""}" data-motion="${radarMotion}" style="--driver-search-progress: ${progress}%;" aria-live="polite">
        <div class="customer-home-driver-search-visual" aria-hidden="true">
          ${expired ? `<span class="customer-home-driver-unavailable"><svg viewBox="0 0 112 104" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="52" cy="50" r="43" fill="#f7e8cd"/>
            <path d="M15 58a39 39 0 0 1 60-40" stroke="#d1aa6c" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="3 5"/>
            <path d="M26 87c1-17 11-26 26-26s25 9 26 26" fill="#e4b36b" stroke="#9b6c35" stroke-width="2" stroke-linejoin="round"/>
            <path d="m42 65 10 11 10-11M52 76v11" stroke="#fff8e9" stroke-width="3" stroke-linecap="round"/>
            <path d="M35 39h34v12c0 12-8 19-17 19s-17-7-17-19V39Z" fill="#fff8ea" stroke="#9b6c35" stroke-width="2"/>
            <path d="M32 43v-7a20 20 0 0 1 40 0v7H32Z" fill="#c38b45" stroke="#9b6c35" stroke-width="2"/>
            <path d="M52 17v14M32 43h40" stroke="#fff2d7" stroke-width="3" stroke-linecap="round"/>
            <path d="M45 52h1m12 0h1m-11 9h8" stroke="#9b6c35" stroke-width="2.5" stroke-linecap="round"/>
            <circle cx="83" cy="72" r="17" fill="#fffaf1" stroke="#bd8740" stroke-width="2"/>
            <path d="M76 72h14" stroke="#b57932" stroke-width="3" stroke-linecap="round"/>
          </svg></span>` : `<span class="customer-home-driver-radar"><i></i></span>`}
        </div>
        <div class="customer-home-driver-search-copy">
          <h3>${expired ? "Driver belum tersedia" : "Menghubungi driver terdekat"}</h3>
          <p class="customer-home-driver-search-chip">${expired ? "Belum ada driver yang menerima pesanan ini. Kamu bisa mencoba mencari driver lagi tanpa membuat pesanan baru." : homeIsPayLaterOrder(order) ? "Tunggu sebentar, kurir sedang menerima tawaran pengantaran." : "Tunggu sebentar, driver sedang menerima tawaran pengantaran. Halaman pembayaran akan terbuka setelah driver ditemukan."}</p>
          ${expired ? "" : '<div class="customer-home-driver-search-progress"><span></span></div>'}
          ${expired
            ? `<button class="self-order-primary" type="button" onclick="CustomerOrder.retryDriverSearch()">Coba Cari Driver Lagi</button>`
            : `<strong class="customer-home-driver-search-timer">${homeDriverSearchTimeLabel(remainingMs)}</strong><em>Maksimal 5 menit untuk satu sesi pencarian.</em>`}
        </div>
      </section>
    `;
  }

  function homeRenderStatus() {
    const order = homeCurrentOrder();
    if (!order) return homeRenderOrdersList();
    homeEnsureDriverSearchSession(order);
    if (homeOrderKind(order) === "DELIVERY" && homeStatusNeedsRefresh && !homeStatusIsFinal(order)) return homeRenderStatusSync();
    if (homeIsPayLaterOrder(order)) return homeRenderCashStatus(order);
    const paid = homeIsPaid(order);
    const kind = homeOrderKind(order);
    const status = homeCustomerStatus(order);
    const canPay = kind !== "DELIVERY" || homeDeliveryCanPay(order);
    const waitingDriverBeforePayment = kind === "DELIVERY" && !paid && !canPay;
    const driverSearchExpired = kind === "DELIVERY" && !paid && status === "NO_DRIVER_AVAILABLE";
    return `
      <main class="self-order-main success customer-home-status">
        <section class="customer-home-tracking-card">
          ${waitingDriverBeforePayment || driverSearchExpired ? homeRenderDriverSearchPanel(order) : ""}
          ${!paid && canPay ? homePaymentPage(order) : ""}
          ${homeOrderSummaryCard(order)}
          <section class="customer-home-status-panel">
            <h4>Status Pesanan</h4>
            ${homeProgress(order)}
          </section>
          ${homeDriverCard(order)}
          ${homeDevStatusButtons(order)}
          ${window.SOTakeaway.renderSuccessActions("CustomerOrder.startNewOrder()")}
        </section>
        ${homeRenderSupportContact()}
      </main>
    `;
  }

  function homeRenderStatusSync() {
    const failed = homeStatusRefreshFailed;
    return `<main class="self-order-main success customer-home-status">
      <section class="customer-home-status-sync">
        <span class="customer-home-status-sync-icon" aria-hidden="true">
          <svg viewBox="0 0 32 32">
            <path d="M17 26H8a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v7"/>
            <path d="M10.5 11h9M10.5 16h5.5M10.5 21h3"/>
            <circle cx="23" cy="22" r="6"/>
            <path d="M23 19v3.5l2 1"/>
          </svg>
        </span>
        <strong role="status">${failed ? "Status belum diperbarui" : "Memperbarui status pesanan..."}</strong>
        ${failed ? '<button class="self-order-secondary" type="button" onclick="CustomerOrder.refreshStatus()">Coba lagi</button>' : ""}
      </section>${homeRenderSupportContact()}</main>`;
  }

  function homeResumeOrderStatus({ switched = false } = {}) {
    if (!homeIsMode()) return false;
    const order = selfOrderStep() === "success" ? homeCurrentOrder() : null;
    if (switched || document.hidden || !homeStatusNeedsRefresh) homeStatusRefreshRevision += 1;
    homeStatusNeedsRefresh = true;
    homeStatusRefreshFailed = false;
    if (homeDriverSearchTickTimer) {
      window.clearTimeout(homeDriverSearchTickTimer);
      homeDriverSearchTickTimer = null;
    }
    if (!order || window.FresinGateway?.isArchived?.(order.number)) {
      homeStatusNeedsRefresh = false;
      return false;
    }
    render();
    if (!document.hidden) homeRefreshActiveOrderFromSupabase({ force: true });
    return true;
  }

  function homeRenderOrdersEmptyState() {
    return `
      <div class="customer-home-orders-empty">
        <div class="customer-home-empty-cart-icon" aria-hidden="true">
          <svg viewBox="0 0 144 120" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="72" cy="58" r="49" fill="#f7cbc6"/>
            <circle cx="110" cy="32" r="18" fill="#fff0d5"/>
            <ellipse cx="75" cy="107" rx="45" ry="5" fill="#d99490" fill-opacity=".55"/>
            <g stroke="#96152a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
              <path d="M57 23h29l9 9v43H57z" fill="#fffaf0"/>
              <path d="M86 23v10h9M66 41h17M66 49h12" stroke="#bf6a6b"/>
              <path d="M28 51h11l8 38h51l10-29H42" fill="#fff7f3"/>
              <path d="M43 60h65l-8 22H48" fill="#efa8a3"/>
              <path d="M59 68v7M73 68v7M87 68v7" stroke="#b3555c"/>
              <path d="M47 89h51"/>
              <circle cx="55" cy="99" r="5" fill="#fff"/>
              <circle cx="91" cy="99" r="5" fill="#fff"/>
            </g>
            <path d="m32 25 2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="#bc3243"/>
            <path d="m113 71 2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#d9a050"/>
            <circle cx="115" cy="49" r="2.5" fill="#c8797b"/>
            <circle cx="24" cy="80" r="2" fill="#d9b16c"/>
          </svg>
        </div>
        <h3>Belum ada pesanan</h3>
        <p>Pesanan yang kamu buat akan tampil di sini.<br>Yuk, temukan menu favoritmu.</p>
        <button class="self-order-primary customer-home-empty-menu" type="button" onclick="selfOrderShowMenu()">Jelajahi menu <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5"/></svg></button>
      </div>
    `;
  }

  function homeRenderOrdersList() {
    const orders = homeActiveOrders();
    return `
      <main class="self-order-main success">
        <section class="customer-home-tracking-card customer-home-orders-panel ${orders.length ? "has-orders" : "is-empty"}">
          ${orders.length ? `<div class="customer-home-orders-heading"><h3>Pesanan Aktif</h3><span>${orders.length} pesanan</span></div>` : ""}
          <div class="customer-home-active-list">
            ${orders.map(order => `
              <article class="customer-home-active-card">
                <strong>${homeEscape(order.number || "-")} · ${homeEscape(homeStatusLabel(order))}</strong>
                <span>${homeEscape(homeOrderKind(order) === "DELIVERY" ? "Delivery" : "Ambil Sendiri")} · ${homeMoney(homeOrderTotal(order))}</span>
                <button class="self-order-primary" type="button" onclick="CustomerOrder.openStatus('${homeEscape(order.publicOrderToken || "")}')">Lihat Status</button>
              </article>
            `).join("") || homeRenderOrdersEmptyState()}
          </div>
        </section>
        ${homeRenderSupportContact()}
      </main>
    `;
  }

  function homeStatusIsFinal(order) {
    const status = homeCustomerStatus(order);
    return status === "CANCELLED" || (status === "COMPLETED" && homeIsPaid(order));
  }

  async function homeRefreshActiveOrderFromSupabase(options = {}) {
    if (!homeIsMode() || document.hidden || homeStatusRefreshLoading || !supabaseReadable()) return false;
    const order = homeCurrentOrder();
    if (!order?.number || window.FresinGateway?.isArchived?.(order.number)) return false;
    const now = Date.now();
    if (!options.force && (selfOrderStep() !== "success" || homeStatusIsFinal(order)
      || now - homeStatusRefreshAt < HOME_STATUS_REFRESH_MS)) return false;
    homeStatusRefreshLoading = true;
    homeStatusRefreshAt = now;
    const revision = homeStatusRefreshRevision;
    try {
      const { data: orderRows, error: orderError } = await supabaseClient
        .from("orders")
        .select("*")
        .eq("order_number", order.number)
        .limit(1);
      if (orderError) throw orderError;
      if (revision !== homeStatusRefreshRevision || document.hidden) return false;
      let orderRow = (orderRows || [])[0];
      if (!orderRow?.id) return false;
      let searchStartedAt = order.driverSearchStartedAt;
      let searchExpiresAt = order.driverSearchExpiresAt;
      if (orderRow.customer_order_status === "SEARCHING_DRIVER") {
        // Match the driver's acceptance window, including retries from another device.
        const startedMs = homeDriverSearchTimestamp(orderRow.updated_at) || homeDriverSearchTimestamp(orderRow.created_at);
        if (startedMs) {
          searchStartedAt = new Date(startedMs).toISOString();
          searchExpiresAt = new Date(startedMs + HOME_DRIVER_SEARCH_DURATION_MS).toISOString();
        }
      }
      if (homeOrderKind(order) === "DELIVERY" && homeDriverSearchTimestamp(searchExpiresAt) <= Date.now()
        && orderRow.customer_order_status === "SEARCHING_DRIVER") {
        const expiredRow = await homeExpireDriverSearchSession({
          ...order,
          supabaseId: orderRow.id,
          customerOrderStatus: orderRow.customer_order_status,
          status: orderRow.status,
          paymentStatus: orderRow.payment_status,
          driverId: orderRow.driver_id || "",
          updatedAt: orderRow.updated_at
        });
        if (revision !== homeStatusRefreshRevision || document.hidden) return false;
        if (expiredRow?.id) orderRow = expiredRow;
        else {
          // The driver may have accepted between our read and the conditional update.
          const latest = await supabaseClient.from("orders").select("*").eq("id", orderRow.id).limit(1);
          if (latest.error) throw latest.error;
          orderRow = latest.data?.[0];
          if (!orderRow?.id) return false;
        }
      }
      const saved = window.FresinGateway?.savedOrder?.(order.number);
      const [itemsResult, paymentsResult] = saved && order.items?.length
        ? [{ data: [] }, { data: [] }]
        : await Promise.all([
        supabaseClient.from("order_items").select("*").eq("order_id", orderRow.id).order("id", { ascending: true }),
        supabaseClient.from("payments").select("*").eq("order_id", orderRow.id).order("paid_at", { ascending: false }).limit(1)
      ]);
      if (itemsResult.error) throw itemsResult.error;
      if (paymentsResult.error) throw paymentsResult.error;
      if (revision !== homeStatusRefreshRevision || document.hidden) return false;
      const liveOrder = normalizeSupabaseLiveOrder(orderRow, itemsResult.data || [], new Map(), (paymentsResult.data || [])[0] || null);
      const liveCustomerStatus = homePreferAdvancedCustomerStatus(
        orderRow.customer_order_status || liveOrder.customerOrderStatus || order.customerOrderStatus,
        homeLifecycleCustomerStatus({
          ...liveOrder,
          customerOrderType: order.customerOrderType,
          orderMode: order.orderMode
        })
      );
      Object.assign(liveOrder, {
        customerOrderType: order.customerOrderType,
        orderMode: order.orderMode,
        customerOrderStatus: liveCustomerStatus,
        publicOrderToken: order.publicOrderToken,
        customerPhone: order.customerPhone,
        pickupTime: order.pickupTime,
        deliveryAddress: order.deliveryAddress,
        deliveryNote: order.deliveryNote,
        deliveryLocation: order.deliveryLocation,
        deliveryLatitude: order.deliveryLatitude,
        deliveryLongitude: order.deliveryLongitude,
        driverSearchStartedAt: searchStartedAt,
        driverSearchExpiresAt: searchExpiresAt,
        driverSearchExpiredAt: order.driverSearchExpiredAt,
        driverSearchMatchedAt: order.driverSearchMatchedAt,
        driverId: orderRow.driver_id || liveOrder.driverId || order.driverId,
        driverName: orderRow.driver_name || liveOrder.driverName || order.driverName,
        driverWhatsapp: orderRow.driver_phone || liveOrder.driverWhatsapp || order.driverWhatsapp,
        paymentProvider: orderRow.payment_provider || order.paymentProvider,
        paymentReference: orderRow.payment_reference || order.paymentReference,
        paymentGatewayTransactionId: orderRow.payment_gateway_transaction_id || order.paymentGatewayTransactionId,
        paymentGatewayStatus: orderRow.payment_gateway_status || order.paymentGatewayStatus,
        paymentQrUrl: orderRow.payment_qr_url || order.paymentQrUrl,
        paymentExpiryTime: orderRow.payment_expiry_time || order.paymentExpiryTime,
        paymentGatewayPayload: orderRow.payment_gateway_payload || order.paymentGatewayPayload,
        paymentUrl: homePaymentUrlFromPayload(orderRow.payment_gateway_payload) || order.paymentUrl
      });
      mergeSupabaseLiveOrders([liveOrder]);
      saveState();
      if (homeCurrentOrder()?.number === order.number) {
        homeStatusNeedsRefresh = false;
        homeStatusRefreshFailed = false;
      }
      return true;
    } catch (error) {
      if (revision === homeStatusRefreshRevision) homeStatusRefreshFailed = true;
      console.warn("Customer order status refresh failed", error);
      return false;
    } finally {
      homeStatusRefreshLoading = false;
      if (!document.hidden) {
        render();
        if (revision !== homeStatusRefreshRevision && homeStatusNeedsRefresh && selfOrderStep() === "success") {
          window.setTimeout(() => homeRefreshActiveOrderFromSupabase({ force: true }), 0);
        }
      }
    }
  }

  function homeStartNewOrder() {
    sessionStorage.removeItem("customer_home_last_token");
    sessionStorage.removeItem(HOME_CHECKOUT_KEY);
    if (window.FresinGateway?.restart) return window.FresinGateway.restart();
    sessionStorage.setItem("self_order_step", "menu");
    selfOrderCart = [];
    saveSelfOrderCart();
    pushSelfOrderHistory("menu");
    render();
  }

  function homeBackStep(step = selfOrderStep()) {
    if (step === "receipt") return "success";
    if (step === "payment" || step === "table-check" || step === "table-decision") return "cart";
    if (step === "detail" || step === "cart" || step === "orders" || step === "success") return "menu";
    return "menu";
  }

  function homeGoBack() {
    if (!homeIsMode()) return;
    if (selfOrderStep() === "payment" && homeCheckout().method === "DELIVERY" && homeCheckout().deliveryStage === "details") return homeEditDeliveryLocation();
    const currentStep = selfOrderStep();
    if (history.state?.selfOrderStep === currentStep && history.length > 1) {
      history.back();
      window.setTimeout(() => {
        if (selfOrderStep() !== currentStep) return;
        const fallback = homeBackStep(currentStep);
        sessionStorage.setItem("self_order_step", fallback);
        if (fallback === "menu") sessionStorage.removeItem("self_order_product_id");
        render();
      }, 120);
      return;
    }
    const fallback = homeBackStep(currentStep);
    sessionStorage.setItem("self_order_step", fallback);
    if (fallback === "menu") sessionStorage.removeItem("self_order_product_id");
    homeReplaceSelfOrderHistoryStep(fallback);
    render();
  }

  function homeReplaceSelfOrderHistoryStep(step) {
    if (!homeIsMode() || selfOrderHistoryNavigating) return;
    if (history.state?.selfOrderStep === step) return;
    history.replaceState({ ...(history.state || {}), selfOrderStep: step }, "", location.href);
  }

  function homeInstall() {
    homePrimeMode();

    const baseRender = render;
    render = function () {
      if (homeIsMode()) homePreventEmptyCartAccess();
      // Live data updates replace the checkout markup; keep its WebGL canvas and camera.
      const locationMap = homeIsMode() ? document.getElementById("customerHomeMapLibreMap") : null;
      const result = baseRender.apply(this, arguments);
      const nextLocationMap = document.getElementById("customerHomeMapLibreMap");
      if (locationMap && nextLocationMap && nextLocationMap !== locationMap) {
        nextLocationMap.replaceWith(locationMap);
      } else if (locationMap && !nextLocationMap) {
        homeMapLibreMap?.remove();
        homeMapLibreMap = null;
        homeMapLibreMarker = null;
      }
      if (homeIsMode()) {
        homeScheduleDriverSearchTick();
        window.setTimeout(() => {
          homeMaybeAutoPinCurrentLocation();
          homeInitMapLibreLocationMap();
        }, 0);
      }
      return result;
    };

    const baseRenderSelfOrderTopbar = renderSelfOrderTopbar;
    renderSelfOrderTopbar = function () {
      return homeIsMode() ? homeRenderTopbar() : baseRenderSelfOrderTopbar();
    };

    const baseRenderSelfOrderMenu = renderSelfOrderMenu;
    renderSelfOrderMenu = function () {
      return homeIsMode() ? homeAppendSupportContact(baseRenderSelfOrderMenu()) : baseRenderSelfOrderMenu();
    };

    const baseRenderSelfOrderCart = renderSelfOrderCart;
    renderSelfOrderCart = function () {
      if (!homeIsMode()) return baseRenderSelfOrderCart();
      if (homePreventEmptyCartAccess()) return renderSelfOrderMenu();
      return homeRenderCart();
    };

    const baseRenderSelfOrderPayment = renderSelfOrderPayment;
    renderSelfOrderPayment = function () {
      return homeIsMode() ? (homeCheckout().method === "DELIVERY" ? homeRenderCart() : homeRenderCheckout()) : baseRenderSelfOrderPayment();
    };

    const baseRenderSelfOrderSuccess = renderSelfOrderSuccess;
    renderSelfOrderSuccess = function () {
      return homeIsMode() ? homeRenderStatus() : baseRenderSelfOrderSuccess();
    };

    const baseSelfOrderShowCart = selfOrderShowCart;
    selfOrderShowCart = async function () {
      if (!homeIsMode()) return baseSelfOrderShowCart();
      if (!homeCartHasItems()) return homeShowEmptyCartNotice();
      homeReplaceSelfOrderHistoryStep("menu");
      return baseSelfOrderShowCart();
    };

    const baseSelfOrderShowPayment = selfOrderShowPayment;
    selfOrderShowPayment = async function () {
      if (!homeIsMode()) return baseSelfOrderShowPayment();
      if (!selfOrderCart.length) return toast("Keranjang masih kosong.");
      const stockReady = await ensureLimitedStockCartReservations(selfOrderCart, "Self Order");
      if (!stockReady.ok) return toast(limitedStockFailureMessage(stockReady.product, stockReady.variantKey, stockReady));
      CustomerOrder.captureCheckout();
      homeAutoLocationRequested = false;
      if (homeCheckout().method === "DELIVERY") homeSetCheckout({ deliveryStage: "location" });
      homeResetCheckoutValidation();
      homeReplaceSelfOrderHistoryStep("cart");
      sessionStorage.setItem("self_order_step", "payment");
      pushSelfOrderHistory("payment");
      render();
    };

    const baseSelfOrderCreateOrder = selfOrderCreateOrder;
    selfOrderCreateOrder = async function () {
      return homeIsMode() ? homeCreateWaitingPayment() : baseSelfOrderCreateOrder();
    };

    const baseRenderSelfOrderBottomNav = renderSelfOrderBottomNav;
    renderSelfOrderBottomNav = function (step) {
      if (!homeIsMode()) return baseRenderSelfOrderBottomNav(step);
      if (step === "payment" && homeCheckout().method === "DELIVERY" && homeCheckout().deliveryStage !== "details") return "";
      const navStep = step === "success" || step === "receipt" ? "orders" : step;
      const items = [
        ["menu", "Menu", "selfOrderShowMenu()"],
        ["cart", "Keranjang", "selfOrderShowCart()"],
        ["orders", "Pesanan", "CustomerOrder.showOrders()"]
      ];
      return `
        <nav class="self-order-bottom-nav">
          ${items.map(([id, label, action]) => `
            ${(() => {
              const cartDisabled = id === "cart" && !homeCartHasItems();
              return `
                <button class="${navStep === id ? "active" : ""} ${cartDisabled ? "is-disabled" : ""}" type="button" aria-disabled="${cartDisabled ? "true" : "false"}" onclick="${cartDisabled ? "CustomerOrder.showEmptyCartNotice()" : action}">
                  ${id === "orders" ? `<span class="self-order-nav-icon payment-icon" aria-hidden="true"><svg viewBox="0 0 48 48"><path d="M14 9h20l5 6v24H9V9h5Z"/><path d="M15 20h18M15 27h18M15 34h11"/></svg><i></i></span>` : selfOrderTabIcon(id)}
                  <span>${homeEscape(label)}</span>
                </button>
              `;
            })()}
          `).join("")}
        </nav>
      `;
    };

    if (typeof kitchenOrderIsVisible === "function") {
      const baseKitchenOrderIsVisible = kitchenOrderIsVisible;
      kitchenOrderIsVisible = function (order, filter, visibleStatuses) {
        if (homeKitchenBlocked(order)) return false;
        return baseKitchenOrderIsVisible(order, filter, visibleStatuses);
      };
    }

    if (typeof kitchenOrderHasSequence === "function") {
      const baseKitchenOrderHasSequence = kitchenOrderHasSequence;
      kitchenOrderHasSequence = function (order) {
        if (homeKitchenBlocked(order)) return false;
        return baseKitchenOrderHasSequence(order);
      };
    }

    const baseOrderPushNotificationCategories = orderPushNotificationCategories;
    orderPushNotificationCategories = function (order = {}) {
      if (homeKitchenBlocked(order)) return [];
      return baseOrderPushNotificationCategories(order);
    };

    const baseNotifyNativePushForOrder = notifyNativePushForOrder;
    notifyNativePushForOrder = async function (order, options = {}) {
      if (homeKitchenBlocked(order)) return false;
      return baseNotifyNativePushForOrder(order, options);
    };

    if (typeof detectNewIncomingOrders === "function") {
      const baseDetectNewIncomingOrders = detectNewIncomingOrders;
      detectNewIncomingOrders = function (orders = [], previousKeys = orderNotificationKnownKeys) {
        return baseDetectNewIncomingOrders(orders, previousKeys)
          .filter(order => !homeKitchenBlocked(order) || (homeIsPayLaterOrder(order) && view !== "kitchen"));
      };
    }

    const baseOrderDisplayTitle = orderDisplayTitle;
    orderDisplayTitle = function (order) {
      if (!homeIsOrder(order)) return baseOrderDisplayTitle(order);
      const prefix = homeOrderKind(order) === "DELIVERY" ? "DELIVERY" : "PICKUP";
      return `${prefix} · ${order.number || "-"}${order.customer ? ` - ${order.customer}` : ""}`;
    };

    const baseCompactOrderStatus = compactOrderStatus;
    compactOrderStatus = function (status) {
      if (["Mencari Driver", "Driver Ditemukan", "Pesanan Dijadwalkan"].includes(status)) return { label: status, className: "ready" };
      return baseCompactOrderStatus(status);
    };

    window.CustomerOrder = {
      isMode: homeIsMode,
      isOrder: homeIsOrder,
      renderSupport: homeRenderSupportContact,
      currentOrder: homeCurrentOrder,
      activeOrders: () => homeActiveOrders().map(order => {
        const delivery = homeOrderKind(order) === "DELIVERY";
        return {
          number: order.number,
          createdAt: order.createdAt,
          mode: delivery ? "delivery" : "pickup",
          type: delivery ? "Delivery" : "Ambil sendiri",
          total: homeOrderTotal(order)
        };
      }),
      hideSupport: homeHideSupport,
      setMethod(method) {
        homeSetCheckout({ method });
        homeResetCheckoutValidation();
        selfOrderSubmitError = "";
        render();
      },
      setPickupTiming: homeSetPickupTiming,
      openPickupTimePicker: homeOpenPickupTimePicker,
      captureCheckout(field = "") {
        const patch = {
          name: String(document.getElementById("customerHomeName")?.value || homeCheckout().name || "").trim(),
          phone: String(document.getElementById("customerHomePhone")?.value || homeCheckout().phone || "").trim(),
          addressNote: String(document.getElementById("customerHomeAddressNote")?.value ?? homeCheckout().addressNote ?? "").trim(),
          note: String(document.getElementById("customerHomeNote")?.value ?? homeCheckout().note ?? "").trim(),
          pickupTime: String(document.getElementById("customerHomePickupTime")?.value ?? homeCheckout().pickupTime ?? "").trim()
        };
        homeSetCheckout(patch);
        homeClearCheckoutErrors(field ? [field] : ["Name", "Phone", "AddressNote", "PickupTime"]);
      },
      pinCurrentLocation() {
        homeAutoLocationRequested = true;
        homePinCurrentLocation();
      },
      confirmPinnedLocation() {
        const checkout = homeCheckout();
        if (!homeHasPinnedLocation(checkout)) return this.pinCurrentLocation();
        homeSetCheckout({
          locationStatus: "ready",
          locationPinnedAt: new Date().toISOString(),
          locationAccuracy: homeCoordinate(checkout.locationAccuracy) || 0
        });
        homeClearCheckoutErrors(["Location"]);
        selfOrderSubmitError = "";
        render();
      },
      continueDeliveryLocation: homeContinueDeliveryLocation,
      editDeliveryLocation: homeEditDeliveryLocation,
      retryPayment() {
        const order = homeCurrentOrder();
        if (!order) return;
        order.paymentError = "";
        order.paymentLoading = false;
        PaymentService.ensurePayment(order);
        render();
      },
      showEmptyCartNotice: homeShowEmptyCartNotice,
      goBack: homeGoBack,
      scrollToSupport: homeScrollToSupport,
      createWaitingPayment: homeCreateWaitingPayment,
      retryDriverSearch: homeRetryDriverSearch,
      refreshStatus: homeResumeOrderStatus,
      mockPaymentSuccess: homeMarkPaid,
      dummyPaymentSuccess: homeMarkTemporaryDummyPaid,
      setStatus: homeSetStatus,
      openSavedOrder(number) {
        const ref = homeActiveRefs().find(item => item.number === number && item.token);
        const token = ref?.token;
        if (!token) return false;
        window.CustomerOrder.openStatus(token);
        return true;
      },
      showOrders() {
        if (window.FresinGateway?.showOrders) return window.FresinGateway.showOrders();
        sessionStorage.setItem("self_order_step", "success");
        sessionStorage.removeItem("customer_home_last_token");
        pushSelfOrderHistory("success");
        if (!homeResumeOrderStatus({ switched: true })) render();
      },
      openStatus(token) {
        sessionStorage.setItem("customer_home_last_token", token);
        sessionStorage.setItem("self_order_step", "success");
        pushSelfOrderHistory("success");
        if (!homeResumeOrderStatus({ switched: true })) render();
      },
      startNewOrder: homeStartNewOrder,
      PaymentService
    };

    if (homeIsMode() && (IS_SELF_ORDER_APP || view === "selforder")) {
      window.setTimeout(() => render(), 0);
    }

    if (!window.__customerHomeStatusRefreshTimer) {
      window.addEventListener("popstate", event => {
        if (homeIsMode() && homeCheckout().method === "DELIVERY" && event.state?.selfOrderStep === "payment") {
          homeSetCheckout({ deliveryStage: event.state.homeDeliveryStage || "location" });
          render();
        }
      });
      document.addEventListener("visibilitychange", homeResumeOrderStatus);
      window.addEventListener("pageshow", homeResumeOrderStatus);
      window.addEventListener("online", homeResumeOrderStatus);
      window.__customerHomeStatusRefreshTimer = window.setInterval(homeRefreshActiveOrderFromSupabase, HOME_STATUS_REFRESH_MS);
      window.setTimeout(() => {
        if (!homeStatusRefreshAt && !document.hidden) homeResumeOrderStatus();
      }, 1600);
    }
  }

  if (typeof renderSelfOrderTopbar === "function") {
    homeInstall();
  } else {
    window.addEventListener("load", homeInstall, { once: true });
  }
}());





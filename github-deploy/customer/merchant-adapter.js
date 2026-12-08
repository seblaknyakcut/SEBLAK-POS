"use strict";

(() => {
  const checkoutRequestKey = "checkout-request";
  let catalogRequest;
  let statusRequest;

  async function rpc(name, parameters) {
    const response = await fetch(merchantCustomer.supabaseUrl + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: { apikey: merchantCustomer.publicKey, "Content-Type": "application/json" },
      body: JSON.stringify({ p_merchant_code: merchantCustomer.code, ...parameters }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    if (!response.ok) {
      const failure = new Error(data.code === "P0001" ? data.message : "Pesanan belum bisa diproses. Coba lagi.");
      failure.confirmed = response.status >= 400 && response.status < 500;
      throw failure;
    }
    return data;
  }

  function catalogProduct(product) {
    const option = variant => ({ name: variant.key, price: Number(variant.price), cost: 0 });
    const nested = new Map();
    for (const variant of product.variants) {
      const [parent, child] = variant.key.split("|||");
      if (!child) continue;
      if (!nested.has(parent)) nested.set(parent, { name: parent, children: [] });
      nested.get(parent).children.push({ ...option(variant), name: child });
    }
    return {
      id: product.id, name: product.name, category: product.category, description: product.description,
      price: Number(product.price), cost: 0, active: true, channelSelfOrder: true, soldOut: !product.available,
      variantMode: nested.size ? "2" : product.has_variants ? "1" : "off",
      variantGroup: product.variant_group || "Varian", variantGroup2: product.variant_group2 || "Pilihan",
      variantRequired: product.has_variants, variantRequired2: Boolean(nested.size),
      variantOptions: nested.size ? [...nested.values()] : product.variants.map(option),
      soldOutVariants: Object.fromEntries(product.variants.filter(variant => !variant.available).map(variant => [variant.key, true])),
      allowedAddonIds: product.addons.map(addon => addon.id)
    };
  }

  const baseRender = render;
  let catalogFailure = "";
  render = function () {
    if (!catalogFailure) return baseRender();
    app.innerHTML = '<div class="app-shell view-selforder self-order-standalone-shell"><main class="content self-order-standalone-content">'
      + '<section class="self-order-app"><div class="self-order-loading-card"><strong>' + escapeHtml(catalogFailure) + '</strong>'
      + (merchantCustomer.code ? '<button class="self-order-primary" type="button" onclick="loadMasterDataFromSupabase({force:true})">Muat ulang</button>' : '')
      + '</div></section></main></div>';
  };

  loadMasterDataFromSupabase = function ({ force = false } = {}) {
    if (!merchantCustomer.code) {
      catalogFailure = "Buka tautan pesanan dari toko.";
      render();
      return Promise.resolve(false);
    }
    if (catalogRequest) return catalogRequest;
    if (!force && masterSyncLoaded && Date.now() - masterSyncLoadedAt < 30000) return Promise.resolve(true);
    masterSyncLoading = true;
    masterSyncStartedAt = Date.now();
    masterSyncAttempted = true;
    catalogRequest = (async () => {
      try {
        const menu = await rpc("self_order_menu", {});
        if (!menu) {
          catalogFailure = "Tautan toko ini tidak aktif.";
          return false;
        }
        catalogFailure = "";
        document.title = menu.name + " | Seblak Nyak Cut";
        state.outlet = menu.name;
        state.settings.selfOrderOutletName = menu.name;
        state.settings.selfOrderAppName = "Seblak Nyak Cut";
        state.settings.selfOrderProfileImageDataUrl = merchantCustomer.logo;
        state.cashSession.open = menu.accepting_orders;
        state.products = menu.products.map(catalogProduct);
        state.categories = [...new Set(state.products.map(product => product.category))];
        state.addons = [...new Map(menu.products.flatMap(product => product.addons)
          .map(addon => [addon.id, { ...addon, price: Number(addon.price), active: true }])).values()];
        masterSyncLoaded = true;
        masterSyncLoadedAt = Date.now();
        saveState();
        return true;
      } catch {
        if (!masterSyncLoaded) catalogFailure = "Menu belum bisa dimuat. Periksa koneksi.";
        return false;
      } finally {
        masterSyncLoading = false;
        catalogRequest = null;
        if (!selfOrderSubmitting && !isBlockingInteractionActive()) render();
      }
    })();
    return catalogRequest;
  };

  const originalPayment = selfOrderShowPayment;
  selfOrderShowPayment = function () {
    if (window.CustomerOrder?.isMode() && deliverySelected()) return toast("Checkout Delivery belum dibuka.");
    return originalPayment();
  };

  function deliverySelected() {
    if (!window.CustomerOrder?.isMode()) return false;
    try { return JSON.parse(sessionStorage.getItem("customer_home_checkout") || "{}").method === "DELIVERY"; }
    catch { return false; }
  }

  function refreshOwnOrders() {
    if (statusRequest) return statusRequest;
    const orders = state.orders.filter(order => order.merchantCustomerOrder && !orderIsCancelled(order) && !order.completedAt).slice(0, 8);
    statusRequest = Promise.allSettled(orders.map(async order => {
      const latest = await rpc("merchant_customer_order_status", { p_order_id: order.id });
      if (!latest || Object.entries(latest).every(([field, value]) => order[field] === value)) return false;
      Object.assign(order, latest, { grandTotal: latest.total });
      if (order.customerOrderType === "PICKUP_PREORDER") {
        order.customerOrderStatus = order.cancelledAt ? "CANCELLED" : order.completedAt ? "COMPLETED"
          : order.readyAt ? "READY_FOR_PICKUP" : order.confirmedAt ? "PREPARING" : "WAITING_ACCEPTANCE";
      }
      window.FresinGateway?.updateOrderStatus(order);
      return true;
    })).then(results => {
      if (results.some(result => result.status === "fulfilled" && result.value)) {
        saveState();
        return true;
      }
      return false;
    }).finally(() => { statusRequest = null; });
    return statusRequest;
  }

  refreshSelfOrderTableOrders = async function () {
    await refreshOwnOrders();
    return true;
  };

  confirmMoveOrderTable = async function (orderId, context = "selforder") {
    if (moveOrderTableSubmitting) return;
    const order = orderById(orderId);
    if (!order?.merchantCustomerOrder || !canMoveOrderTable(order)) return toast("Pesanan ini tidak bisa dipindahkan meja.");
    const input = document.getElementById("moveOrderTableInput");
    const table = normalizeSelfOrderTableCode(input?.value);
    if (!table) {
      input?.classList.add("invalid");
      return toast("Masukkan kode meja yang benar.");
    }
    if (table === order.serviceInfo) return closeMoveOrderTableDialog(context);
    setMoveOrderTableSubmitting(true);
    try {
      order.serviceInfo = await rpc("merchant_customer_move_table", { p_order_id: orderId, p_table: table });
      const url = new URL(location.href);
      url.searchParams.set("table", order.serviceInfo);
      history.replaceState(history.state, "", url);
      sessionStorage.setItem("self_order_table", order.serviceInfo);
      saveSelfOrderLastOrderSnapshot(order, orderTotal(order), { table: order.serviceInfo, customer: order.customer });
      window.FresinGateway.rememberOrder(order, "dinein", orderTotal(order));
      saveState();
      closeMoveOrderTableDialog(context);
      render();
      toast("Pesanan dipindahkan ke meja " + order.serviceInfo + ".");
    } catch (error) {
      toast(error.message);
    } finally {
      setMoveOrderTableSubmitting(false);
    }
  };

  async function submit(pickup = null) {
    if (selfOrderSubmitting || !selfOrderCart.length || deliverySelected()) return;
    const customerInput = document.getElementById(pickup ? "customerHomeName" : "selfOrderCustomer");
    const name = customerInput?.value.trim() || "";
    const note = document.getElementById(pickup ? "customerHomeNote" : "selfOrderCheckoutNote")?.value.trim() || "";
    if (!name || name.length > 80) {
      if (!pickup && !name) return selfOrderShowCustomerError(customerInput);
      return toast("Isi nama pemesan, maksimal 80 karakter.");
    }
    if (pickup?.pickupTiming === "scheduled" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(pickup.pickupTime || "")) {
      return toast("Pilih jam pengambilan.");
    }
    if (note.length > 300) return toast("Catatan maksimal 300 karakter.");
    selfOrderSubmitting = true;
    selfOrderSubmitError = "";
    render();
    try {
      const table = selfOrderTableCodeFromUrl() || "A-1";
      const openOrder = pickup ? null : selfOrderOpenTableOrder(table);
      const append = openOrder && selfOrderOpenTableChoice(table, openOrder) === "append";
      const items = selfOrderCart;
      const total = Math.round(selfOrderSubtotal() * 100) / 100;
      const pickupTime = pickup ? (pickup.pickupTiming === "scheduled" ? pickup.pickupTime : "Segera") : null;
      const parameters = {
        p_customer: name, p_table: table, p_note: note, p_expected_total: total,
        p_pickup_time: pickupTime, p_open_order: append ? openOrder.id : null,
        p_items: items.map(item => {
          const addons = new Map();
          for (const addon of item.addons || []) addons.set(addon.id, (addons.get(addon.id) || 0) + Number(addon.qty || 1));
          return { product_id: item.productId, variant_key: cartItemVariantKey(item), qty: item.qty, note: item.note || "",
            addons: [...addons.keys()], addon_quantities: Object.fromEntries(addons) };
        })
      };
      const signature = JSON.stringify(parameters);
      const attempt = JSON.parse(sessionStorage.getItem(checkoutRequestKey) || "null");
      parameters.p_request_id = attempt?.signature === signature ? attempt.id : crypto.randomUUID();
      sessionStorage.setItem(checkoutRequestKey, JSON.stringify({ id: parameters.p_request_id, signature }));
      const receipt = await rpc("merchant_customer_checkout", parameters);
      sessionStorage.removeItem(checkoutRequestKey);
      const order = {
        ...openOrder, id: receipt.id, number: receipt.number, merchantCustomerOrder: true, source: "Self Order",
        type: pickup ? "Take Away" : "Dine In", customer: name, serviceInfo: receipt.table, note,
        status: "Pesanan Baru", paymentStatus: "Belum dibayar", paymentMethod: pickup ? "Bayar di Outlet" : "Bayar di Kasir",
        createdAt: receipt.createdAt, updatedAt: new Date().toISOString(), subtotal: receipt.total, grandTotal: receipt.total,
        items: [...(append ? openOrder.items : []), ...tagOrderBatchItems(items, receipt.batch, note, new Date().toISOString())],
        ...(pickup && { customerOrderType: "PICKUP_PREORDER", customerOrderStatus: "WAITING_ACCEPTANCE",
          paymentProvider: "cash_at_outlet", publicOrderToken: receipt.id, pickupTime })
      };
      state.orders = [order, ...state.orders.filter(current => current.id !== order.id)];
      window.FresinGateway.rememberOrder(order, pickup ? "pickup" : "dinein", receipt.total);
      saveSelfOrderLastOrderSnapshot(order, total, { table: receipt.table, customer: name, appended: Boolean(append), batch: receipt.batch });
      if (pickup) {
        const previous = JSON.parse(localStorage.getItem("customer_home_active_orders") || "[]");
        localStorage.setItem("customer_home_active_orders", JSON.stringify([{ id: order.id, token: order.id,
          type: order.customerOrderType, number: order.number, createdAt: order.createdAt }, ...previous].slice(0, 6)));
        sessionStorage.setItem("customer_home_last_token", order.id);
      }
      selfOrderCart = [];
      saveSelfOrderCart();
      sessionStorage.removeItem("self_order_customer");
      sessionStorage.removeItem("self_order_checkout_note");
      sessionStorage.removeItem(SELF_ORDER_TABLE_CHOICE_KEY);
      sessionStorage.setItem("self_order_step", "success");
      pushSelfOrderHistory("success");
      saveState();
      loadMasterDataFromSupabase({ force: true });
    } catch (error) {
      if (error.confirmed) sessionStorage.removeItem(checkoutRequestKey);
      selfOrderSubmitError = error.message || "Periksa koneksi lalu coba lagi.";
    } finally {
      selfOrderSubmitting = false;
      render();
    }
  }

  selfOrderCreateOrder = () => submit();
  window.CustomerOrder.createWaitingPayment = () => {
    if (deliverySelected()) return toast("Checkout Delivery belum dibuka.");
    window.CustomerOrder.captureCheckout();
    return submit(JSON.parse(sessionStorage.getItem("customer_home_checkout") || "{}"));
  };
  window.setInterval(async () => {
    if (!document.hidden && await refreshOwnOrders() && ["success", "my-orders", "table-decision"].includes(selfOrderStep())) render();
  }, 15000);
  loadMasterDataFromSupabase();
})();

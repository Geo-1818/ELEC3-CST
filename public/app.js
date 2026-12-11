const app = document.querySelector("#app");
const toastRegion = document.querySelector("#toastRegion");
const deliveryProgressStatuses = ["pending", "confirmed", "preparing", "ready", "assigned", "in_transit", "awaiting_receipt_confirmation", "delivered"];
const orderFilterStatuses = [...deliveryProgressStatuses, "cancelled", "rejected", "failed"];

const state = {
  token: localStorage.getItem("fishToken"),
  user: null,
  cart: JSON.parse(localStorage.getItem("fishCart") || "[]"),
  paymentChannel: null,
  products: [],
  category: "all",
  search: "",
  stopStockRefresh: null,
  workflowRefresh: null
};

const icons = {
  dashboard: "◫", catalog: "▦", orders: "▤", inventory: "▥",
  deliveries: "◈", users: "◎", profile: "◉", logout: "↪", products: "◇"
};

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function peso(value) {
  return `PHP ${Number(value || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function initials(name) {
  return String(name || "User").split(/\s+/).map((part) => part[0]).join("").slice(0, 2).toUpperCase();
}

function statusLabel(status) {
  const labels = {
    pending: "Pending",
    confirmed: "Confirmed",
    preparing: "Preparing",
    ready: "Ready for Dispatch",
    assigned: "Assigned to Delivery",
    picked_up: "Picked Up",
    in_transit: "Out for Delivery",
    awaiting_receipt_confirmation: "Awaiting Receipt Confirmation",
    delivered: "Delivered",
    cancelled: "Cancelled",
    rejected: "Rejected",
    paid: "Paid",
    failed: "Failed",
    expired: "Expired",
    refunded: "Refunded",
    approved: "Approved"
  };
  return labels[status] || String(status || "Unknown").replaceAll("_", " ");
}

function effectiveOrderStatus(order) {
  if (order.supplier_fulfillment_status
    && !["assigned", "in_transit", "awaiting_receipt_confirmation", "delivered", "cancelled", "rejected"].includes(order.status)) {
    return order.supplier_fulfillment_status;
  }
  const deliveryStatus = order.delivery_status || order.delivery?.status;
  if (["cancelled", "rejected"].includes(order.status)) return order.status;
  if (deliveryStatus === "failed") return "failed";
  if (order.status === "delivered" || deliveryStatus === "delivered") return "delivered";
  if (order.status === "awaiting_receipt_confirmation") return order.status;
  if (deliveryStatus === "in_transit" || order.status === "in_transit") return "in_transit";
  if (deliveryStatus === "picked_up") return "in_transit";
  if (deliveryStatus === "assigned" || order.status === "assigned") return "assigned";
  return order.status;
}

function terminalProgressMessage(status) {
  const messages = {
    cancelled: "This order was cancelled.",
    rejected: "This order was rejected.",
    failed: "The delivery was marked as failed."
  };
  return messages[status] || "";
}

function paymentChannelLabel(channel) {
  const labels = {
    GCASH: "GCash",
    PAYMAYA: "Maya",
    CREDIT_CARD: "Credit/debit card",
    BANK_TRANSFER: "Bank transfer"
  };
  return labels[channel] || "";
}

function formatPaymentMethod(payment) {
  const provider = payment?.method || payment?.provider || payment?.payment_provider || payment?.payment_method;
  if (provider === "cash_on_delivery") return "Cash on delivery";
  if (!provider) return "Not recorded";
  const channel = paymentChannelLabel(payment.channel || payment.payment_channel);
  return `Online payment${channel ? ` (${channel})` : ""}`;
}

function toast(message, type = "success") {
  const node = document.createElement("div");
  node.className = `toast ${type === "error" ? "error" : ""}`;
  node.textContent = message;
  toastRegion.appendChild(node);
  setTimeout(() => node.remove(), 3600);
}

function stopStockRefresh() {
  state.stopStockRefresh?.();
  state.stopStockRefresh = null;
}

function stopWorkflowRefresh() {
  if (state.workflowRefresh) clearInterval(state.workflowRefresh);
  state.workflowRefresh = null;
}

function startSupplierStockRefresh(refresh) {
  stopStockRefresh();
  if (state.user.role !== "supplier") return;
  let active = true;
  let refreshing = false;
  const timer = setInterval(async () => {
    if (!active || refreshing) return;
    refreshing = true;
    try {
      await refresh(() => active);
    } catch (error) {
      if (active) {
        stop();
        toast(`Live stock updates stopped: ${error.message}`, "error");
      }
    } finally {
      refreshing = false;
    }
  }, 3000);
  const stop = () => {
    active = false;
    clearInterval(timer);
    if (state.stopStockRefresh === stop) state.stopStockRefresh = null;
  };
  state.stopStockRefresh = stop;
}

async function api(path, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(path, { ...options, headers });
  let data = null;
  if (response.status !== 204) {
    const text = await response.text();
    data = text ? JSON.parse(text) : null;
  }
  if (!response.ok) {
    if (response.status === 401) {
      localStorage.removeItem("fishToken");
      state.token = null;
      state.user = null;
      location.hash = "#/login";
    }
    throw new Error(data?.error || `Request failed (${response.status})`);
  }
  return data;
}

async function refreshNotifications() {
  const count = document.querySelector("#notificationCount");
  if (!count || !state.token) return;
  try {
    const data = await api("/api/notifications");
    count.textContent = String(data.unreadCount);
    count.hidden = data.unreadCount === 0;
  } catch (error) {
    console.warn("Could not refresh notification count", error);
    count.hidden = true;
  }
}

async function refreshWorkflowView() {
  if (document.querySelector(".modal-backdrop")) return;
  try {
    const route = routeName();
    if (route === "orders" && document.querySelector("#ordersTable")) {
      const search = document.querySelector("#orderSearch")?.value || "";
      const status = document.querySelector("#orderStatusFilter")?.value || "all";
      window.currentOrders = await api("/api/orders");
      renderOrderTable();
      const searchInput = document.querySelector("#orderSearch");
      const statusFilter = document.querySelector("#orderStatusFilter");
      if (searchInput) searchInput.value = search;
      if (statusFilter) statusFilter.value = status;
      renderOrderTable();
      if (state.user.role === "admin") await refreshAdminOrderQueues();
    } else if (route === "deliveries" && document.querySelector("#deliveryTable")) {
      window.currentDeliveries = await api("/api/deliveries");
      renderDeliveryTable();
    } else if (route === "dashboard" && document.querySelector("#recentOrders")) {
      const orders = await api("/api/orders");
      document.querySelector("#recentOrders").innerHTML = orderTable(orders.slice(0, 8));
      const metrics = document.querySelector("#dashboardMetrics");
      if (state.user.role === "customer" && metrics) {
        const active = orders.filter((order) => !["delivered", "cancelled", "rejected"].includes(order.status)).length;
        const delivered = orders.filter((order) => order.status === "delivered").length;
        const total = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
        metrics.innerHTML = metricCard("▤", orders.length, "Total orders") + metricCard("◈", active, "Active orders") + metricCard("✓", delivered, "Completed") + metricCard("₱", peso(total), "Order value");
      } else if (state.user.role === "delivery" && metrics) {
        const deliveries = await api("/api/deliveries");
        const active = orders.filter((order) => !["delivered", "cancelled", "rejected"].includes(order.status)).length;
        const awaiting = orders.filter((order) => order.status === "awaiting_receipt_confirmation").length;
        metrics.innerHTML = metricCard("◈", active, "Assigned active orders") + metricCard("▤", deliveries.length, "Assigned deliveries") + metricCard("✓", orders.length - active, "Completed") + metricCard("!", awaiting, "Awaiting receipt confirmation");
      } else if (metrics) {
        const [summary, inventory, users, payments] = await Promise.all([
          api("/api/reports/summary"),
          api("/api/inventory"),
          state.user.role === "admin" ? api("/api/users") : Promise.resolve([]),
          state.user.role === "admin" ? api("/api/payments") : Promise.resolve([])
        ]);
        const low = inventory.filter((item) => Number(item.low_stock)).length;
        metrics.innerHTML = metricCard("▦", summary.productCount, "Products")
          + metricCard("▤", summary.orderCount, "Total orders")
          + metricCard("◈", low, "Low-stock items")
          + metricCard("₱", peso(summary.deliveredRevenue), "Delivered revenue");
        if (state.user.role === "admin" && users.length) {
          metrics.insertAdjacentHTML("beforeend", metricCard("◎", users.length, "Users")
            + metricCard("◇", users.filter((user) => user.role === "supplier").length, "Suppliers")
            + metricCard("◉", users.filter((user) => user.role === "customer").length, "Customers"));
        }
        if (state.user.role === "admin") renderPaymentMonitoring(payments);
      }
    }
    await refreshNotifications();
  } catch (error) {
    console.warn("Live workflow refresh failed", error);
  }
}

async function openNotificationsModal() {
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <section class="modal" role="dialog" aria-modal="true" aria-label="Notifications">
      <div class="modal-head"><h2>Notifications</h2><button class="text-button" data-close-notifications type="button">Close</button></div>
      <div class="modal-body" id="notificationList"><div class="loading"><div class="spinner"></div></div></div>
    </section>`;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector("[data-close-notifications]").addEventListener("click", close);
  modal.addEventListener("click", (event) => { if (event.target === modal) close(); });
  const list = modal.querySelector("#notificationList");
  try {
    const data = await api("/api/notifications");
    if (!data.notifications.length) {
      list.innerHTML = `<div class="empty">You have no notifications.</div>`;
      return;
    }
    list.innerHTML = `<div class="notification-list">${data.notifications.map((item) => `
      <article class="notification-item ${item.read ? "" : "unread"}">
        <div><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.message)}</p><small>${escapeHtml(item.created_at)}</small></div>
        ${item.entity_type === "order" && item.entity_id
          ? `<button class="btn btn-secondary btn-small" data-open-order-notification="${item.id}" data-notification-order="${item.entity_id}" data-notification-read="${item.read}" type="button">Open Order #${item.entity_id}</button>`
          : item.read ? "" : `<button class="btn btn-secondary btn-small" data-read-notification="${item.id}" type="button">Mark read</button>`}
      </article>`).join("")}</div>`;
    list.querySelectorAll("[data-open-order-notification]").forEach((button) => {
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          if (button.dataset.notificationRead === "0") {
            await api(`/api/notifications/${button.dataset.openOrderNotification}/read`, { method: "PATCH" });
          }
          const orderId = Number(button.dataset.notificationOrder);
          close();
          await refreshNotifications();
          openOrderDetails(orderId);
        } catch (error) {
          toast(error.message, "error");
          button.disabled = false;
        }
      });
    });
    list.querySelectorAll("[data-read-notification]").forEach((button) => {
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await api(`/api/notifications/${button.dataset.readNotification}/read`, { method: "PATCH" });
          close();
          await refreshNotifications();
          openNotificationsModal();
        } catch (error) {
          toast(error.message, "error");
          button.disabled = false;
        }
      });
    });
  } catch (error) {
    list.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function setLoading(target, message = "Loading...") {
  target.innerHTML = `<div class="loading"><div><div class="spinner"></div><div style="margin-top:8px">${escapeHtml(message)}</div></div></div>`;
}

function brand() {
  return `<div class="brand"><div class="brand-mark">F</div><span>FishTrack</span></div>`;
}

function passwordField(name, label, value = "", placeholder = "", autocomplete = "new-password", readOnly = false) {
  return `
    <div class="field">
      <label for="${name}">${escapeHtml(label)}</label>
      <div class="password-wrap">
        <input id="${name}" name="${name}" type="password" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="${autocomplete}" ${readOnly ? "readonly" : ""}>
        <button class="password-toggle" type="button" data-toggle-password="${name}" aria-label="Show password">Show</button>
      </div>
      <div class="field-error" id="${name}Error"></div>
    </div>`;
}

function bindPasswordToggles(root = document) {
  root.querySelectorAll("[data-toggle-password]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.querySelector(`#${CSS.escape(button.dataset.togglePassword)}`);
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      button.textContent = showing ? "Show" : "Hide";
      button.setAttribute("aria-label", showing ? "Show password" : "Hide password");
    });
  });
}

function renderAuth(mode) {
  const isRegister = mode === "register";
  app.innerHTML = `
    <main class="auth-shell">
      <section class="auth-panel">
        <div class="auth-card">
          ${brand()}
          <h1>${isRegister ? "Create an account" : "Welcome back"}</h1>
          <p class="auth-lead">${isRegister ? "Set up customer access to browse seafood and place delivery orders." : "Sign in to manage seafood orders and deliveries."}</p>
          <div id="authAlert"></div>
          <form id="authForm" novalidate autocomplete="${isRegister ? "on" : "off"}">
            ${isRegister ? `
              <div class="field"><label for="name">Full name</label><input id="name" name="name" autocomplete="name" placeholder="Juan Dela Cruz"><div class="field-error" id="nameError"></div></div>
              <div class="form-grid">
                <div class="field"><label for="phone">Phone</label><input id="phone" name="phone" autocomplete="tel" placeholder="0917 000 0000"></div>
              </div>
            ` : ""}
            <div class="field">
              <label for="email">Email address</label>
              <input id="email" name="email" type="email" autocomplete="${isRegister ? "email" : "off"}" placeholder="name@example.com" value="" ${isRegister ? "" : "readonly"}>
              <div class="field-error" id="emailError"></div>
            </div>
            ${isRegister ? passwordField("password", "Password") : passwordField("password", "Password", "", "", "off", true)}
            ${isRegister ? `
              <div class="field"><label for="address">Delivery address</label><textarea id="address" name="address" placeholder="House, street, city"></textarea></div>
            ` : ""}
            <button class="btn btn-block" id="authSubmit" type="submit">${isRegister ? "Create account" : "Sign in"}</button>
          </form>
          <div class="auth-switch">${isRegister ? "Already have an account?" : "New to FishTrack?"}
            <button class="text-button" type="button" id="authSwitch">${isRegister ? "Sign in" : "Create account"}</button>
          </div>
        </div>
      </section>
      <aside class="auth-aside">
        <div class="auth-aside-content">
          <p class="eyebrow">Sea-to-door operations</p>
          <h2>Fresh seafood, managed clearly.</h2>
          <p>Coordinate stock, customer orders and delivery progress from one reliable workspace.</p>
        </div>
      </aside>
    </main>`;

  bindPasswordToggles();
  if (!isRegister) {
    ["email", "password"].forEach((id) => {
      document.querySelector(`#${id}`).addEventListener("focus", (event) => {
        event.currentTarget.removeAttribute("readonly");
      }, { once: true });
    });
  }
  document.querySelector("#authSwitch").addEventListener("click", () => location.hash = isRegister ? "#/login" : "#/register");
  document.querySelector("#authForm").addEventListener("submit", handleAuthSubmit);
}

async function handleAuthSubmit(event) {
  event.preventEvent?.();
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  const errors = {};
  if (!data.email?.trim()) errors.email = "Email is required.";
  if (!/^.+@.+\..+$/.test(data.email || "")) errors.email = "Enter a valid email address.";
  if (!data.password) errors.password = "Password is required.";
  if (location.hash === "#/register") {
    if (!data.name?.trim()) errors.name = "Full name is required.";
    if (data.password.length < 8) errors.password = "Password must be at least 8 characters.";
  }
  form.querySelectorAll(".field-error").forEach((node) => node.textContent = "");
  for (const [field, message] of Object.entries(errors)) {
    const node = document.querySelector(`#${field}Error`);
    if (node) node.textContent = message;
  }
  if (Object.keys(errors).length) return;

  const submit = document.querySelector("#authSubmit");
  submit.disabled = true;
  submit.textContent = location.hash === "#/register" ? "Creating account..." : "Signing in...";
  try {
    const isRegister = location.hash === "#/register";
    const result = await api(isRegister ? "/api/auth/register" : "/api/auth/login", {
      method: "POST",
      body: JSON.stringify(isRegister ? data : { email: data.email, password: data.password })
    });
    state.token = result.token;
    state.user = result.user;
    localStorage.setItem("fishToken", result.token);
    toast(isRegister ? "Account created successfully." : `Welcome, ${result.user.name}.`);
    location.hash = "#/dashboard";
  } catch (error) {
    const alert = document.querySelector("#authAlert");
    alert.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  } finally {
    submit.disabled = false;
    submit.textContent = location.hash === "#/register" ? "Create account" : "Sign in";
  }
}

function navItems() {
  const role = state.user.role;
  const items = [{ id: "dashboard", label: "Dashboard", icon: icons.dashboard }];
  items.push({ id: "catalog", label: "Fish Catalog", icon: icons.catalog });
  if (role === "customer") {
    items.push({ id: "orders", label: "My Orders", icon: icons.orders }, { id: "cart", label: "Cart", icon: "▣" });
  } else {
    items.push({ id: "orders", label: "Orders", icon: icons.orders });
  }
  if (["admin", "supplier"].includes(role)) {
    items.push({ id: "products", label: "Products", icon: icons.products }, { id: "inventory", label: "Inventory", icon: icons.inventory });
  }
  if (["admin", "supplier", "delivery"].includes(role)) items.push({ id: "deliveries", label: "Deliveries", icon: icons.deliveries });
  if (role === "admin") {
    items.push({ id: "users", label: "Users", icon: icons.users });
    items.push({ id: "create-accounts", label: "Create Accounts", icon: "+" });
  }
  items.push({ id: "profile", label: "Profile", icon: icons.profile });
  return items;
}

function routeName() {
  return location.hash.replace(/^#\/?/, "").split("/")[0] || "dashboard";
}

function renderShell(title) {
  stopWorkflowRefresh();
  const route = routeName();
  app.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar" id="sidebar">
        ${brand()}
        <nav class="nav-list" aria-label="Main navigation">
          ${navItems().map((item) => `
            <a class="nav-item ${route === item.id ? "active" : ""}" href="#/${item.id}">
              <span class="nav-icon">${item.icon}</span><span>${item.label}</span>
            </a>`).join("")}
        </nav>
        <div class="sidebar-footer">
          <div class="sidebar-user">
            <div class="avatar">${initials(state.user.name)}</div>
            <div><strong>${escapeHtml(state.user.name)}</strong><span>${escapeHtml(state.user.role)}</span></div>
          </div>
          <button class="nav-item" id="logoutButton" type="button"><span class="nav-icon">${icons.logout}</span><span>Log out</span></button>
        </div>
      </aside>
      <div class="main-area">
        <header class="topbar">
          <button class="mobile-menu" id="menuButton" type="button" aria-label="Open navigation">☰</button>
          <div class="topbar-title">FishTrack Operations</div>
          <div class="topbar-actions"><button class="notification-button" id="notificationsButton" type="button">Notifications <span id="notificationCount" class="notification-count" hidden>0</span></button><span class="status">${escapeHtml(state.user.role)}</span></div>
        </header>
        <main class="content" id="pageContent"></main>
      </div>
    </div>`;
  document.querySelector("#menuButton").addEventListener("click", () => document.querySelector("#sidebar").classList.toggle("open"));
  document.querySelector("#logoutButton").addEventListener("click", logout);
  document.querySelector("#notificationsButton").addEventListener("click", openNotificationsModal);
  document.querySelectorAll(".nav-item").forEach((link) => link.addEventListener("click", () => document.querySelector("#sidebar").classList.remove("open")));
  refreshNotifications();
  state.workflowRefresh = setInterval(refreshWorkflowView, 10000);
  return document.querySelector("#pageContent");
}

async function logout() {
  try { await api("/api/auth/logout", { method: "POST" }); } catch {}
  localStorage.removeItem("fishToken");
  state.token = null;
  state.user = null;
  toast("You have been logged out.");
  location.hash = "#/login";
}

async function loadSession() {
  if (!state.token) return false;
  try {
    const data = await api("/api/auth/me");
    state.user = data.user;
    return true;
  } catch {
    return false;
 
  }
}


function metricCard(icon, value, label) {
  return `<article class="metric-card"><div class="metric-icon">${icon}</div><div><strong>${escapeHtml(value)}</strong><span>${escapeHtml(label)}</span></div></article>`;
}

async function renderDashboard() {
  const target = renderShell("Dashboard");
  target.innerHTML = `
    <div class="page-head"><div><h1>Dashboard</h1><p>Overview of current seafood operations</p></div></div>
    <div id="dashboardMetrics" class="metric-grid"></div>
    <div class="panel-grid">
      <section class="panel"><div class="panel-head"><h2>Recent orders</h2></div><div id="recentOrders" class="table-wrap"></div></section>
      <section class="panel"><div class="panel-head"><h2>Low-stock alerts</h2></div><div id="lowStock"></div></section>
    </div>`;
  if (state.user.role === "admin") {
    target.insertAdjacentHTML("beforeend", `
      <section class="panel payment-monitoring">
        <div class="panel-head"><h2>Payment monitoring</h2></div>
        <div id="paymentMonitoring" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div>
      </section>`);
  }
  const metrics = document.querySelector("#dashboardMetrics");
  const recent = document.querySelector("#recentOrders");
  setLoading(metrics, "Loading overview...");

  try {
    if (state.user.role === "customer") {
      const [orders, products] = await Promise.all([api("/api/orders"), api("/api/products")]);
      const active = orders.filter((order) => !["delivered", "cancelled", "rejected"].includes(order.status)).length;
      const delivered = orders.filter((order) => order.status === "delivered").length;
      const pending = orders.filter((order) => order.status === "pending").length;
      const total = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
      metrics.innerHTML = metricCard("▤", orders.length, "Total orders") + metricCard("◈", active, "Active orders") + metricCard("✓", delivered, "Completed") + metricCard("₱", peso(total), "Order value");
      recent.innerHTML = orderTable(orders.slice(0, 8));
      document.querySelector("#lowStock").innerHTML = `
        <div class="panel-body">${products.slice(0, 5).map((product) => `
          <div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)">
            <strong>${escapeHtml(product.name)}</strong><span class="stock ${Number(product.quantity) <= Number(product.low_stock_threshold || 10) ? "low" : ""}">${product.quantity} ${escapeHtml(product.unit || "kg")}</span>
          </div>`).join("")}</div>`;
    } else if (state.user.role === "delivery") {
      const [orders, deliveries] = await Promise.all([api("/api/orders"), api("/api/deliveries")]);
      const active = orders.filter((order) => !["delivered", "cancelled", "rejected"].includes(order.status)).length;
      const awaiting = orders.filter((order) => order.status === "awaiting_receipt_confirmation").length;
      metrics.innerHTML = metricCard("◈", active, "Assigned active orders")
        + metricCard("▤", deliveries.length, "Assigned deliveries")
        + metricCard("✓", orders.length - active, "Completed")
        + metricCard("!", awaiting, "Awaiting receipt confirmation");
      recent.innerHTML = orderTable(orders.slice(0, 8));
      document.querySelector("#lowStock").innerHTML = `<div class="empty">Your assigned orders and delivery actions are in Orders and Deliveries.</div>`;
    } else {
      const [summary, orders, inventory, users, payments] = await Promise.all([
        api("/api/reports/summary"),
        api("/api/orders"),
        api("/api/inventory"),
        state.user.role === "admin" ? api("/api/users") : Promise.resolve([]),
        state.user.role === "admin" ? api("/api/payments") : Promise.resolve([])
      ]);
      const low = inventory.filter((item) => Number(item.low_stock)).length;
      metrics.innerHTML = metricCard("▦", summary.productCount, "Products")
        + metricCard("▤", summary.orderCount, "Total orders")
        + metricCard("◈", low, "Low-stock items")
        + metricCard("₱", peso(summary.deliveredRevenue), "Delivered revenue");
      recent.innerHTML = orderTable(orders.slice(0, 8));
      const lowItems = inventory.filter((item) => Number(item.low_stock)).slice(0, 6);
      document.querySelector("#lowStock").innerHTML = lowItems.length
        ? `<div class="panel-body">${lowItems.map((item) => `
            <div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)">
              <strong>${escapeHtml(item.name)}</strong><span class="stock low">${item.quantity} left</span>
            </div>`).join("")}</div>`
        : `<div class="empty">No low-stock alerts</div>`;
      if (state.user.role === "admin" && users.length) {
        const customers = users.filter((user) => user.role === "customer").length;
        const suppliers = users.filter((user) => user.role === "supplier").length;
        metrics.insertAdjacentHTML("beforeend", metricCard("◎", users.length, "Users") + metricCard("◇", suppliers, "Suppliers") + metricCard("◉", customers, "Customers"));
      }
      if (state.user.role === "admin") renderPaymentMonitoring(payments);
    }
  } catch (error) {
    metrics.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderPaymentMonitoring(payments) {
  const container = document.querySelector("#paymentMonitoring");
  if (!container) return;
  if (!payments.length) {
    container.innerHTML = `<div class="empty">No payment records found.</div>`;
    return;
  }
  container.innerHTML = `<table><thead><tr><th>Order</th><th>Customer</th><th>Payment method</th><th>Payment status</th><th>Total</th><th>Reference</th><th>Payment date</th><th>Transaction details</th><th></th></tr></thead><tbody>
    ${payments.map((payment) => `<tr>
      <td><strong>#${payment.order_id}</strong></td>
      <td>${escapeHtml(payment.customer_name)}</td>
      <td>${escapeHtml(formatPaymentMethod(payment))}</td>
      <td><span class="status ${escapeHtml(payment.payment_status)}">${statusLabel(payment.payment_status)}</span></td>
      <td>${peso(payment.amount)}</td>
      <td>${escapeHtml(payment.provider_reference || "—")}</td>
      <td>${escapeHtml(payment.payment_date || payment.created_at)}</td>
      <td>${escapeHtml(payment.payment_channel || payment.refund_reference || "—")}</td>
      <td><button class="btn btn-secondary btn-small" data-payment-order-details="${payment.order_id}" type="button">Details</button></td>
    </tr>`).join("")}
  </tbody></table>`;
  container.querySelectorAll("[data-payment-order-details]").forEach((button) => {
    button.addEventListener("click", () => openOrderDetails(Number(button.dataset.paymentOrderDetails)));
  });
}

function orderTable(orders) {
  if (!orders.length) return `<div class="empty">No orders to display</div>`;
  const amountLabel = state.user.role === "supplier" ? "Items subtotal" : "Total";
  return `<table><thead><tr><th>Order</th><th>Status</th><th>Payment method</th><th>Payment status</th><th>Delivery address</th><th>${amountLabel}</th><th>Date</th></tr></thead><tbody>
    ${orders.map((order) => {
      const progressStatus = effectiveOrderStatus(order);
      const amount = state.user.role === "supplier" ? order.supplier_subtotal : order.total;
      return `<tr><td><strong>#${order.id}</strong></td><td><span class="status ${escapeHtml(progressStatus)}">${statusLabel(progressStatus)}</span></td><td>${escapeHtml(formatPaymentMethod(order))}</td><td><span class="status ${escapeHtml(order.payment_status || "pending")}">${statusLabel(order.payment_status || "pending")}</span></td><td>${escapeHtml(order.delivery_address || "Not provided")}</td><td>${peso(amount)}</td><td>${escapeHtml(String(order.created_at || "").slice(0, 10))}</td></tr>`;
    }).join("")}
  </tbody></table>`;
}

async function renderCatalog() {
  const target = renderShell("Fish Catalog");
  target.innerHTML = `
    <div class="page-head"><div><h1>Fish Catalog</h1><p>Browse available seafood and add items to your cart</p></div>
      ${state.user.role === "customer" ? `<button class="btn" id="openCart">View cart (${state.cart.reduce((sum, item) => sum + item.quantity, 0)})</button>` : ""}
    </div>
    <section class="shop-hero">
      <div class="shop-hero-copy">
        <span class="shop-hero-label">Fresh from the coast</span>
        <h2>Seafood worth bringing home.</h2>
        <p>Fresh, carefully handled selections for everyday meals and bulk orders.</p>
        <button class="btn shop-hero-button" type="button" id="shopNowButton">Shop seafood</button>
      </div>
    </section>
    <div class="toolbar">
      <div class="search"><input id="productSearch" type="search" placeholder="Search fish or description"></div>
      <select class="filter-select" id="categoryFilter"><option value="all">All categories</option></select>
    </div>
    <div id="productGrid" class="product-grid"><div class="loading"><div class="spinner"></div></div></div>`;
  document.querySelector("#openCart")?.addEventListener("click", () => location.hash = "#/cart");
  document.querySelector("#shopNowButton")?.addEventListener("click", () => {
    document.querySelector("#productSearch")?.focus();
  });
  try {
    const [products, categories] = await Promise.all([
      api("/api/products"),
      state.token ? api("/api/categories").catch(() => []) : Promise.resolve([])
    ]);
    state.products = products;
    const select = document.querySelector("#categoryFilter");
    categories.forEach((category) => select.insertAdjacentHTML("beforeend", `<option value="${escapeHtml(category.name)}">${escapeHtml(category.name)}</option>`));
    const search = document.querySelector("#productSearch");
    search.addEventListener("input", () => { state.search = search.value.toLowerCase(); renderProductGrid(); });
    select.addEventListener("change", () => { state.category = select.value; renderProductGrid(); });
    renderProductGrid();
  } catch (error) {
    document.querySelector("#productGrid").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderProductGrid() {
  const grid = document.querySelector("#productGrid");
  if (!grid) return;
  const products = state.products.filter((product) => {
    const matchesCategory = state.category === "all" || product.category_name === state.category;
    const haystack = `${product.name} ${product.description || ""}`.toLowerCase();
    return matchesCategory && haystack.includes(state.search);
  });
  if (!products.length) {
    grid.innerHTML = `<div class="empty">No products match your filters</div>`;
    return;
  }
  grid.innerHTML = products.map((product) => {
    const available = Math.max(0, Number(product.quantity) - cartQuantityFor(product.id));
    const inCart = cartQuantityFor(product.id);
    const unit = product.unit || "kg";
    const stockState = available === 0 ? "out" : available <= Number(product.low_stock_threshold || 10) ? "low" : "";
    return `
      <article class="product-card">
        <div class="product-visual" aria-hidden="true">◉</div>
        <div class="product-card-body">
          <span class="product-category">${escapeHtml(product.category_name || "Seafood")}</span>
          <h3>${escapeHtml(product.name)}</h3>
          <p>${escapeHtml(product.description || "Fresh wholesale seafood")}</p>
          <div class="product-meta">
            <span class="product-price"><strong>${peso(product.price)}</strong><small>per ${escapeHtml(unit)}</small></span>
            <span class="stock ${stockState}">${available === 0 ? "Out of stock" : `${available} available`}</span>
          </div>
          ${state.user.role === "customer" ? `
            <div class="product-card-actions">
              <span class="product-cart-count" aria-live="polite">${inCart ? `${inCart} in your cart` : "&nbsp;"}</span>
              <div class="product-card-buttons">
                <button class="btn btn-secondary btn-block" data-buy-now="${product.id}" aria-label="Buy ${escapeHtml(product.name)} now" ${available < 1 ? "disabled" : ""}>${available < 1 ? "Out of stock" : "Buy now"}</button>
                <button class="btn btn-block" data-add-product="${product.id}" aria-label="Add ${escapeHtml(product.name)} to cart" ${available < 1 ? "disabled" : ""}>
                  ${available === 0 ? "Out of stock" : inCart ? "Add another" : "Add to cart"}
                </button>
              </div>
            </div>` : ""}
        </div>
      </article>`;
  }).join("");
  grid.querySelectorAll("[data-buy-now]").forEach((button) => {
    button.addEventListener("click", () => openBuyNowModal(Number(button.dataset.buyNow)));
  });
  grid.querySelectorAll("[data-add-product]").forEach((button) => {
    button.addEventListener("click", () => addToCart(Number(button.dataset.addProduct)));
  });
}

function cartQuantityFor(productId) {
  return Number(state.cart.find((item) => item.productId === productId)?.quantity || 0);
}

function addToCart(productId) {
  const product = state.products.find((item) => item.id === productId);
  if (!product) return;
  const existing = state.cart.find((item) => item.productId === productId);
  const quantity = existing ? existing.quantity + 1 : 1;
  if (quantity > Number(product.quantity)) {
    toast("Not enough stock available.", "error");
    return;
  }
  if (existing) existing.quantity = quantity;
  else state.cart.push({ productId, quantity, name: product.name, price: Number(product.price), unit: product.unit, quantityAvailable: Number(product.quantity) });
  localStorage.setItem("fishCart", JSON.stringify(state.cart));
  renderProductGrid();
  toast(`${product.name} added to cart.`);
  const button = document.querySelector("#openCart");
  if (button) button.textContent = `View cart (${state.cart.reduce((sum, item) => sum + item.quantity, 0)})`;
}

function openBuyNowModal(productId) {
  const product = state.products.find((item) => item.id === productId);
  if (!product) return;
  const available = Math.max(0, Number(product.quantity) - cartQuantityFor(product.id));
  if (available < 1) return toast("Not enough stock available.", "error");
  const savedAddress = String(state.user.address || "").trim();
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <section class="modal buy-now-modal" role="dialog" aria-modal="true" aria-label="Buy now">
      <div class="modal-head"><h2>Buy now</h2><button class="text-button" data-close-buy-now type="button">Cancel</button></div>
      <form class="modal-body" id="buyNowForm">
        <div class="buy-now-product">
          <strong>${escapeHtml(product.name)}</strong>
          <span>${peso(product.price)} per ${escapeHtml(product.unit || "kg")} · ${available} available</span>
        </div>
        <div class="form-grid">
          <div class="field"><label for="buyNowQuantity">Quantity (${escapeHtml(product.unit || "kg")})</label><input id="buyNowQuantity" type="number" min="1" max="${available}" step="1" value="1" required></div>
          <div class="field"><label for="buyNowShipping">Shipping fee (PHP)</label><input id="buyNowShipping" type="number" min="0" step="1" value="80" required></div>
        </div>
        ${savedAddress
          ? `<div class="buy-now-address"><span>Delivery address</span><strong>${escapeHtml(savedAddress)}</strong></div>`
          : `<div class="field"><label for="buyNowAddress">Delivery address</label><textarea id="buyNowAddress" placeholder="House, street, city" required></textarea></div>`}
        <div class="buy-now-payment"><span>Payment method</span><strong>Cash on delivery</strong></div>
        <div id="buyNowSummary"></div>
        <div id="buyNowError" role="alert"></div>
        <div class="modal-actions"><button class="btn" id="confirmBuyNow" type="submit">Place order</button></div>
      </form>
    </section>`;
  document.body.appendChild(modal);
  const quantityInput = modal.querySelector("#buyNowQuantity");
  const shippingInput = modal.querySelector("#buyNowShipping");
  const summary = modal.querySelector("#buyNowSummary");
  const errorMessage = modal.querySelector("#buyNowError");
  const submitButton = modal.querySelector("#confirmBuyNow");
  const idempotencyKey = crypto.randomUUID();
  const close = () => modal.remove();
  const updateSummary = () => {
    const quantity = Number(quantityInput.value);
    const fee = Number(shippingInput.value);
    const validQuantity = Number.isInteger(quantity) && quantity >= 1 && quantity <= available;
    const validFee = shippingInput.value.trim() !== "" && Number.isFinite(fee) && fee >= 0;
    summary.innerHTML = `
      <div class="summary-row"><span>Subtotal</span><strong>${peso(validQuantity ? Number(product.price) * quantity : 0)}</strong></div>
      <div class="summary-row"><span>Shipping fee</span><strong>${peso(validFee ? fee : 0)}</strong></div>
      <div class="summary-row total"><span>Total</span><span>${peso((validQuantity ? Number(product.price) * quantity : 0) + (validFee ? fee : 0))}</span></div>`;
    submitButton.disabled = !validQuantity || !validFee;
  };
  modal.querySelector("[data-close-buy-now]").addEventListener("click", close);
  modal.addEventListener("click", (event) => { if (event.target === modal) close(); });
  quantityInput.addEventListener("input", updateSummary);
  shippingInput.addEventListener("input", updateSummary);
  updateSummary();
  modal.querySelector("#buyNowForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const quantity = Number(quantityInput.value);
    const shippingFee = Number(shippingInput.value);
    const address = savedAddress || String(modal.querySelector("#buyNowAddress")?.value || "").trim();
    if (!address) {
      errorMessage.className = "form-alert";
      errorMessage.textContent = "Enter a delivery address to place this order.";
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > available || !Number.isFinite(shippingFee) || shippingFee < 0) {
      errorMessage.className = "form-alert";
      errorMessage.textContent = "Enter a valid quantity and shipping fee.";
      return;
    }
    submitButton.disabled = true;
    submitButton.textContent = "Placing order...";
    errorMessage.className = "";
    errorMessage.textContent = "";
    try {
      const result = await api("/api/orders", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          deliveryAddress: address,
          deliveryFee: shippingFee,
          paymentMethod: "cash_on_delivery",
          items: [{ productId: product.id, quantity }]
        })
      });
      modal.remove();
      toast(`Order #${result.id} placed. Pay by cash on delivery.`);
      location.hash = "#/orders";
    } catch (error) {
      errorMessage.className = "form-alert";
      errorMessage.textContent = error.message;
      submitButton.disabled = false;
      submitButton.textContent = "Place order";
    }
  });
}

async function renderCart() {
  if (state.user.role !== "customer") return location.hash = "#/dashboard";
  const target = renderShell("Cart");
  target.innerHTML = `
    <div class="page-head"><div><h1>Shopping cart</h1><p>Review quantities before placing the order</p></div></div>
    <div class="cart-layout">
      <section class="panel"><div class="panel-head"><h2>Cart items</h2></div><div id="cartItems"></div></section>
      <aside class="panel"><div class="panel-head"><h2>Order summary</h2></div><div class="panel-body">
        <div class="field"><label for="deliveryAddress">Delivery address</label><textarea id="deliveryAddress" name="deliveryAddress" placeholder="House, street, city"></textarea></div>
        <div class="field"><label for="deliveryFee">Delivery fee</label><input id="deliveryFee" type="number" min="0" step="1" value="80"></div>
        <fieldset class="field payment-methods">
          <legend>Payment method</legend>
          <label class="payment-option">
            <input type="radio" name="paymentMethod" value="cash_on_delivery" checked>
            <span><strong>Cash on delivery</strong><small>Pay the delivery person when your order arrives.</small></span>
          </label>
          <label class="payment-option">
            <input type="radio" name="paymentMethod" value="online">
            <span><strong>Online payment</strong><small>Choose GCash, Maya, card, or bank transfer.</small></span>
          </label>
          <button class="text-button" id="changePaymentChannel" type="button" hidden>Choose online payment method</button>
        </fieldset>
        <div id="cartSummary"></div>
        <button class="btn btn-block" id="submitOrder" type="button">Place order</button>
      </div></aside>
    </div>`;
  try {
    const me = await api("/api/auth/me");
    document.querySelector("#deliveryAddress").value = me.user.address || "";
  } catch {}
  renderCartItems();
  document.querySelector("#submitOrder").addEventListener("click", submitOrder);
  document.querySelector("#deliveryFee").addEventListener("input", renderCartSummary);
  document.querySelectorAll('input[name="paymentMethod"]').forEach((input) => {
    input.addEventListener("change", () => {
      if (input.value === "online") openOnlinePaymentModal();
      else {
        state.paymentChannel = null;
        updatePaymentAction();
      }
    });
  });
  document.querySelector("#changePaymentChannel").addEventListener("click", openOnlinePaymentModal);
}

function openOnlinePaymentModal() {
  const subtotal = state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const fee = Math.max(0, Number(document.querySelector("#deliveryFee")?.value) || 0);
  const hadChannel = Boolean(state.paymentChannel);
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <section class="modal" role="dialog" aria-modal="true" aria-label="Choose online payment method">
      <div class="modal-head"><h2>Online payment</h2><button class="text-button" data-close-online-payment type="button">Cancel</button></div>
      <div class="modal-body">
        <div class="field"><label for="onlinePaymentChannel">Payment method</label>
          <select id="onlinePaymentChannel">
            <option value="GCASH">GCash</option>
            <option value="PAYMAYA">Maya</option>
            <option value="CREDIT_CARD">Credit/debit card</option>
            <option value="BANK_TRANSFER">Bank transfer</option>
          </select>
        </div>
        <div class="summary-row total"><span>Amount due</span><span>${peso(subtotal + fee)}</span></div>
        <p class="payment-security-note"><strong>Test mode only:</strong> FishTrack accepts Xendit sandbox credentials only. No real money will be processed.</p>
        <p class="payment-security-note">You’ll enter account or card details on Xendit’s secure checkout. FishTrack does not ask for or store your banking passwords or payment credentials. Available channels depend on gateway setup.</p>
        <div class="modal-actions"><button class="btn" id="confirmOnlinePayment" type="button">Continue</button></div>
      </div>
    </section>`;
  document.body.appendChild(modal);
  const channelSelect = modal.querySelector("#onlinePaymentChannel");
  channelSelect.value = state.paymentChannel || "GCASH";
  const cancel = () => {
    modal.remove();
    if (!hadChannel) {
      document.querySelector('input[name="paymentMethod"][value="cash_on_delivery"]').checked = true;
      state.paymentChannel = null;
    }
    updatePaymentAction();
  };
  modal.querySelector("[data-close-online-payment]").addEventListener("click", cancel);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) cancel();
  });
  modal.querySelector("#confirmOnlinePayment").addEventListener("click", () => {
    state.paymentChannel = channelSelect.value;
    modal.remove();
    updatePaymentAction();
  });
}

function updatePaymentAction() {
  const online = document.querySelector('input[name="paymentMethod"][value="online"]')?.checked;
  const submit = document.querySelector("#submitOrder");
  const changeChannel = document.querySelector("#changePaymentChannel");
  if (submit) submit.textContent = online ? "Place order & pay" : "Place order";
  if (changeChannel) {
    changeChannel.hidden = !online;
    changeChannel.textContent = state.paymentChannel
      ? `Payment method: ${paymentChannelLabel(state.paymentChannel)} (change)`
      : "Choose online payment method";
  }
}

function renderCartItems() {
  const container = document.querySelector("#cartItems");
  if (!state.cart.length) {
    container.innerHTML = `<div class="empty">Your cart is empty<br><button class="text-button" id="browseButton">Browse products</button></div>`;
    container.querySelector("#browseButton")?.addEventListener("click", () => location.hash = "#/catalog");
    renderCartSummary();
    return;
  }
  container.innerHTML = state.cart.map((item) => `
    <div class="cart-item">
      <div class="avatar">F</div>
      <div><strong>${escapeHtml(item.name)}</strong><small>${peso(item.price)} / ${escapeHtml(item.unit || "kg")}</small></div>
      <div class="quantity"><button class="text-button" data-cart-minus="${item.productId}" type="button">−</button><input aria-label="Quantity" data-cart-quantity="${item.productId}" type="number" min="1" value="${item.quantity}"><button class="text-button" data-cart-plus="${item.productId}" type="button">+</button></div>
      <strong class="cart-total">${peso(item.price * item.quantity)}</strong>
    </div>`).join("");
  container.querySelectorAll("[data-cart-minus]").forEach((button) => button.addEventListener("click", () => updateCartQuantity(Number(button.dataset.cartMinus), -1)));
  container.querySelectorAll("[data-cart-plus]").forEach((button) => button.addEventListener("click", () => updateCartQuantity(Number(button.dataset.cartPlus), 1)));
  container.querySelectorAll("[data-cart-quantity]").forEach((input) => input.addEventListener("change", () => setCartQuantity(Number(input.dataset.cartQuantity), Number(input.value))));
  renderCartSummary();
}

function setCartQuantity(productId, quantity) {
  const item = state.cart.find((cartItem) => cartItem.productId === productId);
  if (!item) return;
  if (!Number.isInteger(quantity) || quantity < 1) quantity = 1;
  if (quantity > item.quantityAvailable) quantity = item.quantityAvailable;
  item.quantity = quantity;
  localStorage.setItem("fishCart", JSON.stringify(state.cart));
  renderCartItems();
}

function updateCartQuantity(productId, delta) {
  const item = state.cart.find((cartItem) => cartItem.productId === productId);
  if (!item) return;
  const next = item.quantity + delta;
  if (next < 1) {
    state.cart = state.cart.filter((cartItem) => cartItem.productId !== productId);
  } else {
    if (next > item.quantityAvailable) return toast("Not enough stock available.", "error");
    item.quantity = next;
  }
  localStorage.setItem("fishCart", JSON.stringify(state.cart));
  renderCartItems();
}

function renderCartSummary() {
  const subtotal = state.cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const fee = Math.max(0, Number(document.querySelector("#deliveryFee")?.value) || 0);
  document.querySelector("#cartSummary").innerHTML = `
    <div class="summary-row"><span>Subtotal</span><strong>${peso(subtotal)}</strong></div>
    <div class="summary-row"><span>Delivery fee</span><strong>${peso(fee)}</strong></div>
    <div class="summary-row total"><span>Total</span><span>${peso(subtotal + fee)}</span></div>`;
  const submit = document.querySelector("#submitOrder");
  if (submit) submit.disabled = state.cart.length === 0;
}

async function submitOrder() {
  const address = document.querySelector("#deliveryAddress").value.trim();
  const fee = Number(document.querySelector("#deliveryFee").value);
  const paymentMethod = document.querySelector('input[name="paymentMethod"]:checked')?.value || "cash_on_delivery";
  if (!address) return toast("Delivery address is required.", "error");
  if (!Number.isFinite(fee) || fee < 0) return toast("Delivery fee must be zero or more.", "error");
  if (paymentMethod === "online" && !state.paymentChannel) return toast("Choose an online payment method first.", "error");
  const submit = document.querySelector("#submitOrder");
  submit.disabled = true;
  submit.textContent = "Submitting...";
  try {
    const result = await api("/api/orders", {
      method: "POST",
      body: JSON.stringify({
        deliveryAddress: address,
        deliveryFee: fee,
        paymentMethod,
        items: state.cart.map((item) => ({ productId: item.productId, quantity: item.quantity }))
      })
    });
    state.cart = [];
    localStorage.removeItem("fishCart");
    if (paymentMethod === "online") {
      try {
        const payment = await api(`/api/payments/${result.id}/request`, {
          method: "POST",
          body: JSON.stringify({ paymentChannel: state.paymentChannel })
        });
        if (!payment.checkoutUrl) throw new Error("The payment provider did not return a checkout link.");
        window.location.assign(payment.checkoutUrl);
        return;
      } catch (error) {
        location.hash = "#/orders";
        toast(`Order #${result.id} was placed, but online checkout could not be started. Open order details to try again. ${error.message}`, "error");
        return;
      }
    }
    toast(`Order #${result.id} submitted successfully.`);
    location.hash = "#/orders";
  } catch (error) {
    toast(error.message, "error");
  } finally {
    submit.disabled = false;
    submit.textContent = "Place order";
  }
}

async function renderOrders() {
  const target = renderShell("Orders");
  target.innerHTML = `
    <div class="page-head"><div><h1>${state.user.role === "customer" ? "My orders" : "Orders"}</h1><p>Track order status and fulfillment progress</p></div></div>
    ${state.user.role === "admin" ? `<section class="panel order-queues"><div class="panel-head"><h2>Items requiring review</h2></div><div class="panel-body" id="adminOrderQueues"><div class="loading"><div class="spinner"></div></div></div></section>` : ""}
    <div class="toolbar"><div class="search"><input id="orderSearch" type="search" placeholder="Search order number or address"></div>
      <select class="filter-select" id="orderStatusFilter"><option value="all">All statuses</option>${orderFilterStatuses.map((status) => `<option value="${status}">${statusLabel(status)}</option>`).join("")}</select>
    </div>
    <section class="panel"><div id="ordersTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>`;
  try {
    const orders = await api("/api/orders");
    window.currentOrders = orders;
    renderOrderTable();
    if (state.user.role === "admin") await refreshAdminOrderQueues();
    document.querySelector("#orderSearch").addEventListener("input", renderOrderTable);
    document.querySelector("#orderStatusFilter").addEventListener("change", renderOrderTable);
  } catch (error) {
    document.querySelector("#ordersTable").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

async function refreshAdminOrderQueues() {
  const container = document.querySelector("#adminOrderQueues");
  if (!container) return;
  try {
    const [cancellations, payments] = await Promise.all([
      api("/api/orders/cancellation-requests"),
      api("/api/payments/verifications/pending")
    ]);
    container.innerHTML = `<div class="order-queue-grid">
      <section><h3>Cancellation requests <span class="status pending">${cancellations.length}</span></h3>
        ${cancellations.length ? cancellations.map((request) => `<article class="order-queue-item"><div><strong>Order #${request.order_id}</strong><small>${escapeHtml(request.customer_name)} · ${statusLabel(request.order_status)}</small><p>${escapeHtml(request.reason)}</p></div><button class="btn btn-secondary btn-small" data-review-order="${request.order_id}" type="button">Review</button></article>`).join("") : `<div class="empty">No pending cancellation requests.</div>`}
      </section>
      <section><h3>Payment verification <span class="status pending">${payments.length}</span></h3>
        ${payments.length ? payments.map((request) => `<article class="order-queue-item"><div><strong>Order #${request.order_id}</strong><small>${escapeHtml(request.customer_name)} · ${peso(request.amount)} · ${statusLabel(request.payment_status)}</small></div><button class="btn btn-secondary btn-small" data-review-order="${request.order_id}" type="button">Review Payment</button></article>`).join("") : `<div class="empty">No pending payment verifications.</div>`}
      </section>
    </div>`;
    container.querySelectorAll("[data-review-order]").forEach((button) => {
      button.addEventListener("click", () => openOrderDetails(Number(button.dataset.reviewOrder)));
    });
  } catch (error) {
    container.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderOrderTable() {
  const container = document.querySelector("#ordersTable");
  if (!container) return;
  const search = (document.querySelector("#orderSearch")?.value || "").toLowerCase();
  const status = document.querySelector("#orderStatusFilter")?.value || "all";
  const filtered = (window.currentOrders || []).filter((order) => {
    const haystack = `#${order.id} ${order.delivery_address || ""}`.toLowerCase();
    return haystack.includes(search) && (status === "all" || effectiveOrderStatus(order) === status);
  });
  if (!filtered.length) {
    container.innerHTML = `<div class="empty">No matching orders</div>`;
    return;
  }
  const supplierView = state.user.role === "supplier";
  const amountHeaders = supplierView ? "<th>Items subtotal</th>" : "<th>Subtotal</th><th>Total</th>";
  container.innerHTML = `<table><thead><tr><th>Order</th><th>Status</th><th>Payment method</th><th>Payment status</th><th>Address</th>${amountHeaders}<th>Date</th><th>Action</th></tr></thead><tbody>
    ${filtered.map((order) => {
      const progressStatus = effectiveOrderStatus(order);
      const amounts = supplierView
        ? `<td>${peso(order.supplier_subtotal)}</td>`
        : `<td>${peso(order.subtotal)}</td><td>${peso(order.total)}</td>`;
      return `
      <tr><td><strong>#${order.id}</strong></td><td><span class="status ${escapeHtml(progressStatus)}">${statusLabel(progressStatus)}</span></td><td>${escapeHtml(formatPaymentMethod(order))}</td><td><span class="status ${escapeHtml(order.payment_status || "pending")}">${statusLabel(order.payment_status || "pending")}</span></td><td>${escapeHtml(order.delivery_address || "Not provided")}</td>${amounts}<td>${escapeHtml(String(order.created_at || "").slice(0, 10))}</td>
      <td><button class="btn btn-secondary btn-small" data-order-details="${order.id}" type="button">Details</button></td></tr>`;
    }).join("")}
  </tbody></table>`;
  container.querySelectorAll("[data-order-details]").forEach((button) => button.addEventListener("click", () => openOrderDetails(Number(button.dataset.orderDetails))));
}

async function openOrderDetails(orderId) {
  try {
    const order = await api(`/api/orders/${orderId}`);
    const activeSuppliers = state.user.role === "admin" && order.status === "pending"
      ? await api("/api/suppliers")
      : [];
    const progressStatus = effectiveOrderStatus(order);
    const currentIndex = deliveryProgressStatuses.indexOf(progressStatus);
    const terminalMessage = terminalProgressMessage(progressStatus);
    const paymentMethodText = formatPaymentMethod(order.payment);
    const supplierFulfillmentStatus = order.supplier_fulfillment_status || order.status;
    const orderStatusAction = state.user.role === "admin" && order.status === "pending"
      ? { status: "confirmed", label: "Confirm order" }
      : state.user.role === "supplier" ? ({
      confirmed: { status: "preparing", label: "Start preparing" },
      preparing: { status: "ready", label: "Mark as Ready for Dispatch" }
    }[supplierFulfillmentStatus] || null) : null;
    const canAssignRider = state.user.role === "admin"
      && order.status === "ready"
      && order.delivery?.status === "pending"
      && !order.delivery.personnel_id;
    const deliveryAction = state.user.role === "delivery" && order.delivery?.personnel_id === state.user.id
      ? order.status === "assigned"
        ? { status: "in_transit", label: "Confirm Pickup" }
        : order.status === "in_transit"
          ? { status: "awaiting_receipt_confirmation", label: "Request Delivery Confirmation" }
          : null
      : null;
    const canConfirmReceipt = state.user.role === "customer" && order.customer_id === state.user.id
      && order.status === "awaiting_receipt_confirmation";
    const canSubmitProof = state.user.role === "delivery" && order.delivery?.personnel_id === state.user.id
      && order.status === "awaiting_receipt_confirmation";
    const canRecordCashCollection = state.user.role === "delivery" && order.delivery?.personnel_id === state.user.id
      && order.status === "awaiting_receipt_confirmation" && order.payment?.method === "cash_on_delivery"
      && order.payment.status === "pending";
    const unverifiedProof = (order.proofs || []).find((proof) => !proof.verified_at);
    const canVerifyProof = state.user.role === "admin" && order.status === "awaiting_receipt_confirmation" && unverifiedProof;
    const canViewProof = state.user.role === "admin" && (order.proofs || []).length > 0;
    const cancellation = order.cancellationRequest;
    const canRequestCancellation = state.user.role === "customer" && order.customer_id === state.user.id
      && !["delivered", "cancelled", "rejected"].includes(order.status) && !cancellation;
    const canDecideCancellation = state.user.role === "admin" && cancellation?.status === "pending";
    const paymentVerificationPending = (order.paymentVerifications || []).some((request) => request.status === "pending");
    const canSubmitPaymentProof = state.user.role === "customer" && order.customer_id === state.user.id
      && order.payment && order.payment.method !== "cash_on_delivery"
      && !["paid", "refunded"].includes(order.payment.status) && !paymentVerificationPending;
    const canDecidePayment = state.user.role === "admin" && paymentVerificationPending;
    const canRecordRefund = state.user.role === "admin" && order.payment?.status === "paid";
    const itemCount = (order.items || []).reduce((sum, item) => sum + item.quantity, 0);
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `
      <section class="modal order-details-modal" role="dialog" aria-modal="true" aria-label="Order details">
        <div class="modal-head"><div><span class="modal-kicker">Order details</span><h2>#${order.id}</h2></div><button class="text-button" data-close-modal type="button">Close</button></div>
        <div class="modal-body">
          <section class="order-progress">
            <div class="order-progress-head"><strong>Delivery progress</strong><span class="status ${escapeHtml(progressStatus)}">${statusLabel(progressStatus)}</span></div>
            ${canConfirmReceipt ? `<div class="receipt-alert" role="status">Your order is awaiting receipt confirmation. Please confirm whether you received all items.</div>` : ""}
            ${terminalMessage
              ? `<div class="order-progress-ended">${escapeHtml(terminalMessage)}</div>`
              : `<div class="timeline">${deliveryProgressStatuses.map((status, index) => `<div class="timeline-step ${index <= currentIndex ? "done" : ""}">${statusLabel(status)}</div>`).join("")}</div>`}
          </section>
          <div class="order-info-grid">
            <section class="order-info-card"><span>Deliver to</span><strong>${escapeHtml(order.delivery_address)}</strong></section>
            <section class="order-info-card"><span>Payment</span><strong>${paymentMethodText}</strong>${order.payment ? `<small>${statusLabel(order.payment.status)} · ${peso(order.payment.amount)}</small>${state.user.role === "admin" && order.payment.reference ? `<small>Reference: ${escapeHtml(order.payment.reference)}</small>` : ""}${state.user.role === "admin" && order.payment.verifiedAt ? `<small>Payment date: ${escapeHtml(order.payment.verifiedAt)}</small>` : ""}` : ""}</section>
            ${order.customer ? `<section class="order-info-card"><span>Customer</span><strong>${escapeHtml(order.customer.name)}</strong><small>${escapeHtml(order.customer.phone || "Phone not provided")}</small></section>` : ""}
            ${order.delivery?.personnel_name ? `<section class="order-info-card"><span>Delivery personnel</span><strong>${escapeHtml(order.delivery.personnel_name)}</strong><small>${escapeHtml(order.delivery.personnel_phone || "Contact not provided")}</small></section>` : ""}
          </div>
          <section class="order-items-section">
            <div class="order-section-heading"><h3>Items</h3><span>${itemCount} ${itemCount === 1 ? "item" : "items"}</span></div>
            <div class="table-wrap"><table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Subtotal</th></tr></thead><tbody>
            ${(order.items || []).map((item) => `<tr><td>${escapeHtml(item.name)}</td><td>${item.quantity}</td><td>${peso(item.unit_price)}</td><td>${peso(item.subtotal)}</td></tr>`).join("")}
            </tbody></table></div>
          </section>
          ${(order.supplierFulfillments || []).length ? `<section class="history-section"><h3>Supplier fulfillment</h3><div class="order-info-grid">
            ${order.supplierFulfillments.map((fulfillment) => `<article class="order-info-card">
              <span>${escapeHtml(fulfillment.source_business_name)} · Supplier #${fulfillment.supplier_id}</span>
              <strong><span class="status ${escapeHtml(fulfillment.status)}">${statusLabel(fulfillment.status)}</span></strong>
              <small>Items subtotal: ${peso(fulfillment.subtotal)}</small>
              ${state.user.role === "admin" && order.status === "pending" ? `
                <label for="supplierAssignment-${fulfillment.supplier_id}">Assign this fulfillment to</label>
                <select class="filter-select" id="supplierAssignment-${fulfillment.supplier_id}" data-fulfillment-source="${fulfillment.supplier_id}" required>
                  <option value="">Select a Supplier</option>
                  ${activeSuppliers.map((supplier) => `<option value="${supplier.id}">Supplier #${supplier.id} — ${escapeHtml(supplier.business_name)}</option>`).join("")}
                </select>
                <small data-selected-supplier="${fulfillment.supplier_id}">No Supplier selected</small>
              ` : `<small>Assigned to Supplier #${fulfillment.assigned_supplier_id}: ${escapeHtml(fulfillment.business_name)}</small>`}
            </article>`).join("")}
          </div></section>` : ""}
          ${(order.supplierFulfillmentHistory || []).length ? `<section class="history-section"><h3>Supplier fulfillment history</h3><ol class="history-list">
            ${order.supplierFulfillmentHistory.map((entry) => `<li><strong>${escapeHtml(entry.business_name)}: ${entry.previous_status ? `${statusLabel(entry.previous_status)} → ` : ""}${statusLabel(entry.new_status)}</strong><span>${escapeHtml(entry.updated_by_name || (entry.updated_by_role === "system" ? "System" : entry.updated_by_role))} (${escapeHtml(entry.updated_by_role)}) · ${escapeHtml(entry.created_at)}</span>${entry.remarks ? `<small>${escapeHtml(entry.remarks)}</small>` : ""}</li>`).join("")}
          </ol></section>` : ""}
          ${cancellation ? `<section class="history-section"><h3>Cancellation request</h3><div class="order-info-card"><span class="status ${escapeHtml(cancellation.status)}">${statusLabel(cancellation.status)}</span><p>${escapeHtml(cancellation.reason)}</p><small>Requested ${escapeHtml(cancellation.requested_at)}${cancellation.decided_at ? ` · Decided ${escapeHtml(cancellation.decided_at)}` : ""}${cancellation.decided_by_name ? ` by ${escapeHtml(cancellation.decided_by_name)}` : ""}</small>${cancellation.decision_remarks ? `<p>${escapeHtml(cancellation.decision_remarks)}</p>` : ""}</div></section>` : ""}
          ${order.cancellationHistory?.length ? `<section class="history-section"><h3>Cancellation history</h3><ol class="history-list">${order.cancellationHistory.map((entry) => `<li><strong>${escapeHtml(entry.action.replaceAll("_", " "))}</strong><span>${escapeHtml(entry.actor_name || "System")} · ${escapeHtml(entry.created_at)}</span><small>${escapeHtml(entry.details)}</small></li>`).join("")}</ol></section>` : ""}
          ${canRequestCancellation ? `<section class="proof-upload"><h3>Request order cancellation</h3><label for="cancellationReason">Reason</label><textarea id="cancellationReason" rows="3" maxlength="1000" required placeholder="Tell us why you need to cancel"></textarea><button class="btn btn-secondary btn-block" data-request-cancellation="${order.id}" type="button">Request Cancellation</button></section>` : ""}
          ${(order.paymentVerifications || []).length ? `<section class="proof-section"><h3>Payment verification history</h3>${order.paymentVerifications.map((verification) => `<article class="proof-card"><span class="status ${escapeHtml(verification.status)}">${statusLabel(verification.status)}</span><small>Submitted ${escapeHtml(verification.submitted_at)} by ${escapeHtml(verification.submitted_by_name || "Customer")}${verification.decided_at ? ` · Reviewed ${escapeHtml(verification.decided_at)}${verification.decided_by_name ? ` by ${escapeHtml(verification.decided_by_name)}` : ""}` : ""}</small>${verification.proof.startsWith("data:image/") ? `<img src="${escapeHtml(verification.proof)}" alt="Payment proof for order ${order.id}">` : `<p>${escapeHtml(verification.proof)}</p>`}${verification.decision_remarks ? `<p>${escapeHtml(verification.decision_remarks)}</p>` : ""}</article>`).join("")}</section>` : ""}
          ${(order.paymentHistory || []).length ? `<section class="history-section"><h3>Payment status history</h3><ol class="history-list">${order.paymentHistory.map((entry) => `<li><strong>${entry.previous_status ? `${statusLabel(entry.previous_status)} → ` : ""}${statusLabel(entry.new_status)}</strong><span>${escapeHtml(entry.changed_by_name || (entry.changed_by_role === "system" ? "System" : entry.changed_by_role))} (${escapeHtml(entry.changed_by_role)}) · ${escapeHtml(entry.created_at)}</span>${entry.remarks ? `<small>${escapeHtml(entry.remarks)}</small>` : ""}</li>`).join("")}</ol></section>` : ""}
          ${canSubmitPaymentProof ? `<section class="proof-upload"><h3>Submit payment proof</h3><label for="paymentProofImage">Payment receipt (optional)</label><input id="paymentProofImage" type="file" accept="image/jpeg,image/png,image/webp"><label for="paymentProofDetails">Payment details</label><textarea id="paymentProofDetails" rows="3" placeholder="Reference number or payment information"></textarea><button class="btn btn-secondary btn-block" data-submit-payment-proof="${order.id}" type="button">Submit for Verification</button></section>` : ""}
          <div class="order-totals">
            ${state.user.role === "supplier" && order.fulfillment_supplier_count > 1
              ? `<div class="summary-row total"><span>Your items subtotal</span><span>${peso(order.supplier_subtotal)}</span></div>`
              : `<div class="summary-row"><span>Delivery fee</span><strong>${peso(order.delivery_fee)}</strong></div>
                <div class="summary-row total"><span>Total</span><span>${peso(order.total)}</span></div>`}
          </div>
          ${(order.history || []).length ? `<section class="history-section"><h3>Order status history</h3><ol class="history-list">
            ${order.history.map((entry) => `<li><strong>${entry.previous_status ? `${statusLabel(entry.previous_status)} → ` : ""}${statusLabel(entry.new_status)}</strong><span>${escapeHtml(entry.updated_by_name || (entry.updated_by_role === "system" ? "System" : entry.updated_by_role))} (${escapeHtml(entry.updated_by_role)}) · ${escapeHtml(entry.created_at)}</span>${entry.remarks ? `<small>${escapeHtml(entry.remarks)}</small>` : ""}</li>`).join("")}
          </ol></section>` : ""}
          ${(order.proofs || []).length ? `<section class="proof-section"><h3>Proof of delivery</h3>${order.proofs.map((proof) => `
            <article class="proof-card">${proof.proof.startsWith("data:image/")
              ? `<img src="${escapeHtml(proof.proof)}" alt="Proof of delivery for order ${order.id}">`
              : `<p>${escapeHtml(proof.proof)}</p>`}
              <small>Submitted by ${escapeHtml(proof.submitted_by_name)} · ${escapeHtml(proof.created_at)}</small>
              ${proof.remarks ? `<p>${escapeHtml(proof.remarks)}</p>` : ""}
              ${proof.verified_at ? `<small>Verified by ${escapeHtml(proof.verified_by_name || "Admin")} · ${escapeHtml(proof.verified_at)}</small>` : ""}
            </article>`).join("")}</section>` : ""}
          ${(order.confirmationReports || []).length ? `<section class="proof-section"><h3>Delivery confirmation reports</h3>${order.confirmationReports.map((report) => `
            <article class="proof-card"><strong>Customer reported: not yet received</strong><small>${escapeHtml(report.customer_name || "Customer")} · ${escapeHtml(report.created_at)}</small><p>${escapeHtml(report.details)}</p></article>`).join("")}</section>` : ""}
          ${canSubmitProof ? `<section class="proof-upload"><h3>Submit proof of delivery</h3>
            <label for="proofImage">Delivery photo (optional)</label><input id="proofImage" type="file" accept="image/jpeg,image/png,image/webp">
            <label for="proofDescription">Proof details</label><textarea id="proofDescription" rows="3" placeholder="Describe the handoff or delivery location"></textarea>
            <label for="proofRemarks">Remarks (optional)</label><input id="proofRemarks" type="text" maxlength="1000" placeholder="Additional delivery information">
            <button class="btn btn-secondary btn-block" data-submit-proof="${order.id}" type="button">Upload Proof</button>
          </section>` : ""}
          ${canConfirmReceipt || canVerifyProof || deliveryAction || orderStatusAction || canAssignRider || canViewProof || canDecideCancellation || canDecidePayment || canRecordRefund || canRecordCashCollection ? `<div class="order-actions">
            ${canConfirmReceipt ? `<button class="btn btn-block" data-receipt-confirm="yes" type="button">YES, I RECEIVED MY ORDER</button><button class="btn btn-secondary btn-block" data-receipt-confirm="no" type="button">NOT YET RECEIVED</button>` : ""}
            ${canVerifyProof ? `<button class="btn btn-block" data-verify-delivery="${order.id}" type="button">Verify Delivery</button>` : ""}
            ${canViewProof ? `<button class="btn btn-secondary btn-block" data-view-delivery-proof type="button">View Delivery Proof</button>` : ""}
            ${canDecideCancellation ? `<button class="btn btn-danger btn-block" data-cancellation-decision="approved" type="button">Approve Cancellation</button><button class="btn btn-secondary btn-block" data-cancellation-decision="rejected" type="button">Reject Cancellation</button>` : ""}
            ${canDecidePayment ? `<button class="btn btn-block" data-payment-decision="approved" type="button">Approve Payment</button><button class="btn btn-secondary btn-block" data-payment-decision="rejected" type="button">Reject Payment</button>` : ""}
            ${canRecordRefund ? `<button class="btn btn-secondary btn-block" data-record-refund type="button">Record Processed Refund</button>` : ""}
            ${deliveryAction ? `<button class="btn btn-block" data-delivery-order-action="${deliveryAction.status}" type="button">${deliveryAction.label}</button>` : ""}
            ${canRecordCashCollection ? `<button class="btn btn-secondary btn-block" data-record-cash-collection="${order.id}" type="button">Record Cash Collection</button>` : ""}
            ${orderStatusAction ? `<button class="btn btn-block" data-order-status-action="${order.id}" type="button">${orderStatusAction.label}</button>` : ""}
            ${canAssignRider ? `<button class="btn btn-block" data-assign-order-rider="${order.id}" type="button">Assign a delivery rider</button>` : ""}
          </div>` : ""}
        </div>
      </section>`;
    document.body.appendChild(modal);
    modal.querySelector("[data-close-modal]").addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (event) => { if (event.target === modal) modal.remove(); });
    modal.querySelectorAll("[data-fulfillment-source]").forEach((select) => {
      select.addEventListener("change", () => {
        const selected = activeSuppliers.find((supplier) => String(supplier.id) === select.value);
        const label = modal.querySelector(`[data-selected-supplier="${select.dataset.fulfillmentSource}"]`);
        label.textContent = selected
          ? `Selected: Supplier #${selected.id} — ${selected.business_name}`
          : "No Supplier selected";
      });
    });
    modal.querySelector("[data-request-cancellation]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const reason = modal.querySelector("#cancellationReason").value.trim();
      if (!reason) {
        toast("Enter a reason for cancellation.", "error");
        return;
      }
      if (!confirm(`Submit a cancellation request for Order #${order.id}?`)) return;
      button.disabled = true;
      button.textContent = "Submitting...";
      try {
        await api(`/api/orders/${order.id}/cancellation-request`, {
          method: "POST",
          body: JSON.stringify({ reason })
        });
        modal.remove();
        toast("Cancellation request submitted for review.");
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Request Cancellation";
      }
    });
    modal.querySelectorAll("[data-cancellation-decision]").forEach((button) => {
      button.addEventListener("click", async () => {
        const decision = button.dataset.cancellationDecision;
        const label = decision === "approved" ? "Approve Cancellation" : "Reject Cancellation";
        if (!confirm(`${label} for Order #${order.id}?`)) return;
        const remarks = prompt("Optional decision remarks:") || "";
        const decisionButtons = [...modal.querySelectorAll("[data-cancellation-decision]")];
        decisionButtons.forEach((item) => { item.disabled = true; });
        button.textContent = "Saving...";
        try {
          await api(`/api/orders/${order.id}/cancellation-request`, {
            method: "PATCH",
            body: JSON.stringify({ decision, remarks })
          });
          modal.remove();
          toast(`Cancellation request ${decision}.`);
          renderOrders();
        } catch (error) {
          toast(error.message, "error");
          decisionButtons.forEach((item) => {
            item.disabled = false;
            item.textContent = item.dataset.cancellationDecision === "approved" ? "Approve Cancellation" : "Reject Cancellation";
          });
        }
      });
    });
    modal.querySelectorAll("[data-payment-decision]").forEach((button) => {
      button.addEventListener("click", async () => {
        const decision = button.dataset.paymentDecision;
        const label = decision === "approved" ? "Approve Payment" : "Reject Payment";
        if (!confirm(`${label} for Order #${order.id}?`)) return;
        const remarks = prompt("Optional verification remarks:") || "";
        const decisionButtons = [...modal.querySelectorAll("[data-payment-decision]")];
        decisionButtons.forEach((item) => { item.disabled = true; });
        button.textContent = "Verifying...";
        try {
          await api(`/api/payments/${order.id}/verify`, {
            method: "POST",
            body: JSON.stringify({ decision, remarks })
          });
          modal.remove();
          toast(`Payment ${decision === "approved" ? "verified" : "rejected"}.`);
          renderOrders();
        } catch (error) {
          toast(error.message, "error");
          decisionButtons.forEach((item) => {
            item.disabled = false;
            item.textContent = item.dataset.paymentDecision === "approved" ? "Approve Payment" : "Reject Payment";
          });
        }
      });
    });
    modal.querySelector("[data-submit-payment-proof]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const file = modal.querySelector("#paymentProofImage").files[0];
      let proof = modal.querySelector("#paymentProofDetails").value.trim();
      button.disabled = true;
      if (file) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 650000) {
          toast("Choose a JPEG, PNG, or WebP image smaller than 650 KB.", "error");
          button.disabled = false;
          return;
        }
        button.textContent = "Preparing proof...";
        try {
          proof = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error("Could not read the selected image"));
            reader.readAsDataURL(file);
          });
        } catch (error) {
          toast(error.message, "error");
          button.disabled = false;
          button.textContent = "Submit for Verification";
          return;
        }
      }
      if (!proof) {
        toast("Choose a payment receipt or enter payment details.", "error");
        button.disabled = false;
        button.textContent = "Submit for Verification";
        return;
      }
      button.textContent = "Submitting...";
      try {
        await api(`/api/payments/${order.id}/proof`, {
          method: "POST",
          body: JSON.stringify({ proof })
        });
        modal.remove();
        toast("Payment proof submitted for verification.");
        openOrderDetails(order.id);
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Submit for Verification";
      }
    });
    modal.querySelector("[data-record-refund]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (!confirm("Only continue after the refund has been successfully processed outside this system. Record it now?")) return;
      const refundReference = prompt("Enter the successful refund reference:");
      if (!refundReference?.trim()) return;
      button.disabled = true;
      button.textContent = "Recording...";
      try {
        await api(`/api/payments/${order.id}/refund`, {
          method: "POST",
          body: JSON.stringify({ refundReference: refundReference.trim() })
        });
        modal.remove();
        toast(`Refund recorded for Order #${order.id}.`);
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Record Processed Refund";
      }
    });
    modal.querySelector("[data-view-delivery-proof]")?.addEventListener("click", () => {
      modal.querySelector(".proof-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    modal.querySelector("[data-delivery-order-action]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (!confirm(`${button.textContent}?`)) return;
      button.disabled = true;
      const label = button.textContent;
      button.textContent = "Updating delivery...";
      try {
        await api(`/api/deliveries/${order.id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: deliveryAction.status })
        });
        modal.remove();
        toast(`Order #${order.id}: ${label.toLowerCase()} completed.`);
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = label;
      }
    });
    modal.querySelector("[data-record-cash-collection]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (!confirm(`Confirm cash collection for Order #${order.id}?`)) return;
      button.disabled = true;
      button.textContent = "Recording...";
      try {
        await api(`/api/payments/${order.id}/cash-collection`, { method: "POST", body: JSON.stringify({}) });
        modal.remove();
        toast(`Cash collection for Order #${order.id} recorded as paid.`);
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Record Cash Collection";
      }
    });
    modal.querySelectorAll("[data-receipt-confirm]").forEach((button) => {
      button.addEventListener("click", async () => {
        const received = button.dataset.receiptConfirm === "yes";
        const confirmation = received
          ? "Confirm that you received this order?"
          : "Report that you have not received this order yet?";
        if (!confirm(confirmation)) return;
        const buttons = [...modal.querySelectorAll("[data-receipt-confirm]")];
        buttons.forEach((item) => { item.disabled = true; });
        button.textContent = "Submitting...";
        try {
          await api(`/api/orders/${order.id}/receipt-confirmation`, {
            method: "POST",
            body: JSON.stringify({ received })
          });
          modal.remove();
          toast(received ? "Delivery confirmed. Thank you!" : "We reported this delivery for investigation.");
          renderOrders();
        } catch (error) {
          toast(error.message, "error");
          buttons.forEach((item) => { item.disabled = false; });
          button.textContent = received ? "YES, I RECEIVED MY ORDER" : "NOT YET RECEIVED";
        }
      });
    });
    modal.querySelector("[data-order-status-action]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      const supplierAssignments = orderStatusAction.status === "confirmed"
        ? [...modal.querySelectorAll("[data-fulfillment-source]")].map((select) => ({
          sourceSupplierId: Number(select.dataset.fulfillmentSource),
          supplierId: Number(select.value)
        }))
        : undefined;
      if (supplierAssignments && supplierAssignments.some((assignment) => !assignment.supplierId)) {
        toast("Select an active Supplier for every fulfillment group before confirming.", "error");
        return;
      }
      if (!confirm(`${orderStatusAction.label} for Order #${order.id}?`)) return;
      button.disabled = true;
      button.textContent = "Updating order...";
      try {
        await api(`/api/orders/${order.id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: orderStatusAction.status, ...(supplierAssignments ? { supplierAssignments } : {}) })
        });
        modal.remove();
        toast(`Order #${order.id} updated to ${statusLabel(orderStatusAction.status)}.`);
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = orderStatusAction.label;
      }
    });
    modal.querySelector("[data-submit-proof]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = "Preparing proof...";
      const file = modal.querySelector("#proofImage").files[0];
      let proof = modal.querySelector("#proofDescription").value.trim();
      if (file) {
        if (file.size > 650000) {
          toast("Please choose an image smaller than 650 KB.", "error");
          button.disabled = false;
          button.textContent = "Upload Proof";
          return;
        }
        try {
          proof = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(new Error("Could not read the selected image"));
            reader.readAsDataURL(file);
          });
        } catch (error) {
          toast(error.message, "error");
          button.disabled = false;
          button.textContent = "Upload Proof";
          return;
        }
      }
      if (!proof) {
        toast("Choose a delivery photo or enter proof details.", "error");
        button.disabled = false;
        button.textContent = "Upload Proof";
        return;
      }
      button.textContent = "Uploading...";
      try {
        await api(`/api/deliveries/${order.id}/proof`, {
          method: "POST",
          body: JSON.stringify({ proof, remarks: modal.querySelector("#proofRemarks").value.trim() })
        });
        modal.remove();
        toast("Proof of delivery uploaded for admin review.");
        openOrderDetails(order.id);
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Upload Proof";
      }
    });
    modal.querySelector("[data-verify-delivery]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      if (!confirm(`Verify delivery for Order #${order.id} using the submitted proof?`)) return;
      button.disabled = true;
      button.textContent = "Verifying...";
      try {
        await api(`/api/deliveries/${order.id}/verify`, { method: "POST", body: JSON.stringify({}) });
        modal.remove();
        toast(`Order #${order.id} verified as delivered.`);
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = "Verify Delivery";
      }
    });
    modal.querySelector("[data-assign-order-rider]")?.addEventListener("click", () => {
      modal.remove();
      openAvailablePersonnelModal(order.id, () => renderOrders());
    });
  } catch (error) {
    toast(error.message, "error");
  }
}

async function renderInventory() {
  if (!["admin", "supplier"].includes(state.user.role)) return location.hash = "#/dashboard";
  const target = renderShell("Inventory");
  target.innerHTML = `
    <div class="page-head"><div><h1>Inventory</h1><p>${state.user.role === "supplier" ? "Stock levels refresh automatically every 3 seconds." : "Monitor stock levels and adjust inventory through the backend."}</p></div></div>
    <div class="toolbar"><div class="search"><input id="inventorySearch" type="search" placeholder="Search product"></div></div>
    <section class="panel"><div id="inventoryTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>`;
  try {
    window.currentInventory = await api("/api/inventory");
    renderInventoryTable();
    document.querySelector("#inventorySearch").addEventListener("input", renderInventoryTable);
    startSupplierStockRefresh(async (isActive) => {
      const inventory = await api("/api/inventory");
      if (!isActive() || !document.querySelector("#inventoryTable")) return;
      window.currentInventory = inventory;
      renderInventoryTable();
    });
  } catch (error) {
    document.querySelector("#inventoryTable").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderInventoryTable() {
  const container = document.querySelector("#inventoryTable");
  if (!container) return;
  const search = (document.querySelector("#inventorySearch")?.value || "").toLowerCase();
  const rows = (window.currentInventory || []).filter((item) => item.name.toLowerCase().includes(search));
  if (!rows.length) {
    container.innerHTML = `<div class="empty">No inventory records found</div>`;
    return;
  }
  container.innerHTML = `<table><thead><tr><th>Product</th><th>Quantity</th><th>Low-stock level</th><th>Status</th><th>Updated</th><th>Action</th></tr></thead><tbody>
    ${rows.map((item) => `
      <tr><td><strong>${escapeHtml(item.name)}</strong></td><td>${item.quantity}</td><td>${item.low_stock_threshold}</td><td>${Number(item.low_stock) ? '<span class="status cancelled">Low stock</span>' : '<span class="status delivered">Healthy</span>'}</td><td>${escapeHtml(String(item.updated_at || "").slice(0, 16))}</td><td><button class="btn btn-secondary btn-small" data-adjust="${item.id}" type="button">Adjust</button></td></tr>`).join("")}
  </tbody></table>`;
  container.querySelectorAll("[data-adjust]").forEach((button) => button.addEventListener("click", () => openInventoryAdjustment(Number(button.dataset.adjust))));
}

function openInventoryAdjustment(productId) {
  const item = (window.currentInventory || []).find((row) => row.id === productId);
  if (!item) return;
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <section class="modal" role="dialog" aria-modal="true">
      <div class="modal-head"><h2>Adjust ${escapeHtml(item.name)}</h2><button class="text-button" data-close-modal type="button">Close</button></div>
      <form id="adjustForm" class="modal-body">
        <div class="form-grid">
          <div class="field"><label for="adjustType">Type</label><select id="adjustType" name="type"><option value="IN">Stock in</option><option value="OUT">Stock out</option><option value="ADJUST">Set adjustment</option></select></div>
          <div class="field"><label for="adjustQuantity">Quantity</label><input id="adjustQuantity" name="quantity" type="number" value="1" required></div>
        </div>
        <div class="field"><label for="adjustNote">Note</label><input id="adjustNote" name="note" placeholder="Reason for adjustment"></div>
        <div class="modal-actions"><button class="btn btn-secondary" data-close-modal type="button">Cancel</button><button class="btn" type="submit">Save adjustment</button></div>
      </form>
    </section>`;
  document.body.appendChild(modal);
  modal.querySelectorAll("[data-close-modal]").forEach((button) => button.addEventListener("click", () => modal.remove()));
  modal.addEventListener("click", (event) => { if (event.target === modal) modal.remove(); });
  modal.querySelector("#adjustForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const submit = event.currentTarget.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await api(`/api/inventory/${productId}/adjust`, {
        method: "POST",
        body: JSON.stringify({ type: data.type, quantity: Number(data.quantity), note: data.note })
      });
      modal.remove();
      toast("Inventory adjusted successfully.");
      renderInventory();
    } catch (error) {
      toast(error.message, "error");
      submit.disabled = false;
    }
  });
}

async function renderProducts() {
  if (!["admin", "supplier"].includes(state.user.role)) return location.hash = "#/dashboard";
  const target = renderShell("Products");
  target.innerHTML = `
    <div class="page-head"><div><h1>Product management</h1><p>Add, edit and deactivate catalog products</p></div><button class="btn" id="addProductButton">Add product</button></div>
    <section class="panel"><div id="productTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>`;
  document.querySelector("#addProductButton").addEventListener("click", openProductModal);
  try {
    const [products, suppliers, categories] = await Promise.all([
      api("/api/products"),
      api("/api/suppliers"),
      api("/api/categories")
    ]);
    window.productOptions = { suppliers, categories };
    window.currentManagedProducts = products;
    renderProductTable();
    startSupplierStockRefresh(async (isActive) => {
      const latestProducts = await api("/api/products");
      if (!isActive() || !document.querySelector("#productTable")) return;
      window.currentManagedProducts = latestProducts;
      renderProductTable();
    });
  } catch (error) {
    document.querySelector("#productTable").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderProductTable() {
  const container = document.querySelector("#productTable");
  const products = window.currentManagedProducts || [];
  if (!products.length) {
    container.innerHTML = `<div class="empty">No products found</div>`;
    return;
  }
  container.innerHTML = `<table><thead><tr><th>Product</th><th>Category</th><th>Price</th><th>Stock</th><th>Status</th><th>Action</th></tr></thead><tbody>
    ${products.map((product) => `
      <tr><td><strong>${escapeHtml(product.name)}</strong><br><small>${escapeHtml(product.description || "")}</small></td><td>${escapeHtml(product.category_name)}</td><td>${peso(product.price)}/${escapeHtml(product.unit)}</td><td>${product.quantity}</td><td>${Number(product.quantity) <= Number(product.low_stock_threshold || 10) ? '<span class="status cancelled">Low stock</span>' : '<span class="status delivered">Available</span>'}</td><td><button class="btn btn-secondary btn-small" data-edit-product="${product.id}" type="button">Edit</button> <button class="btn btn-danger btn-small" data-delete-product="${product.id}" type="button">Delete</button></td></tr>`).join("")}
  </tbody></table>`;
  container.querySelectorAll("[data-edit-product]").forEach((button) => button.addEventListener("click", () => openProductModal(Number(button.dataset.editProduct))));
  container.querySelectorAll("[data-delete-product]").forEach((button) => button.addEventListener("click", () => deleteProduct(Number(button.dataset.deleteProduct))));
}

function openProductModal(productId = null) {
  const product = productId ? (window.currentManagedProducts || []).find((item) => item.id === productId) : null;
  const options = window.productOptions || { suppliers: [], categories: [] };
  let supplierOptions = options.suppliers.map((supplier) => `<option value="${supplier.id}">${escapeHtml(supplier.business_name)}</option>`).join("");
  if (state.user.role === "supplier") {
    const supplier = options.suppliers.find((row) => row.user_id === state.user.id);
    supplierOptions = supplier ? `<option value="${supplier.id}">${escapeHtml(supplier.business_name)}</option>` : "";
  }
  const categoryOptions = options.categories.map((category) => `<option value="${category.id}" ${product && product.category_id === category.id ? "selected" : ""}>${escapeHtml(category.name)}</option>`).join("");
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <section class="modal" role="dialog" aria-modal="true">
      <div class="modal-head"><h2>${product ? "Edit product" : "Add product"}</h2><button class="text-button" data-close-modal type="button">Close</button></div>
      <form id="productForm" class="modal-body">
        ${state.user.role === "admin" ? `<div class="field"><label for="supplierId">Supplier</label><select id="supplierId" name="supplierId">${supplierOptions}</select></div>` : ""}
        <div class="form-grid">
          <div class="field"><label for="productName">Product name</label><input id="productName" name="name" value="${escapeHtml(product?.name || "")}" required></div>
          <div class="field"><label for="productCategory">Category</label><select id="productCategory" name="categoryId">${categoryOptions}</select></div>
        </div>
        <div class="field"><label for="productDescription">Description</label><textarea id="productDescription" name="description">${escapeHtml(product?.description || "")}</textarea></div>
        <div class="form-grid">
          <div class="field"><label for="productPrice">Price per unit</label><input id="productPrice" name="price" type="number" min="0" step=".01" value="${product?.price || ""}" required></div>
          <div class="field"><label for="productUnit">Unit</label><select id="productUnit" name="unit"><option value="kg" ${product?.unit === "kg" ? "selected" : ""}>Kilogram</option><option value="pack" ${product?.unit === "pack" ? "selected" : ""}>Pack</option></select></div>
        </div>
        ${product ? "" : `
          <div class="form-grid">
            <div class="field"><label for="productQuantity">Initial quantity</label><input id="productQuantity" name="quantity" type="number" min="0" value="0"></div>
            <div class="field"><label for="lowStockThreshold">Low-stock threshold</label><input id="lowStockThreshold" name="lowStockThreshold" type="number" min="0" value="10"></div>
          </div>`}
        <div class="modal-actions"><button class="btn btn-secondary" data-close-modal type="button">Cancel</button><button class="btn" type="submit">${product ? "Save changes" : "Create product"}</button></div>
      </form>
    </section>`;
  document.body.appendChild(modal);
  modal.querySelectorAll("[data-close-modal]").forEach((button) => button.addEventListener("click", () => modal.remove()));
  modal.addEventListener("click", (event) => { if (event.target === modal) modal.remove(); });
  modal.querySelector("#productForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const supplier = (options.suppliers || []).find((row) => row.user_id === state.user.id);
    const body = {
      name: data.name,
      description: data.description,
      price: Number(data.price),
      unit: data.unit,
      categoryId: Number(data.categoryId)
    };
    if (!product) {
      body.supplierId = state.user.role === "supplier" ? supplier?.id : Number(data.supplierId);
      body.quantity = Number(data.quantity);
      body.lowStockThreshold = Number(data.lowStockThreshold);
    }
    const submit = event.currentTarget.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await api(product ? `/api/products/${product.id}` : "/api/products", {
        method: product ? "PUT" : "POST",
        body: JSON.stringify(body)
      });
      modal.remove();
      toast(product ? "Product updated successfully." : "Product created successfully.");
      renderProducts();
    } catch (error) {
      toast(error.message, "error");
      submit.disabled = false;
    }
  });
}

async function deleteProduct(productId) {
  const product = (window.currentManagedProducts || []).find((item) => item.id === productId);
  if (!product) return;
  const confirmed = window.confirm(`Deactivate ${product.name}?`);
  if (!confirmed) return;
  try {
    await api(`/api/products/${productId}`, { method: "DELETE" });
    toast("Product deactivated successfully.");
    renderProducts();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function renderDeliveries() {
  if (!["admin", "supplier", "delivery"].includes(state.user.role)) return location.hash = "#/dashboard";
  const target = renderShell("Deliveries");
  target.innerHTML = `
    <div class="page-head"><div><h1>Deliveries</h1><p>View delivery addresses, route details and fulfillment status</p></div></div>
    <div class="panel-grid">
      <section class="panel"><div class="panel-head"><h2>Delivery records</h2></div><div id="deliveryTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>
      <section class="panel"><div class="panel-head"><h2>Delivery location</h2></div><div class="panel-body"><div id="deliveryMap" class="map-placeholder">Select a delivery to view its location details.</div></div></section>
    </div>`;
  try {
    window.currentDeliveries = await api("/api/deliveries");
    renderDeliveryTable();
  } catch (error) {
    document.querySelector("#deliveryTable").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderDeliveryTable() {
  const container = document.querySelector("#deliveryTable");
  const deliveries = window.currentDeliveries || [];
  const canAssign = state.user.role === "admin";
  if (!deliveries.length) {
    container.innerHTML = `<div class="empty">No deliveries found</div>`;
    return;
  }
  container.innerHTML = `<table><thead><tr><th>Order</th><th>Address</th><th>Customer</th><th>Status</th><th>Personnel</th><th>Distance</th><th>ETA</th><th>Action</th></tr></thead><tbody>
    ${deliveries.map((delivery) => {
      const riderAction = state.user.role === "delivery" && delivery.personnel_id === state.user.id
        ? ({
          assigned: { status: "in_transit", label: "Confirm Pickup" },
          in_transit: delivery.order_status === "in_transit"
            ? { status: "awaiting_receipt_confirmation", label: "Request Delivery Confirmation" }
            : null
        }[delivery.status] || null)
        : null;
      const canCollectCash = state.user.role === "delivery" && delivery.personnel_id === state.user.id
        && delivery.order_status === "awaiting_receipt_confirmation"
        && delivery.payment_method === "cash_on_delivery" && delivery.payment_status === "pending";
      return `
      <tr data-select-delivery="${delivery.order_id}" style="cursor:pointer"><td><strong>#${delivery.order_id}</strong></td><td>${escapeHtml(delivery.delivery_address || "Not provided")}</td><td>${delivery.customer_name ? `${escapeHtml(delivery.customer_name)}<br><small>${escapeHtml(delivery.customer_phone || "No phone")}</small>` : "—"}</td><td><span class="status ${escapeHtml(delivery.order_status)}">${statusLabel(delivery.order_status)}</span></td><td>${delivery.personnel_id
        ? `<div class="assigned-rider"><button class="assigned-rider-button" type="button" disabled>Assigned delivery rider</button><small>${escapeHtml(delivery.personnel_name || `Personnel ${delivery.personnel_id}`)}</small></div>`
        : canAssign && delivery.order_status === "ready" && delivery.status === "pending"
          ? `<button class="btn btn-secondary btn-small" data-assign-delivery="${delivery.order_id}" type="button">Assign a delivery rider</button>`
          : canAssign
            ? "Awaiting dispatch readiness"
          : "Unassigned"}</td><td>${delivery.distance_km ? `${delivery.distance_km} km` : "—"}</td><td>${delivery.estimated_minutes ? `${delivery.estimated_minutes} min` : "—"}</td>
        <td>${riderAction ? `<button class="btn btn-small" data-delivery-next-status="${riderAction.status}" data-delivery-order="${delivery.order_id}" data-delivery-action-label="${riderAction.label}" type="button">${riderAction.label}</button>` : ""}
          ${canCollectCash ? `<button class="btn btn-secondary btn-small" data-delivery-cash-collection="${delivery.order_id}" type="button">Record Cash</button>` : ""}
          ${riderAction || canCollectCash ? "" : "—"}</td></tr>`;
    }).join("")}
  </tbody></table>`;
  container.querySelectorAll("[data-select-delivery]").forEach((row) => {
    row.addEventListener("click", () => showDeliveryMap(deliveries.find((delivery) => delivery.order_id === Number(row.dataset.selectDelivery))));
  });
  container.querySelectorAll("[data-assign-delivery]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      openAvailablePersonnelModal(Number(button.dataset.assignDelivery));
    });
  });
  container.querySelectorAll("[data-delivery-next-status]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      const { deliveryOrder, deliveryNextStatus, deliveryActionLabel } = button.dataset;
      if (!confirm(`${deliveryActionLabel} for Order #${deliveryOrder}?`)) return;
      button.disabled = true;
      button.textContent = "Updating...";
      try {
        await api(`/api/deliveries/${deliveryOrder}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: deliveryNextStatus })
        });
        container.querySelectorAll("[data-delivery-cash-collection]").forEach((button) => {
          button.addEventListener("click", async (event) => {
            event.stopPropagation();
            const orderId = Number(button.dataset.deliveryCashCollection);
            if (!confirm(`Confirm cash collection for Order #${orderId}?`)) return;
            button.disabled = true;
            button.textContent = "Recording...";
            try {
              await api(`/api/payments/${orderId}/cash-collection`, { method: "POST", body: JSON.stringify({}) });
              toast(`Cash collection for Order #${orderId} recorded as paid.`);
              window.currentDeliveries = await api("/api/deliveries");
              renderDeliveryTable();
            } catch (error) {
              toast(error.message, "error");
              button.disabled = false;
              button.textContent = "Record Cash";
            }
          });
        });
        toast(`Order #${deliveryOrder}: ${deliveryActionLabel.toLowerCase()} confirmed.`);
        button.textContent = "Updated";
        try {
          window.currentDeliveries = await api("/api/deliveries");
          renderDeliveryTable();
        } catch (error) {
          toast(`Delivery updated, but the list could not refresh: ${error.message}`, "error");
        }
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = deliveryActionLabel;
      }
    });
  });
  showDeliveryMap(deliveries[0]);
}

async function openAvailablePersonnelModal(orderId, onAssigned) {
  const modal = document.createElement("div");
  modal.className = "modal-backdrop";
  modal.innerHTML = `
    <section class="modal" role="dialog" aria-modal="true" aria-label="Available delivery personnel">
      <div class="modal-head"><h2>Assign delivery for Order #${orderId}</h2><button class="text-button" data-close-riders type="button">Close</button></div>
      <div class="modal-body"><div id="availablePersonnel" class="rider-list"><div class="loading"><div class="spinner"></div></div></div></div>
    </section>`;
  document.body.appendChild(modal);
  const close = () => modal.remove();
  modal.querySelector("[data-close-riders]").addEventListener("click", close);
  modal.addEventListener("click", (event) => {
    if (event.target === modal) close();
  });

  const list = modal.querySelector("#availablePersonnel");
  try {
    const personnel = await api("/api/deliveries/available-personnel");
    if (!modal.isConnected) return;
    if (!personnel.length) {
      list.innerHTML = `<div class="empty">No delivery personnel are available right now.</div>`;
      return;
    }
    list.innerHTML = personnel.map((person) => `
      <div class="rider-option">
        <div><strong>${escapeHtml(person.name)}</strong><small>${escapeHtml(person.phone || "No phone number")}</small></div>
        <button class="btn btn-small" data-assign-rider="${person.id}" type="button">Assign</button>
      </div>`).join("");
    list.querySelectorAll("[data-assign-rider]").forEach((button) => {
      button.addEventListener("click", async () => {
        if (!confirm(`Assign ${button.closest(".rider-option").querySelector("strong").textContent} to Order #${orderId}?`)) return;
        button.disabled = true;
        button.textContent = "Assigning...";
        try {
          await api(`/api/deliveries/${orderId}/assign`, {
            method: "PATCH",
            body: JSON.stringify({ personnelId: Number(button.dataset.assignRider) })
          });
          modal.remove();
          toast(`Delivery personnel assigned to Order #${orderId}.`);
          if (document.querySelector("#deliveryTable")) {
            try {
              window.currentDeliveries = await api("/api/deliveries");
              renderDeliveryTable();
            } catch (error) {
              toast(`Assignment saved, but the delivery list could not refresh: ${error.message}`, "error");
            }
          }
          onAssigned?.();
        } catch (error) {
          toast(error.message, "error");
          button.disabled = false;
          button.textContent = "Assign";
        }
      });
    });
  } catch (error) {
    list.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

async function showDeliveryMap(delivery) {
  const mapContainer = document.querySelector("#deliveryMap");
  if (!delivery || !mapContainer) return;
  mapContainer.className = "delivery-map";
  mapContainer.innerHTML = "";
  if (!window.L) {
    mapContainer.className = "map-placeholder";
    mapContainer.innerHTML = `<div><strong>Map library unavailable</strong><br><span>${escapeHtml(delivery.delivery_address || "Address unavailable")}</span></div>`;
    return;
  }
  try {
    const order = await api(`/api/orders/${delivery.order_id}`);
    let coordinates = order.latitude && order.longitude ? { latitude: Number(order.latitude), longitude: Number(order.longitude) } : null;
    if (!coordinates && delivery.delivery_address) {
      coordinates = await api(`/api/external/geocode?address=${encodeURIComponent(delivery.delivery_address)}`).catch(() => null);
    }
    if (!coordinates) {
      mapContainer.className = "map-placeholder";
      mapContainer.innerHTML = `<div><strong>Location unavailable</strong><br><span>${escapeHtml(delivery.delivery_address || "Address unavailable")}</span></div>`;
      return;
    }
    const leafletMap = window.L.map(mapContainer).setView([coordinates.latitude, coordinates.longitude], 13);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(leafletMap);
    window.L.marker([coordinates.latitude, coordinates.longitude]).addTo(leafletMap)
      .bindPopup(`<strong>Order #${delivery.order_id}</strong><br>${escapeHtml(delivery.delivery_address || "")}`)
      .openPopup();
  } catch (error) {
    mapContainer.className = "map-placeholder";
    mapContainer.innerHTML = `<div><strong>Map unavailable</strong><br><span>${escapeHtml(error.message)}</span></div>`;
  }
}

async function renderUsers() {
  if (state.user.role !== "admin") return location.hash = "#/dashboard";
  const target = renderShell("Users");
  target.innerHTML = `
    <div class="page-head"><div><h1>User management</h1><p>View registered customers, suppliers and personnel</p></div></div>
    <div class="toolbar"><div class="search"><input id="userSearch" type="search" placeholder="Search name or email"></div></div>
    <section class="panel"><div id="usersTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>`;
  try {
    window.currentUsers = await api("/api/users");
    renderUsersTable();
    document.querySelector("#userSearch").addEventListener("input", renderUsersTable);
  } catch (error) {
    document.querySelector("#usersTable").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

async function renderCreateAccounts() {
  if (state.user.role !== "admin") return location.hash = "#/dashboard";
  const target = renderShell("Create Accounts");
  target.innerHTML = `
    <div class="page-head"><div><h1>Create staff accounts</h1><p>Set up supplier and delivery rider access for FishTrack.</p></div></div>
    <div class="panel-grid account-creation-layout">
      <section class="panel">
        <div class="panel-head"><h2>Account details</h2></div>
        <form id="staffAccountForm" class="panel-body">
          <div id="accountFormAlert" aria-live="polite"></div>
          <div class="field"><label for="accountRole">Account type</label><select id="accountRole" name="role"><option value="supplier">Supplier</option><option value="delivery">Delivery rider</option></select></div>
          <div class="field" id="businessNameField"><label for="accountBusinessName">Business name</label><input id="accountBusinessName" name="businessName" autocomplete="organization" required></div>
          <div class="form-grid">
            <div class="field"><label for="accountName">Full name</label><input id="accountName" name="name" autocomplete="name" required></div>
            <div class="field"><label for="accountEmail">Email</label><input id="accountEmail" name="email" type="email" autocomplete="email" required></div>
          </div>
          <div class="form-grid">
            <div class="field"><label for="accountPassword">Temporary password</label><input id="accountPassword" name="password" type="password" minlength="8" autocomplete="new-password" required><small>At least 8 characters. Share it securely with the new account holder.</small></div>
            <div class="field"><label for="accountPhone">Phone</label><input id="accountPhone" name="phone" type="tel" autocomplete="tel"></div>
          </div>
          <div class="field"><label for="accountAddress">Address</label><textarea id="accountAddress" name="address" autocomplete="street-address"></textarea></div>
          <button class="btn" id="createStaffAccount" type="submit">Create account</button>
        </form>
      </section>
      <section class="panel account-creation-help">
        <div class="panel-head"><h2>Account access</h2></div>
        <div class="panel-body">
          <p><strong>Suppliers</strong> receive a supplier profile and can manage their products, inventory and orders.</p>
          <p><strong>Delivery riders</strong> can sign in to view and update deliveries assigned to them.</p>
          <p>Each account is created as active. The email must not already belong to another account.</p>
        </div>
      </section>
    </div>`;
  const form = document.querySelector("#staffAccountForm");
  const roleSelect = document.querySelector("#accountRole");
  const businessNameField = document.querySelector("#businessNameField");
  const businessNameInput = document.querySelector("#accountBusinessName");
  const formAlert = document.querySelector("#accountFormAlert");
  const submitButton = document.querySelector("#createStaffAccount");
  const updateSupplierFields = () => {
    const isSupplier = roleSelect.value === "supplier";
    businessNameField.hidden = !isSupplier;
    businessNameInput.required = isSupplier;
    if (!isSupplier) businessNameInput.value = "";
  };
  roleSelect.addEventListener("change", updateSupplierFields);
  updateSupplierFields();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const accountType = data.role === "supplier" ? "Supplier" : "Delivery rider";
    submitButton.disabled = true;
    submitButton.textContent = "Creating account...";
    formAlert.className = "";
    formAlert.textContent = "";
    try {
      await api("/api/users", {
        method: "POST",
        body: JSON.stringify(data)
      });
      form.reset();
      updateSupplierFields();
      formAlert.className = "form-alert success";
      formAlert.textContent = `${accountType} account created successfully.`;
      toast(`${accountType} account created.`);
    } catch (error) {
      formAlert.className = "form-alert";
      formAlert.textContent = error.message;
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = "Create account";
    }
  });
}

function renderUsersTable() {
  const container = document.querySelector("#usersTable");
  const search = (document.querySelector("#userSearch")?.value || "").toLowerCase();
  const users = (window.currentUsers || []).filter((user) => `${user.name} ${user.email} ${user.role}`.toLowerCase().includes(search));
  if (!users.length) {
    container.innerHTML = `<div class="empty">No users found</div>`;
    return;
  }
  container.innerHTML = `<table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Phone</th><th>Status</th></tr></thead><tbody>
    ${users.map((user) => `
      <tr><td><strong>${escapeHtml(user.name)}</strong></td><td>${escapeHtml(user.email)}</td><td><span class="status">${escapeHtml(user.role)}</span></td><td>${escapeHtml(user.phone || "—")}</td><td>${Number(user.active) ? '<span class="status delivered">Active</span>' : '<span class="status cancelled">Inactive</span>'}</td></tr>`).join("")}
  </tbody></table>`;
}

async function renderProfile() {
  const target = renderShell("Profile");
  target.innerHTML = `
    <div class="page-head"><div><h1>Profile</h1><p>Account information from your authenticated session</p></div></div>
    <div class="panel-grid">
      <section class="panel"><div class="panel-head"><h2>Account details</h2></div><form id="profileForm" class="panel-body">
        <div class="form-grid">
          <div class="field"><label for="profileName">Full name</label><input id="profileName" name="name"></div>
          <div class="field"><label for="profilePhone">Phone</label><input id="profilePhone" name="phone"></div>
        </div>
        <div class="field"><label for="profileAddress">Address</label><textarea id="profileAddress" name="address"></textarea></div>
        <button class="btn" id="profileSave" type="submit">Save profile</button>
      </form></section>
      <section class="panel"><div class="panel-head"><h2>Account</h2></div><div class="panel-body" id="profileAccount"><div class="loading"><div class="spinner"></div></div></div></section>
    </div>`;
  try {
    const data = await api("/api/auth/me");
    const user = data.user;
    document.querySelector("#profileName").value = user.name || "";
    document.querySelector("#profilePhone").value = user.phone || "";
    document.querySelector("#profileAddress").value = user.address || "";
    document.querySelector("#profileAccount").innerHTML = `
      <div class="summary-row"><span>Email</span><strong>${escapeHtml(user.email)}</strong></div>
      <div class="summary-row"><span>Role</span><strong>${escapeHtml(user.role)}</strong></div>
      <div class="summary-row"><span>User ID</span><strong>${user.id}</strong></div>`;
  } catch (error) {
    document.querySelector("#profileAccount").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
  document.querySelector("#profileForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    const button = document.querySelector("#profileSave");
    button.disabled = true;
    try {
      await api(`/api/users/${state.user.id}`, { method: "PUT", body: JSON.stringify(data) });
      toast("Profile saved successfully.");
      state.user.name = data.name;
      renderProfile();
    } catch (error) {
      if (state.user.role !== "admin") toast("Profile updates require an admin-managed user record.", "error");
      else toast(error.message, "error");
      button.disabled = false;
    }
  });
}

async function router() {
  stopStockRefresh();
  stopWorkflowRefresh();
  const route = routeName();
  if (route === "login" || route === "register") {
    renderAuth(route);
    return;
  }
  if (!await loadSession()) {
    location.hash = "#/login";
    return;
  }
  const routes = {
    dashboard: renderDashboard,
    catalog: renderCatalog,
    cart: renderCart,
    orders: renderOrders,
    inventory: renderInventory,
    products: renderProducts,
    deliveries: renderDeliveries,
    users: renderUsers,
    "create-accounts": renderCreateAccounts,
    profile: renderProfile
  };
  (routes[route] || renderDashboard)();
}

window.addEventListener("hashchange", router);
router();

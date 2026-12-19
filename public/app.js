const app = document.querySelector("#app");
const toastRegion = document.querySelector("#toastRegion");
const deliveryProgressStatuses = ["pending", "confirmed", "preparing", "ready", "assigned", "in_transit", "delivered"];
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
  notificationTimer: null,
  deliveryTimer: null,
  deliveryLocationWatch: null,
  deliveryLocationOrderId: null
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

function stopDeliveryRefresh() {
  if (state.deliveryTimer) clearInterval(state.deliveryTimer);
  state.deliveryTimer = null;
}

function stopDeliveryWatch() {
  if (state.deliveryLocationWatch !== null && navigator.geolocation) {
    navigator.geolocation.clearWatch(state.deliveryLocationWatch);
  }
  state.deliveryLocationWatch = null;
  state.deliveryLocationOrderId = null;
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
    delivered: "Delivered",
    cancelled: "Cancelled",
    rejected: "Rejected",
    failed: "Delivery Failed",
    paid: "Paid",
    failed: "Failed"
  };
  return labels[status] || String(status || "Unknown").replaceAll("_", " ");
}

function effectiveOrderStatus(order) {
  const deliveryStatus = order.delivery_status || order.delivery?.status;
  if (["cancelled", "rejected"].includes(order.status)) return order.status;
  if (deliveryStatus === "failed") return "failed";
  if (order.status === "delivered" || deliveryStatus === "delivered") return "delivered";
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

function stopNotificationRefresh() {
  if (state.notificationTimer) clearInterval(state.notificationTimer);
  state.notificationTimer = null;
}

function renderNotificationItems(notifications) {
  const list = document.querySelector("#notificationList");
  if (!list) return;
  if (!notifications.length) {
    list.innerHTML = `<p class="notification-empty">You’re all caught up.</p>`;
    return;
  }
  list.innerHTML = notifications.map((notification) => `
    <button class="notification-item ${notification.read ? "read" : "unread"}" data-notification-id="${notification.id}" type="button">
      <strong>${escapeHtml(notification.title)}</strong>
      <span>${escapeHtml(notification.message)}</span>
      <small>${escapeHtml(notification.created_at)}</small>
    </button>`).join("");
  list.querySelectorAll("[data-notification-id]").forEach((button) => {
    button.addEventListener("click", async () => {
      try {
        await api(`/api/notifications/${Number(button.dataset.notificationId)}/read`, { method: "PATCH" });
        await refreshNotifications();
      } catch (error) {
        toast(`Could not update notification: ${error.message}`, "error");
      }
    });
  });
}

async function refreshNotifications() {
  const data = await api("/api/notifications?limit=30");
  const badge = document.querySelector("#notificationCount");
  const markAllButton = document.querySelector("#markAllNotificationsRead");
  if (!badge || !markAllButton) return;
  badge.textContent = data.unreadCount > 99 ? "99+" : String(data.unreadCount);
  badge.hidden = data.unreadCount === 0;
  markAllButton.disabled = data.unreadCount === 0;
  const panel = document.querySelector("#notificationsPanel");
  if (!panel.hidden) renderNotificationItems(data.notifications);
}

function startNotificationRefresh() {
  stopNotificationRefresh();
  const refresh = async () => {
    try {
      await refreshNotifications();
    } catch (error) {
      stopNotificationRefresh();
      toast(`Notifications stopped updating: ${error.message}`, "error");
    }
  };
  refresh();
  state.notificationTimer = setInterval(refresh, 30000);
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
  stopNotificationRefresh();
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
          ${isRegister ? "" : `
            <nav class="auth-page-links" aria-label="Project information">
              <a class="btn btn-secondary" href="/architecture">Architecture</a>
              <a class="btn btn-secondary" href="/compare">AI Slop vs Engineering</a>
            </nav>
          `}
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
    items.push({ id: "orders", label: "My Orders", icon: icons.orders }, { id: "deliveries", label: "Track Delivery", icon: icons.deliveries }, { id: "cart", label: "Cart", icon: "▣" });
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
  stopNotificationRefresh();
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
          <div class="topbar-actions">
            <div class="notification-menu">
              <button class="btn btn-secondary notification-button" id="notificationButton" type="button" aria-expanded="false" aria-controls="notificationsPanel">
                Notifications <span class="notification-count" id="notificationCount" hidden>0</span>
              </button>
              <section class="notification-panel" id="notificationsPanel" aria-label="Notifications" hidden>
                <div class="notification-panel-head">
                  <strong>Notifications</strong>
                  <button class="text-button" id="markAllNotificationsRead" type="button" disabled>Mark all read</button>
                </div>
                <div class="notification-list" id="notificationList"><p class="notification-empty">Loading notifications…</p></div>
              </section>
            </div>
            <span class="status">${escapeHtml(state.user.role)}</span>
          </div>
        </header>
        <main class="content" id="pageContent"></main>
      </div>
    </div>`;
  document.querySelector("#menuButton").addEventListener("click", () => document.querySelector("#sidebar").classList.toggle("open"));
  document.querySelector("#logoutButton").addEventListener("click", logout);
  document.querySelectorAll(".nav-item").forEach((link) => link.addEventListener("click", () => document.querySelector("#sidebar").classList.remove("open")));
  const notificationButton = document.querySelector("#notificationButton");
  const notificationPanel = document.querySelector("#notificationsPanel");
  notificationButton.addEventListener("click", async () => {
    notificationPanel.hidden = !notificationPanel.hidden;
    notificationButton.setAttribute("aria-expanded", String(!notificationPanel.hidden));
    if (notificationPanel.hidden) return;
    document.querySelector("#notificationList").innerHTML = `<p class="notification-empty">Loading notifications…</p>`;
    try {
      await refreshNotifications();
    } catch (error) {
      document.querySelector("#notificationList").innerHTML = `<p class="notification-error">${escapeHtml(error.message)}</p>`;
    }
  });
  document.querySelector("#markAllNotificationsRead").addEventListener("click", async () => {
    try {
      await api("/api/notifications/read-all", { method: "PATCH" });
      await refreshNotifications();
    } catch (error) {
      toast(`Could not update notifications: ${error.message}`, "error");
    }
  });
  startNotificationRefresh();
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
    ${["customer", "supplier", "delivery"].includes(state.user.role) ? `<div id="roleAnalytics"></div>` : ""}
    ${["admin", "supplier"].includes(state.user.role) ? `
      <section class="panel fish-price-panel">
        <div class="panel-head fish-price-head">
          <div><span class="analytics-eyebrow">MARKET INSIGHTS</span><h2>Fish price outlook</h2><p>Explore estimated prices using recent delivered sales.</p></div>
          <label class="field fish-price-control" for="highTideUplift">High-tide impact scenario
            <select id="highTideUplift" aria-label="High-tide impact scenario">
              <option value="0">No uplift (0%)</option>
              <option value="5">Low (5%)</option>
              <option value="10" selected>Typical (10%)</option>
              <option value="15">Elevated (15%)</option>
              <option value="20">High (20%)</option>
            </select>
          </label>
        </div>
        <p class="fish-price-note">A 30-day estimate based on price changes in the last two 30-day periods. Tide impact is a what-if scenario, not live tide or weather data. Estimates with limited sales history are less reliable.</p>
        <div id="fishPriceOutlook" class="fish-price-content"><div class="empty">Loading fish price outlook…</div></div>
      </section>` : ""}
    ${["admin", "supplier"].includes(state.user.role) ? `
      <section class="panel harvest-panel">
        <div class="panel-head"><div><span class="analytics-eyebrow">HARVEST MONITOR</span><h2>Monthly harvest and catch seasons</h2><p>See the top catch each month and when difficult fishing raises market prices.</p></div></div>
        <div id="harvestSeason" class="harvest-content"><div class="empty">Loading harvest records…</div></div>
      </section>` : ""}
    <div class="panel-grid">
      <section class="panel"><div class="panel-head"><h2>Recent orders</h2></div><div id="recentOrders" class="table-wrap"></div></section>
      <section class="panel"><div class="panel-head"><h2>Low-stock alerts</h2></div><div id="lowStock"></div></section>
    </div>`;
  const metrics = document.querySelector("#dashboardMetrics");
  const recent = document.querySelector("#recentOrders");
  if (["admin", "supplier"].includes(state.user.role)) {
    const upliftControl = document.querySelector("#highTideUplift");
    upliftControl.addEventListener("change", () => loadFishPriceOutlook(upliftControl.value));
    loadFishPriceOutlook(upliftControl.value);
    loadHarvestSeason();
  }
  setLoading(metrics, "Loading overview...");

  try {
    if (state.user.role === "customer") {
      const [orders, products] = await Promise.all([api("/api/orders"), api("/api/products")]);
      const active = orders.filter((order) => !["delivered", "cancelled", "rejected"].includes(order.status)).length;
      const delivered = orders.filter((order) => order.status === "delivered").length;
      const total = orders.reduce((sum, order) => sum + Number(order.total || 0), 0);
      metrics.innerHTML = metricCard("▤", orders.length, "Total orders") + metricCard("◈", active, "Active orders") + metricCard("✓", delivered, "Completed") + metricCard("₱", peso(total), "Order value");
      document.querySelector("#roleAnalytics").innerHTML = renderOrderAnalytics(orders, "customer");
      recent.innerHTML = orderTable(orders.slice(0, 8));
      document.querySelector("#lowStock").innerHTML = `
        <div class="panel-body">${products.slice(0, 5).map((product) => `
          <div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--line)">
            <strong>${escapeHtml(product.name)}</strong><span class="stock ${Number(product.quantity) <= Number(product.low_stock_threshold || 10) ? "low" : ""}">${product.quantity} ${escapeHtml(product.unit || "kg")}</span>
          </div>`).join("")}</div>`;
    } else if (state.user.role === "supplier") {
      const orders = await api("/api/orders");
      metrics.hidden = true;
      document.querySelector("#roleAnalytics").innerHTML = renderOrderAnalytics(orders, "supplier");
      recent.innerHTML = orderTable(orders.slice(0, 8));
      recent.closest(".panel-grid").classList.add("single-panel");
      document.querySelector("#lowStock").closest(".panel").hidden = true;
    } else if (state.user.role === "delivery") {
      const [orders, deliveries] = await Promise.all([
        api("/api/orders"),
        api("/api/deliveries")
      ]);
      const deliveredOrders = orders.filter((order) =>
        order.status === "delivered" || order.delivery_status === "delivered"
      );
      const activeDeliveries = deliveries.filter((delivery) =>
        ["assigned", "picked_up", "in_transit"].includes(delivery.status)
      );
      const completionBase = orders.filter((order) =>
        !["cancelled", "rejected"].includes(order.status)
      ).length;
      const completionRate = completionBase
        ? Math.round((deliveredOrders.length / completionBase) * 100)
        : 0;
      metrics.innerHTML = metricCard("▤", orders.length, "Assigned orders")
        + metricCard("◈", activeDeliveries.length, "Active deliveries")
        + metricCard("✓", deliveredOrders.length, "Delivered")
        + metricCard("◷", `${completionRate}%`, "Completion rate");
      document.querySelector("#roleAnalytics").innerHTML = renderDeliveryAnalytics(deliveries, orders);
      recent.closest(".panel").querySelector("h2").textContent = "Delivered orders";
      recent.innerHTML = orderTable(deliveredOrders.slice(0, 8));
      const lowStockPanel = document.querySelector("#lowStock").closest(".panel");
      lowStockPanel.querySelector("h2").textContent = "Delivered products";
      const deliveredDetails = await Promise.all(deliveredOrders.map((order) =>
        api(`/api/orders/${order.id}`)
      ));
      document.querySelector("#lowStock").innerHTML = renderDeliveredProducts(deliveredDetails);
    } else {
      const [summary, orders, inventory, users] = await Promise.all([
        api("/api/reports/summary"),
        api("/api/orders"),
        api("/api/inventory"),
        api("/api/users")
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

    }
  } catch (error) {
    metrics.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderDeliveryAnalytics(deliveries, orders) {
  const deliveredOrders = orders.filter((order) =>
    order.status === "delivered" || order.delivery_status === "delivered"
  );
  const activeDeliveries = deliveries.filter((delivery) =>
    ["assigned", "picked_up", "in_transit"].includes(delivery.status)
  );
  const failedDeliveries = deliveries.filter((delivery) => delivery.status === "failed").length;
  const completionBase = orders.filter((order) =>
    !["cancelled", "rejected"].includes(order.status)
  ).length;
  const completionRate = completionBase
    ? Math.round((deliveredOrders.length / completionBase) * 100)
    : 0;
  const statusCounts = new Map();
  for (const delivery of deliveries) {
    statusCounts.set(delivery.status, (statusCounts.get(delivery.status) || 0) + 1);
  }
  const statusBars = [...statusCounts.entries()].sort((a, b) => b[1] - a[1]).map(([status, count]) => `
    <div class="status-bar-row">
      <span>${escapeHtml(statusLabel(status))}</span><div class="status-bar-track"><span class="status-bar-fill ${escapeHtml(status)}" style="width:${Math.max(8, (count / Math.max(deliveries.length, 1)) * 100)}%"></span></div><strong>${count}</strong>
    </div>`).join("");
  const now = new Date();
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (5 - index), 1);
    return {
      key: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
      label: date.toLocaleDateString("en", { month: "short" }),
      count: 0
    };
  });
  const monthlyValues = new Map(months.map((month) => [month.key, month]));
  for (const order of deliveredOrders) {
    const month = monthlyValues.get(String(order.created_at || "").slice(0, 7));
    if (month) month.count += 1;
  }
  const maxMonthValue = Math.max(...months.map((month) => month.count), 1);
  return `<section class="analytics-section" aria-labelledby="deliveryAnalyticsTitle">
    <div class="analytics-heading">
      <div><span class="analytics-eyebrow">DELIVERY PERFORMANCE</span><h2 id="deliveryAnalyticsTitle">Delivery analysis</h2><p>Track completion, current workload, and delivery outcomes.</p></div>
      <span class="analytics-period">Last 6 months</span>
    </div>
    <div class="analytics-metrics">
      <article class="analytics-metric"><span>Completed deliveries</span><strong>${deliveredOrders.length}</strong><small>Delivered to customers</small></article>
      <article class="analytics-metric"><span>Active workload</span><strong>${activeDeliveries.length}</strong><small>Assigned or in transit</small></article>
      <article class="analytics-metric"><span>Completion rate</span><strong>${completionRate}%</strong><small>${failedDeliveries} failed deliver${failedDeliveries === 1 ? "y" : "ies"}</small></article>
    </div>
    <div class="analytics-charts">
      <article class="analytics-card">
        <div class="analytics-card-head"><div><h3>Delivered orders by month</h3><p>Completed deliveries only</p></div><span class="analytics-card-icon">▥</span></div>
        <div class="monthly-chart" role="img" aria-label="Delivered orders by month for the last six months">
          ${months.map((month) => `<div class="monthly-column"><strong>${month.count || "—"}</strong><div class="monthly-bar-track"><span style="height:${month.count ? Math.max(8, (month.count / maxMonthValue) * 100) : 2}%"></span></div><small>${month.label}</small></div>`).join("")}
        </div>
      </article>
      <article class="analytics-card">
        <div class="analytics-card-head"><div><h3>Delivery status</h3><p>${deliveries.length} assigned ${deliveries.length === 1 ? "delivery" : "deliveries"}</p></div><span class="analytics-card-icon">◷</span></div>
        ${statusBars ? `<div class="status-bars">${statusBars}</div>` : `<div class="analytics-empty">No delivery records available.</div>`}
      </article>
    </div>
  </section>`;
}

function renderDeliveredProducts(deliveredDetails) {
  const products = new Map();
  for (const detail of deliveredDetails) {
    for (const item of detail.items || []) {
      const key = String(item.name || "Unknown product");
      const current = products.get(key) || {
        name: key,
        quantity: 0,
        orders: new Set(),
        value: 0
      };
      current.quantity += Number(item.quantity || 0);
      current.orders.add(detail.id);
      current.value += Number(item.subtotal || 0);
      products.set(key, current);
    }
  }
  const rows = [...products.values()].sort((a, b) => b.quantity - a.quantity);
  if (!rows.length) return `<div class="empty">No delivered product data available.</div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Product</th><th>Quantity</th><th>Orders</th><th>Delivered value</th></tr></thead><tbody>
    ${rows.map((product) => `
      <tr><td><strong>${escapeHtml(product.name)}</strong></td><td>${product.quantity}</td><td>${product.orders.size}</td><td>${peso(product.value)}</td></tr>`).join("")}
  </tbody></table></div>`;
}

async function loadHarvestSeason() {
  const container = document.querySelector("#harvestSeason");
  if (!container) return;
  try {
    const report = await api("/api/reports/harvest-and-season");
    container.innerHTML = renderHarvestSeason(report);
  } catch (error) {
    container.innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
  }
}

function renderHarvestSeason(report) {
  if (!report.monthly.length) return `<div class="empty">No harvest records are available yet.</div>`;
  const difficult = report.difficultSeason;
  const seasonCards = report.seasons.map((season) => `
    <article class="season-card ${difficult?.name === season.name ? "difficult" : ""}">
      <span>${escapeHtml(season.name)}</span>
      <strong>${season.averageDifficulty === null ? "No data" : `${season.averageDifficulty.toFixed(1)} / 5 difficulty`}</strong>
      <small>${season.totalQuantity} kg recorded · ${season.averagePrice === null ? "No price data" : `${peso(season.averagePrice)} average`}</small>
    </article>`).join("");
  const difficultNote = difficult
    ? `<div class="season-insight"><strong>${escapeHtml(difficult.name)} is the hardest season to catch fish.</strong><span>Average catch difficulty is ${difficult.averageDifficulty.toFixed(1)} / 5${difficult.priceIncreasePercent === null ? "" : `, with ${difficult.priceIncreasePercent.toFixed(1)}% higher average prices than the easier season`}.</span></div>`
    : "";
  return `
    <div class="season-grid">${seasonCards}</div>
    ${difficultNote}
    <div class="harvest-table-wrap">
      <table><thead><tr><th>Month</th><th>Most harvested fish</th><th>Quantity</th><th>Catch difficulty</th><th>Average price</th></tr></thead><tbody>
        ${report.monthly.map((month) => `
          <tr><td><strong>${escapeHtml(month.label)}</strong></td><td>${escapeHtml(month.topFish || "No data")}</td><td>${month.quantity} ${escapeHtml(month.unit || "kg")}</td><td>${month.averageDifficulty === null ? "—" : `${month.averageDifficulty.toFixed(1)} / 5`}</td><td>${month.averagePrice === null ? "—" : peso(month.averagePrice)}</td></tr>`).join("")}
      </tbody></table>
    </div>`;
}

async function loadFishPriceOutlook(highTideUplift) {
  const container = document.querySelector("#fishPriceOutlook");
  if (!container) return;
  container.innerHTML = `<div class="empty">Loading fish price outlook…</div>`;
  try {
    const outlook = await api(`/api/reports/fish-price-outlook?highTideUplift=${encodeURIComponent(highTideUplift)}`);
    container.innerHTML = renderFishPriceOutlook(outlook);
  } catch (error) {
    container.innerHTML = `<div class="form-alert fish-price-error">${escapeHtml(error.message)}</div>`;
  }
}

function renderFishPriceOutlook(outlook) {
  if (!outlook.products.length) return `<div class="empty">No active fish listings to analyze.</div>`;
  const withSales = outlook.products.filter((product) => product.recentAvgPrice !== null).length;
  return `<div class="fish-price-grid">${outlook.products.map((product) => {
      const maxPrice = Math.max(product.currentPrice, product.forecastPrice, product.recentAvgPrice || 0, 1);
      const currentWidth = Math.min(100, (product.currentPrice / maxPrice) * 100);
      const forecastWidth = Math.min(100, (product.forecastPrice / maxPrice) * 100);
      const trend = product.trendPercent === null
        ? `<span class="price-trend trend-unknown">Not enough history</span>`
        : `<span class="price-trend ${product.trendPercent > 0 ? "trend-up" : product.trendPercent < 0 ? "trend-down" : "trend-steady"}">${product.trendPercent > 0 ? "↗" : product.trendPercent < 0 ? "↘" : "→"} ${product.trendPercent > 0 ? "+" : ""}${product.trendPercent.toFixed(1)}% recent trend</span>`;
      return `<article class="price-card">
        <div class="price-card-head">
          <div><span class="price-category">${escapeHtml(product.category)}</span><h3>${escapeHtml(product.name)}</h3><small>Price per ${escapeHtml(product.unit)}</small></div>
          <span class="price-confidence ${escapeHtml(product.confidence)}">${escapeHtml(product.confidence)} history</span>
        </div>
        <div class="price-card-values">
          <div><span>Current listing</span><strong>${peso(product.currentPrice)}</strong></div>
          <div><span>30-day estimate</span><strong class="price-estimate">${peso(product.forecastPrice)}</strong></div>
        </div>
        <div class="price-comparison" aria-label="Current listing and estimated price comparison">
          <div><span>Current</span><span class="price-forecast-track"><span style="width:${currentWidth}%"></span></span></div>
          <div><span>Estimate</span><span class="price-forecast-track forecast"><span style="width:${forecastWidth}%"></span></span></div>
        </div>
        <div class="price-card-foot">${trend}<span>${product.recentAvgPrice === null ? "No delivered sales in 30 days" : `Recent sale avg. ${peso(product.recentAvgPrice)}`}</span></div>
        <small class="price-observations">${product.observationCount} delivered sale${product.observationCount === 1 ? "" : "s"} in 60 days · ${Number(outlook.highTideUplift).toFixed(0)}% tide scenario</small>
      </article>`;
    }).join("")}
    <div class="fish-price-summary">
      <strong>${withSales} of ${outlook.products.length} listings</strong> have recent delivered sales to inform the estimate.
    </div>
  </div>`;
}

function renderOrderAnalytics(orders, role) {
  const deliveredOrders = orders.filter((order) => order.status === "delivered");
  const deliveredRevenue = deliveredOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  const completedCount = deliveredOrders.length;
  const activeOrders = orders.filter((order) => !["delivered", "cancelled", "rejected"].includes(order.status));
  const customer = role === "customer";
  const fulfilledBase = orders.filter((order) => !["cancelled", "rejected"].includes(order.status)).length;
  const fulfillmentRate = fulfilledBase ? Math.round((completedCount / fulfilledBase) * 100) : 0;
  const metrics = customer
    ? [
      ["Orders placed", orders.length, "All-time order count"],
      ["Completed spend", peso(deliveredRevenue), "Delivered orders only"],
      ["Average completed order", peso(completedCount ? deliveredRevenue / completedCount : 0), "Based on delivered orders"]
    ]
    : [
      ["Delivered revenue", peso(deliveredRevenue), "Completed orders only"],
      ["Orders in progress", activeOrders.length, "Awaiting completion"],
      ["Fulfillment rate", `${fulfillmentRate}%`, "Delivered, excluding cancelled"]
    ];
  const now = new Date();
  const months = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (5 - index), 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    return { key, label: date.toLocaleDateString("en", { month: "short" }), value: 0 };
  });
  const monthlyValues = new Map(months.map((month) => [month.key, month]));
  for (const order of deliveredOrders) {
    const month = monthlyValues.get(String(order.created_at || "").slice(0, 7));
    if (month) month.value += Number(order.total || 0);
  }
  const maxMonthValue = Math.max(...months.map((month) => month.value), 1);
  const statusCounts = new Map();
  for (const order of orders) statusCounts.set(order.status, (statusCounts.get(order.status) || 0) + 1);
  const statusBars = [...statusCounts.entries()].sort((a, b) => b[1] - a[1]).map(([status, count]) => `
    <div class="status-bar-row">
      <span>${escapeHtml(statusLabel(status))}</span><div class="status-bar-track"><span class="status-bar-fill ${escapeHtml(status)}" style="width:${Math.max(8, (count / Math.max(orders.length, 1)) * 100)}%"></span></div><strong>${count}</strong>
    </div>`).join("");
  return `<section class="analytics-section" aria-labelledby="roleAnalyticsTitle">
    <div class="analytics-heading">
      <div><span class="analytics-eyebrow">${customer ? "YOUR ACTIVITY" : "BUSINESS PERFORMANCE"}</span><h2 id="roleAnalyticsTitle">${customer ? "Your order insights" : "Sales and fulfillment"}</h2>
        <p>${customer ? "A quick view of your orders and completed purchases." : "Track completed sales and the current order pipeline."}</p></div>
      <span class="analytics-period">Last 6 months</span>
    </div>
    <div class="analytics-metrics">${metrics.map(([label, value, note]) => `
      <article class="analytics-metric"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(note)}</small></article>`).join("")}
    </div>
    <div class="analytics-charts">
      <article class="analytics-card">
        <div class="analytics-card-head"><div><h3>${customer ? "Spending" : "Delivered revenue"} by month</h3><p>Completed orders only</p></div><span class="analytics-card-icon">▥</span></div>
        <div class="monthly-chart" role="img" aria-label="${customer ? "Spending" : "Delivered revenue"} by month for the last six months">
          ${months.map((month) => `<div class="monthly-column"><strong>${month.value ? peso(month.value) : "—"}</strong><div class="monthly-bar-track"><span style="height:${month.value ? Math.max(8, (month.value / maxMonthValue) * 100) : 2}%"></span></div><small>${month.label}</small></div>`).join("")}
        </div>
      </article>
      <article class="analytics-card">
        <div class="analytics-card-head"><div><h3>Order status</h3><p>${orders.length} total ${orders.length === 1 ? "order" : "orders"}</p></div><span class="analytics-card-icon">◷</span></div>
        ${statusBars ? `<div class="status-bars">${statusBars}</div>` : `<div class="analytics-empty">Place an order to see your status breakdown.</div>`}
      </article>
    </div>
  </section>`;
}

function orderTable(orders) {
  if (!orders.length) return `<div class="empty">No orders to display</div>`;
  return `<table><thead><tr><th>Order</th><th>Status</th><th>Delivery address</th><th>Total</th><th>Date</th></tr></thead><tbody>
    ${orders.map((order) => `
      <tr><td><strong>#${order.id}</strong></td><td><span class="status ${escapeHtml(order.status)}">${statusLabel(order.status)}</span></td><td>${escapeHtml(order.delivery_address || "Not provided")}</td><td>${peso(order.total)}</td><td>${escapeHtml(String(order.created_at || "").slice(0, 10))}</td></tr>`).join("")}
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
        <fieldset class="field payment-methods buy-now-payment-methods">
          <legend>Payment method</legend>
          <label class="payment-option">
            <input type="radio" name="buyNowPaymentMethod" value="cash_on_delivery" checked>
            <span><strong>Cash on delivery</strong><small>Pay the delivery person when your order arrives.</small></span>
          </label>
          <label class="payment-option">
            <input type="radio" name="buyNowPaymentMethod" value="online">
            <span><strong>Online payment</strong><small>Choose GCash, Maya, card, or bank transfer.</small></span>
          </label>
          <div class="field buy-now-channel-field" id="buyNowChannelField" hidden>
            <label for="buyNowPaymentChannel">Online payment method</label>
            <select id="buyNowPaymentChannel">
              <option value="GCASH">GCash</option>
              <option value="PAYMAYA">Maya</option>
              <option value="CREDIT_CARD">Credit/debit card</option>
              <option value="BANK_TRANSFER">Bank transfer</option>
            </select>
            <p class="payment-security-note"><strong>Test mode only:</strong> FishTrack accepts Xendit sandbox credentials only. No real money will be processed.</p>
          </div>
        </fieldset>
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
  const paymentChannelField = modal.querySelector("#buyNowChannelField");
  const paymentChannelSelect = modal.querySelector("#buyNowPaymentChannel");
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
  modal.querySelectorAll('input[name="buyNowPaymentMethod"]').forEach((input) => {
    input.addEventListener("change", () => {
      const online = input.value === "online" && input.checked;
      paymentChannelField.hidden = !online;
      if (online && !paymentChannelSelect.value) paymentChannelSelect.value = "GCASH";
      submitButton.textContent = online ? "Place order & pay" : "Place order";
    });
  });
  updateSummary();
  modal.querySelector("#buyNowForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const quantity = Number(quantityInput.value);
    const shippingFee = Number(shippingInput.value);
    const paymentMethod = modal.querySelector('input[name="buyNowPaymentMethod"]:checked')?.value || "cash_on_delivery";
    const paymentChannel = paymentMethod === "online" ? paymentChannelSelect.value : null;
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
    if (paymentMethod === "online" && !paymentChannel) {
      errorMessage.className = "form-alert";
      errorMessage.textContent = "Choose an online payment method to continue.";
      return;
    }
    submitButton.disabled = true;
    submitButton.textContent = paymentMethod === "online" ? "Starting checkout..." : "Placing order...";
    errorMessage.className = "";
    errorMessage.textContent = "";
    try {
      const result = await api("/api/orders", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({
          deliveryAddress: address,
          deliveryFee: shippingFee,
          paymentMethod,
          items: [{ productId: product.id, quantity }]
        })
      });
      if (paymentMethod === "online") {
        try {
          const payment = await api(`/api/payments/${result.id}/request`, {
            method: "POST",
            body: JSON.stringify({ paymentChannel })
          });
          if (!payment.checkoutUrl) throw new Error("The payment provider did not return a checkout link.");
          window.location.assign(payment.checkoutUrl);
          return;
        } catch (error) {
          modal.remove();
          location.hash = "#/orders";
          toast(`Order #${result.id} was placed, but online checkout could not be started. Open order details to try again. ${error.message}`, "error");
          return;
        }
      }
      modal.remove();
      toast(`Order #${result.id} placed. Pay by cash on delivery.`);
      location.hash = "#/orders";
    } catch (error) {
      errorMessage.className = "form-alert";
      errorMessage.textContent = error.message;
      submitButton.disabled = false;
      submitButton.textContent = paymentMethod === "online" ? "Place order & pay" : "Place order";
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
    <div class="toolbar"><div class="search"><input id="orderSearch" type="search" placeholder="Search order number or address"></div>
      <select class="filter-select" id="orderStatusFilter"><option value="all">All statuses</option>${orderFilterStatuses.map((status) => `<option value="${status}">${statusLabel(status)}</option>`).join("")}</select>
    </div>
    <section class="panel"><div id="ordersTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>`;
  try {
    const orders = await api("/api/orders");
    window.currentOrders = orders;
    renderOrderTable();
    document.querySelector("#orderSearch").addEventListener("input", renderOrderTable);
    document.querySelector("#orderStatusFilter").addEventListener("change", renderOrderTable);
  } catch (error) {
    document.querySelector("#ordersTable").innerHTML = `<div class="form-alert">${escapeHtml(error.message)}</div>`;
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
  container.innerHTML = `<table><thead><tr><th>Order</th><th>Status</th><th>Address</th><th>Subtotal</th><th>Total</th><th>Date</th><th>Action</th></tr></thead><tbody>
    ${filtered.map((order) => {
      const progressStatus = effectiveOrderStatus(order);
      return `
      <tr><td><strong>#${order.id}</strong></td><td><span class="status ${escapeHtml(progressStatus)}">${statusLabel(progressStatus)}</span></td><td>${escapeHtml(order.delivery_address || "Not provided")}</td><td>${peso(order.subtotal)}</td><td>${peso(order.total)}</td><td>${escapeHtml(String(order.created_at || "").slice(0, 10))}</td>
      <td><button class="btn btn-secondary btn-small" data-order-details="${order.id}" type="button">Details</button></td></tr>`;
    }).join("")}
  </tbody></table>`;
  container.querySelectorAll("[data-order-details]").forEach((button) => button.addEventListener("click", () => openOrderDetails(Number(button.dataset.orderDetails))));
}

async function openOrderDetails(orderId) {
  try {
    const order = await api(`/api/orders/${orderId}`);
    const progressStatus = effectiveOrderStatus(order);
    const currentIndex = deliveryProgressStatuses.indexOf(progressStatus);
    const terminalMessage = terminalProgressMessage(progressStatus);
    const paymentMethodLabel = order.payment?.method === "cash_on_delivery"
      ? "Cash on delivery"
      : `Online payment${paymentChannelLabel(order.payment?.channel) ? ` (${paymentChannelLabel(order.payment.channel)})` : ""}`;
    const activeDeliveryStatuses = ["assigned", "picked_up", "in_transit"];
    const canConfirmDelivered = state.user.role === "delivery"
      ? order.delivery?.personnel_id === state.user.id && order.delivery.status === "in_transit"
      : state.user.role === "customer"
        && order.customer_id === state.user.id
        && activeDeliveryStatuses.includes(order.delivery?.status);
    const deliveredButtonLabel = state.user.role === "customer" ? "Order received" : "Confirm delivered";
    const orderStatusAction = state.user.role === "admin" && order.status === "pending"
      ? { status: "confirmed", label: "Confirm order" }
      : state.user.role === "supplier" ? ({
      confirmed: { status: "preparing", label: "Start preparing" },
      preparing: { status: "ready", label: "Ready for dispatch" }
    }[order.status] || null) : null;
    const canAssignRider = state.user.role === "admin"
      && order.status === "ready"
      && order.delivery?.status === "pending"
      && !order.delivery.personnel_id;
    const itemCount = (order.items || []).reduce((sum, item) => sum + item.quantity, 0);
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = `
      <section class="modal order-details-modal" role="dialog" aria-modal="true" aria-label="Order details">
        <div class="modal-head"><div><span class="modal-kicker">Order details</span><h2>#${order.id}</h2></div><button class="text-button" data-close-modal type="button">Close</button></div>
        <div class="modal-body">
          <section class="order-progress">
            <div class="order-progress-head"><strong>Delivery progress</strong><span class="status ${escapeHtml(progressStatus)}">${statusLabel(progressStatus)}</span></div>
            ${terminalMessage
              ? `<div class="order-progress-ended">${escapeHtml(terminalMessage)}</div>`
              : `<div class="timeline">${deliveryProgressStatuses.map((status, index) => `<div class="timeline-step ${index <= currentIndex ? "done" : ""}">${statusLabel(status)}</div>`).join("")}</div>`}
          </section>
          <div class="order-info-grid">
            <section class="order-info-card"><span>Deliver to</span><strong>${escapeHtml(order.delivery_address)}</strong></section>
            <section class="order-info-card"><span>Payment</span><strong>${paymentMethodLabel}</strong>${order.payment ? `<small>${statusLabel(order.payment.status)}</small>` : ""}</section>
          </div>
          <section class="order-items-section">
            <div class="order-section-heading"><h3>Items</h3><span>${itemCount} ${itemCount === 1 ? "item" : "items"}</span></div>
            <div class="table-wrap"><table><thead><tr><th>Item</th><th>Qty</th><th>Price</th><th>Subtotal</th></tr></thead><tbody>
            ${(order.items || []).map((item) => `<tr><td>${escapeHtml(item.name)}</td><td>${item.quantity}</td><td>${peso(item.unit_price)}</td><td>${peso(item.subtotal)}</td></tr>`).join("")}
            </tbody></table></div>
          </section>
          <div class="order-totals">
            <div class="summary-row"><span>Delivery fee</span><strong>${peso(order.delivery_fee)}</strong></div>
            <div class="summary-row total"><span>Total</span><span>${peso(order.total)}</span></div>
          </div>
          ${canConfirmDelivered || orderStatusAction || canAssignRider ? `<div class="order-actions">
            ${canConfirmDelivered ? `<button class="btn btn-block" data-mark-delivered="${order.id}" type="button">${deliveredButtonLabel}</button>` : ""}
            ${orderStatusAction ? `<button class="btn btn-block" data-order-status-action="${order.id}" type="button">${orderStatusAction.label}</button>` : ""}
            ${canAssignRider ? `<button class="btn btn-block" data-assign-order-rider="${order.id}" type="button">Assign a delivery rider</button>` : ""}
          </div>` : ""}
        </div>
      </section>`;
    document.body.appendChild(modal);
    modal.querySelector("[data-close-modal]").addEventListener("click", () => modal.remove());
    modal.addEventListener("click", (event) => { if (event.target === modal) modal.remove(); });
    modal.querySelector("[data-mark-delivered]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = "Updating delivery...";
      try {
        await api(`/api/deliveries/${order.id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: "delivered" })
        });
        modal.remove();
        toast(`Order #${order.id} marked as delivered.`);
        renderOrders();
      } catch (error) {
        toast(error.message, "error");
        button.disabled = false;
        button.textContent = deliveredButtonLabel;
      }
    });
    modal.querySelector("[data-order-status-action]")?.addEventListener("click", async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = "Updating order...";
      try {
        await api(`/api/orders/${order.id}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: orderStatusAction.status })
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
  if (!["admin", "supplier", "delivery", "customer"].includes(state.user.role)) return location.hash = "#/dashboard";
  const target = renderShell("Deliveries");
  const customerTracking = state.user.role === "customer";
  target.innerHTML = `
    <div class="page-head"><div><h1>${customerTracking ? "Track my delivery" : "Deliveries"}</h1><p>${customerTracking ? "Follow your rider from the supplier to your delivery address" : "View delivery addresses, route details and fulfillment status"}</p></div></div>
    <div class="panel-grid">
      <section class="panel"><div class="panel-head"><h2>Delivery records</h2></div><div id="deliveryTable" class="table-wrap"><div class="loading"><div class="spinner"></div></div></div></section>
      <section class="panel"><div class="panel-head"><h2>${customerTracking ? "Live rider location" : "Delivery location"}</h2></div><div class="panel-body"><div id="deliveryMap" class="map-placeholder">Select a delivery to view its location details.</div><div id="deliveryTrackingStatus" class="tracking-status" hidden></div></div></section>
    </div>`;
  try {
    window.currentDeliveries = await api("/api/deliveries");
    renderDeliveryTable();
    if (customerTracking) {
      state.deliveryTimer = setInterval(async () => {
        try {
          window.currentDeliveries = await api("/api/deliveries");
          renderDeliveryTable();
        } catch (error) {
          stopDeliveryRefresh();
          toast(`Live tracking stopped: ${error.message}`, "error");
        }
      }, 10000);
    }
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
  container.innerHTML = `<table><thead><tr><th>Order</th><th>Address</th><th>Status</th><th>Personnel</th><th>Distance</th><th>ETA</th><th>Action</th></tr></thead><tbody>
    ${deliveries.map((delivery) => {
      const riderAction = state.user.role === "delivery" && delivery.personnel_id === state.user.id
        ? ({
          assigned: { status: "in_transit", label: "Out for delivery" },
          picked_up: { status: "in_transit", label: "Confirm out for delivery" },
          in_transit: { status: "delivered", label: "Confirm delivered" }
        }[delivery.status] || null)
        : null;
      return `
      <tr data-select-delivery="${delivery.order_id}" style="cursor:pointer"><td><strong>#${delivery.order_id}</strong></td><td>${escapeHtml(delivery.delivery_address || "Not provided")}</td><td><span class="status ${delivery.status === "assigned" && delivery.order_status === "confirmed" ? "confirmed" : escapeHtml(delivery.status)}">${delivery.status === "assigned" && delivery.order_status === "confirmed" ? "Confirmed" : statusLabel(delivery.status)}</span></td><td>${delivery.personnel_id
        ? `<div class="assigned-rider"><button class="assigned-rider-button" type="button" disabled>Assigned delivery rider</button><small>${escapeHtml(delivery.personnel_name || `Personnel ${delivery.personnel_id}`)}</small></div>`
        : canAssign && delivery.order_status === "ready" && delivery.status === "pending"
          ? `<button class="btn btn-secondary btn-small" data-assign-delivery="${delivery.order_id}" type="button">Assign a delivery rider</button>`
          : canAssign
            ? "Awaiting dispatch readiness"
          : "Unassigned"}</td><td>${delivery.distance_km ? `${delivery.distance_km} km` : "—"}</td><td>${delivery.estimated_minutes ? `${delivery.estimated_minutes} min` : "—"}</td>
        <td>${riderAction ? `<div class="delivery-actions"><button class="btn btn-small" data-delivery-next-status="${riderAction.status}" data-delivery-order="${delivery.order_id}" data-delivery-action-label="${riderAction.label}" type="button">${riderAction.label}</button>${["assigned", "picked_up", "in_transit"].includes(delivery.status) ? `<button class="btn btn-secondary btn-small" data-share-location="${delivery.order_id}" type="button">${state.deliveryLocationWatch !== null && state.deliveryLocationOrderId === delivery.order_id ? "Stop sharing" : "Share live location"}</button>` : ""}</div>` : "—"}</td></tr>`;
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
      button.disabled = true;
      button.textContent = "Updating...";
      try {
        await api(`/api/deliveries/${deliveryOrder}/status`, {
          method: "PATCH",
          body: JSON.stringify({ status: deliveryNextStatus })
        });
        if (deliveryNextStatus === "delivered") stopDeliveryWatch();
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
  container.querySelectorAll("[data-share-location]").forEach((button) => {
    button.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!navigator.geolocation) {
        toast("Location sharing is not supported by this browser.", "error");
        return;
      }
      const orderId = Number(button.dataset.shareLocation);
      if (state.deliveryLocationWatch !== null && state.deliveryLocationOrderId === orderId) {
        stopDeliveryWatch();
        button.textContent = "Share live location";
        toast("Live location sharing stopped.");
        return;
      }
      stopDeliveryWatch();
      button.disabled = true;
      button.textContent = "Starting...";
      let lastUpdateAt = 0;
      const updateLocation = async ({ coords }) => {
        try {
          const now = Date.now();
          if (now - lastUpdateAt < 5000) return;
          lastUpdateAt = now;
          await api(`/api/deliveries/${orderId}/location`, {
            method: "PATCH",
            body: JSON.stringify({ latitude: coords.latitude, longitude: coords.longitude })
          });
          button.textContent = "Stop sharing";
          button.disabled = false;
        } catch (error) {
          toast(error.message, "error");
          button.disabled = false;
          button.textContent = "Share live location";
        }
      };
      state.deliveryLocationOrderId = orderId;
      state.deliveryLocationWatch = navigator.geolocation.watchPosition(updateLocation, (error) => {
        toast(`Could not get location: ${error.message}`, "error");
        stopDeliveryWatch();
        button.disabled = false;
        button.textContent = "Share live location";
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 });
      button.disabled = false;
      button.textContent = "Stop sharing";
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
  const trackingStatus = document.querySelector("#deliveryTrackingStatus");
  if (trackingStatus) trackingStatus.hidden = true;
  mapContainer.className = "delivery-map";
  mapContainer.innerHTML = "";
  if (!window.L) {
    mapContainer.className = "map-placeholder";
    mapContainer.innerHTML = `<div><strong>Map library unavailable</strong><br><span>${escapeHtml(delivery.delivery_address || "Address unavailable")}</span></div>`;
    return;
  }
  try {
    const order = await api(`/api/orders/${delivery.order_id}`);
    let coordinates = order.latitude !== null && order.longitude !== null &&
      Number.isFinite(Number(order.latitude)) && Number.isFinite(Number(order.longitude))
      ? { latitude: Number(order.latitude), longitude: Number(order.longitude) }
      : null;
    if (!coordinates && delivery.delivery_address) {
      coordinates = await api(`/api/external/geocode?address=${encodeURIComponent(delivery.delivery_address)}`).catch(() => null);
    }
    const approximateLocation = !coordinates;
    coordinates ||= { latitude: 16.0439, longitude: 120.3333 };
    window.currentDeliveryMap?.remove();
    const leafletMap = window.L.map(mapContainer).setView([coordinates.latitude, coordinates.longitude], 13);
    window.currentDeliveryMap = leafletMap;
    const cartoTiles = window.L.tileLayer("/api/map-tiles/{z}/{x}/{y}.png?v=3", {
      maxZoom: 20,
      attribution: "&copy; OpenStreetMap contributors &copy; CARTO"
    }).addTo(leafletMap);
    cartoTiles.on("tileerror", () => {
      if (!leafletMap.hasLayer(cartoTiles)) return;
      leafletMap.removeLayer(cartoTiles);
      window.L.tileLayer("https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors &copy; CARTO"
      }).addTo(leafletMap);
    });
    const points = [];
    const destination = window.L.marker([coordinates.latitude, coordinates.longitude], { title: "Customer destination" }).addTo(leafletMap)
      .bindPopup(`<strong>${approximateLocation ? "Approximate delivery area" : "Customer destination"}</strong><br>${escapeHtml(delivery.delivery_address || "")}`);
    points.push([coordinates.latitude, coordinates.longitude]);

    if (delivery.supplier_address) {
      let supplier = await api(`/api/external/geocode?address=${encodeURIComponent(delivery.supplier_address)}`).catch(() => null);
      if (!supplier) {
        supplier = await api(`/api/external/geocode?address=${encodeURIComponent("Dagupan City, Pangasinan")}`).catch(() => null);
      }
      if (supplier) {
        window.L.marker([supplier.latitude, supplier.longitude], { title: "Supplier" }).addTo(leafletMap)
          .bindPopup(`<strong>Supplier area</strong><br>${escapeHtml(delivery.supplier_address)}`);
        points.push([supplier.latitude, supplier.longitude]);
      }
    }
    let hasRiderLocation = false;
    if (delivery.current_latitude !== null && delivery.current_longitude !== null &&
        Number.isFinite(Number(delivery.current_latitude)) && Number.isFinite(Number(delivery.current_longitude))) {
      const rider = [Number(delivery.current_latitude), Number(delivery.current_longitude)];
      window.L.marker(rider, { title: "Delivery rider" }).addTo(leafletMap)
        .bindPopup(`<strong>${escapeHtml(delivery.personnel_name || "Delivery rider")}</strong><br>Live location`)
        .openPopup();
      points.push(rider);
      hasRiderLocation = true;
    }
    if (points.length > 1) {
      window.L.polyline(points, { color: "#245f46", weight: 4, opacity: .75 }).addTo(leafletMap);
      leafletMap.fitBounds(points, { padding: [40, 40] });
    }
    if (!hasRiderLocation) destination.openPopup();
    if (trackingStatus) {
      trackingStatus.hidden = false;
      trackingStatus.className = `tracking-status ${hasRiderLocation ? "live" : "waiting"}`;
      trackingStatus.innerHTML = hasRiderLocation
        ? `<strong>Live rider location active</strong><span>Last update: ${escapeHtml(delivery.location_updated_at || "just now")}</span>`
        : `<strong>Waiting for rider location</strong><span>The assigned rider must enable live location sharing.</span>`;
    }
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
  stopDeliveryRefresh();
  stopDeliveryWatch();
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

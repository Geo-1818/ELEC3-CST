const health = document.querySelector("#health");
fetch("/api/health").then((response) => response.json()).then((data) => {
  health.textContent = JSON.stringify(data, null, 2);
}).catch(() => { health.textContent = "API is unavailable"; });

const loginForm = document.querySelector("#loginForm");
loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(loginForm));
  const response = await fetch("/api/auth/login", { method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body) });
  const data = await response.json();
  document.querySelector("#loginResult").textContent = JSON.stringify(data, null, 2);
  if (data.token) localStorage.setItem("fishToken", data.token);
});

document.querySelector("#loadProducts").addEventListener("click", async () => {
  const response = await fetch("/api/products");
  const products = await response.json();
  document.querySelector("#products").innerHTML = products.slice(0,8).map((product) =>
    `<div class="product"><strong>${product.name}</strong><br>PHP ${Number(product.price).toFixed(2)} | Stock: ${product.quantity}</div>`
  ).join("");
});

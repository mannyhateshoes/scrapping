const listingsGrid = document.querySelector("#listings-grid");
const searchInput = document.querySelector("#search-input");
const locationInput = document.querySelector("#location-input");
const sortSelect = document.querySelector("#sort-select");
const dialog = document.querySelector("#listing-dialog");
const form = document.querySelector("#listing-form");
const emptyState = document.querySelector("#empty-state");
const resultsCount = document.querySelector("#results-count");
const toast = document.querySelector("#toast");
const feeEstimate = document.querySelector("#fee-estimate");
const paymentStatus = document.querySelector("#payment-status");
const sellerConnectCopy = document.querySelector("#seller-connect-copy");
const connectButton = document.querySelector("#connect-paypal");
const commissionRate = 0.08;
let listings = [];
let activeCategory = "all";
let toastTimeout;
let paypalConfig;
let sellerConnected = false;
let paypalSdkPromise;

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers }
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`The server returned an invalid response (${response.status}).`);
  }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function escapeText(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => toast.classList.remove("visible"), 4500);
}

function getMatchingListings() {
  const query = searchInput.value.trim().toLowerCase();
  const location = locationInput.value.trim().toLowerCase();
  const matches = listings.filter((listing) => {
    const text = `${listing.title} ${listing.description} ${listing.category}`.toLowerCase();
    const categoryMatch = activeCategory === "all" ||
      listing.category === activeCategory ||
      (activeCategory === "metal" && ["brass", "copper", "steel"].includes(listing.category));
    return !listing.sold && categoryMatch && (!query || text.includes(query)) &&
      (!location || listing.location.toLowerCase().includes(location));
  });

  if (sortSelect.value === "price-low") matches.sort((a, b) => a.price - b.price);
  else if (sortSelect.value === "distance") matches.sort((a, b) => a.distance - b.distance);
  else matches.sort((a, b) => b.createdAt - a.createdAt);
  return matches;
}

function renderListings() {
  const matches = getMatchingListings();
  resultsCount.textContent = `${matches.length} ${matches.length === 1 ? "find" : "finds"}`;
  emptyState.hidden = matches.length > 0;
  listingsGrid.hidden = matches.length === 0;
  listingsGrid.innerHTML = matches.map((listing) => {
    const sample = Boolean(listing.sample);
    const price = listing.priceType === "Free" ? "Free" : `£${Number(listing.price).toFixed(2)}`;
    const checkout = listing.paymentEnabled
      ? `<div class="checkout-area" id="paypal-button-${escapeText(listing.id)}"></div>`
      : "";
    return `<article class="listing-card">
      <div class="listing-image ${escapeText(listing.tone || "")}">
        <span class="listing-badge">${sample ? "SAMPLE FIND" : "COMMUNITY FIND"}</span>
        <span class="material-icon" aria-hidden="true">${escapeText(listing.icon || "♻")}</span>
        <span class="listing-price">${price}</span>
      </div>
      <div class="listing-content">
        <p class="listing-category">${escapeText(listing.category)} · ${escapeText(listing.priceType)}</p>
        <h3>${escapeText(listing.title)}</h3>
        <p class="listing-description">${escapeText(listing.description || "Available for collection. Contact poster for details.")}</p>
        <div class="listing-meta"><span class="listing-location">⌖ ${escapeText(listing.location)}</span><span class="listing-seller">${escapeText(listing.seller)}</span></div>
        ${checkout}
      </div>
    </article>`;
  }).join("");
  renderPayPalButtons(matches);
}

function renderPayPalButtons(matches) {
  if (!window.paypal || !paypalConfig?.ready) return;
  matches.filter((listing) => listing.paymentEnabled).forEach((listing) => {
    const container = document.querySelector(`#paypal-button-${CSS.escape(listing.id)}`);
    if (!container) return;
    window.paypal.Buttons({
      style: { layout: "horizontal", label: "paypal", height: 36 },
      createOrder: async () => {
        const order = await apiRequest("/api/paypal/orders", {
          method: "POST",
          body: JSON.stringify({ listingId: listing.id })
        });
        return order.id;
      },
      onApprove: async (data) => {
        try {
          const result = await apiRequest(`/api/paypal/orders/${encodeURIComponent(data.orderID)}/capture`, { method: "POST" });
          if (result.status === "COMPLETED") {
            showToast("Payment complete. The listing has been marked sold.");
            await refreshListings();
          } else {
            showToast("PayPal is still processing the payment. Check your PayPal activity before retrying.");
          }
        } catch (error) {
          console.error("Could not confirm PayPal payment:", error);
          showToast(error.message);
        }
      },
      onError: (error) => {
        console.error("PayPal checkout failed:", error);
        showToast("PayPal checkout failed. Please try again or contact support.");
      }
    }).render(container).catch((error) => {
      console.error("Could not render PayPal checkout:", error);
      showToast("PayPal checkout could not load.");
    });
  });
}

async function loadPayPalSdk() {
  if (!paypalConfig?.ready) return;
  if (window.paypal) return;
  if (paypalSdkPromise) return paypalSdkPromise;
  paypalSdkPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const params = new URLSearchParams({
      "client-id": paypalConfig.clientId,
      currency: paypalConfig.currency,
      intent: "capture",
      components: "buttons"
    });
    script.src = `https://www.paypal.com/sdk/js?${params}`;
    script.onload = resolve;
    script.onerror = () => reject(new Error("PayPal checkout SDK could not load."));
    document.head.append(script);
  });
  try {
    await paypalSdkPromise;
  } catch (error) {
    paypalSdkPromise = null;
    throw error;
  }
}

async function refreshListings() {
  listings = await apiRequest("/api/listings");
  renderListings();
}

function updateSellerStatus(connected) {
  sellerConnected = connected;
  sellerConnectCopy.textContent = connected
    ? "Your PayPal seller account is connected. Paid listings can be published."
    : "Connect a PayPal seller account before posting a paid listing.";
  connectButton.textContent = connected ? "PayPal connected" : "Connect PayPal";
  connectButton.disabled = connected || !paypalConfig?.ready;
}

function restoreDraft() {
  const saved = sessionStorage.getItem("scrapscout-listing-draft");
  if (!saved) return;
  try {
    const draft = JSON.parse(saved);
    for (const [name, value] of Object.entries(draft)) {
      if (form.elements[name]) form.elements[name].value = value;
    }
    sessionStorage.removeItem("scrapscout-listing-draft");
    updateFeeEstimate();
  } catch (error) {
    sessionStorage.removeItem("scrapscout-listing-draft");
    console.error("Could not restore the listing draft:", error);
  }
}

async function initialize() {
  try {
    [listings, paypalConfig] = await Promise.all([
      apiRequest("/api/listings"),
      apiRequest("/api/paypal/config")
    ]);
    paymentStatus.textContent = paypalConfig.ready
      ? `${paypalConfig.mode === "sandbox" ? "Sandbox" : "Live"} PayPal checkout is ready. Commission is collected automatically on paid sales.`
      : "Checkout is inactive until PayPal partner credentials and your platform merchant ID are configured.";
    const sellerStatus = await apiRequest("/api/paypal/seller-status");
    updateSellerStatus(sellerStatus.connected);
    renderListings();
    restoreDraft();
  } catch (error) {
    console.error("Could not initialize ScrapScout:", error);
    showToast(`ScrapScout couldn't connect to its backend: ${error.message}`);
    paymentStatus.textContent = "Backend unavailable. Start the server with npm start.";
    return;
  }
  if (paypalConfig.ready) {
    try {
      await loadPayPalSdk();
      renderListings();
    } catch (error) {
      console.error("Could not initialize PayPal checkout:", error);
      paymentStatus.textContent = "PayPal is configured, but its checkout controls could not load.";
      showToast(error.message);
    }
  }

  const result = new URLSearchParams(window.location.search).get("sellerConnected");
  if (result === "1") showToast("PayPal seller account connected.");
  else if (result === "cancelled") showToast("PayPal onboarding was cancelled.");
  else if (result === "failed") showToast("PayPal onboarding could not be verified. Please try again.");
  if (result) {
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.delete("sellerConnected");
    window.history.replaceState({}, "", nextUrl);
  }
}

document.querySelectorAll("[data-open-form]").forEach((button) => {
  button.addEventListener("click", () => dialog.showModal());
});
document.querySelectorAll("[data-close-form]").forEach((button) => {
  button.addEventListener("click", () => dialog.close());
});

document.querySelectorAll("[data-category]").forEach((button) => {
  button.addEventListener("click", () => {
    activeCategory = button.dataset.category;
    document.querySelector(".filter-chip.selected")?.classList.remove("selected");
    button.classList.add("selected");
    renderListings();
  });
});

searchInput.addEventListener("input", renderListings);
locationInput.addEventListener("input", renderListings);
sortSelect.addEventListener("change", renderListings);
document.querySelector("#search-button").addEventListener("click", () => {
  renderListings();
  document.querySelector("#listings").scrollIntoView({ behavior: "smooth" });
});
document.querySelector("#clear-filters").addEventListener("click", () => {
  searchInput.value = "";
  locationInput.value = "";
  activeCategory = "all";
  document.querySelector(".filter-chip.selected")?.classList.remove("selected");
  document.querySelector('[data-category="all"]').classList.add("selected");
  renderListings();
});

form.elements.priceType.addEventListener("change", updateFeeEstimate);
form.elements.price.addEventListener("input", updateFeeEstimate);
connectButton.addEventListener("click", async () => {
  if (!paypalConfig?.ready) {
    showToast("PayPal sandbox credentials are not configured on the backend yet.");
    return;
  }
  try {
    sessionStorage.setItem("scrapscout-listing-draft", JSON.stringify(Object.fromEntries(new FormData(form))));
    const result = await apiRequest("/api/paypal/onboard", { method: "POST" });
    window.location.assign(result.url);
  } catch (error) {
    showToast(error.message);
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = new FormData(form);
  const priceType = data.get("priceType");
  const price = priceType === "Free" ? 0 : Number(data.get("price"));
  if (priceType === "For sale" && (!Number.isFinite(price) || price <= 0)) {
    form.elements.price.setCustomValidity("Enter a price greater than zero.");
    form.elements.price.reportValidity();
    return;
  }
  form.elements.price.setCustomValidity("");
  if (priceType === "For sale" && !sellerConnected) {
    showToast("Connect your PayPal seller account before posting a paid listing.");
    return;
  }

  try {
    const listing = await apiRequest("/api/listings", {
      method: "POST",
      body: JSON.stringify({
        title: data.get("title"),
        category: data.get("category"),
        description: data.get("description"),
        location: data.get("location"),
        seller: data.get("seller"),
        priceType,
        price
      })
    });
    listings.unshift(listing);
    form.reset();
    updateFeeEstimate();
    dialog.close();
    searchInput.value = "";
    locationInput.value = "";
    activeCategory = "all";
    document.querySelector(".filter-chip.selected")?.classList.remove("selected");
    document.querySelector('[data-category="all"]').classList.add("selected");
    sortSelect.value = "recent";
    renderListings();
    document.querySelector("#listings").scrollIntoView({ behavior: "smooth" });
    showToast("Your listing has been published.");
  } catch (error) {
    console.error("Could not publish listing:", error);
    showToast(error.message);
  }
});

function updateFeeEstimate() {
  const isPaid = form.elements.priceType.value === "For sale";
  const amount = Number(form.elements.price.value);
  if (!isPaid) {
    feeEstimate.textContent = "Free listings have no commission.";
    return;
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    feeEstimate.textContent = "Paid sales have an 8% ScrapScout commission at checkout.";
    return;
  }
  const commission = Math.round(amount * 100 * commissionRate) / 100;
  feeEstimate.textContent = `Estimated 8% commission: £${commission.toFixed(2)}. Estimated seller payout: £${(amount - commission).toFixed(2)}.`;
}

initialize();

const VERSION = "v1.0.0";
const routes = {
  "/": () => `Overview Dashboard (${VERSION}) - Migrated from Vercel to FlyMy.AI`,
  "/dashboard/billing/42": () => `Invoice #42 - Pro Team Plan ($49/mo) - Status: PAID (${VERSION})`,
  "/settings/team": () => `Team Settings - 4 active members (${VERSION})`
};
function currentPath() {
  if (window.location.hash && window.location.hash.startsWith("#/")) {
    return window.location.hash.slice(1);
  }
  const p = window.location.pathname;
  const m = p.match(/\/api\/v1\/agents\/sites\/v\/[^/]+(.*)$/);
  if (m) {
    const rel = m[1] || "/";
    return rel === "/index.html" ? "/" : rel;
  }
  return p || "/";
}
function render(path) {
  const el = document.getElementById("route-view");
  const handler = routes[path] || (() => `Client Route: ${path} (${VERSION})`);
  if (el) el.textContent = handler();
}
window.addEventListener("popstate", () => render(currentPath()));
window.addEventListener("hashchange", () => render(currentPath()));
render(currentPath());

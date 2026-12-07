export const DESKTOP_MODE_KEY = "reupai.client.mode";

function defaultStorage() {
  return typeof window !== "undefined" ? window.sessionStorage : null;
}

function defaultSearch() {
  return typeof window !== "undefined" ? window.location.search : "";
}

export function syncClientModeFromLocation({
  search = defaultSearch(),
  storage = defaultStorage(),
} = {}) {
  try {
    const params = new URLSearchParams(search || "");
    const param = (params.get("client") || "").trim().toLowerCase();
    if (param === "desktop") {
      storage?.setItem(DESKTOP_MODE_KEY, "desktop");
      return "desktop";
    }
    if (param === "web") {
      storage?.removeItem(DESKTOP_MODE_KEY);
      return "web";
    }
  } catch {}
  return getClientMode({ search, storage });
}

export function getClientMode({
  search = defaultSearch(),
  storage = defaultStorage(),
} = {}) {
  try {
    const params = new URLSearchParams(search || "");
    const param = (params.get("client") || "").trim().toLowerCase();
    if (param === "desktop") return "desktop";
    if (param === "web") return "web";
    if (storage?.getItem(DESKTOP_MODE_KEY) === "desktop") return "desktop";
  } catch {}
  return "web";
}

export function isDesktopClient(options) {
  return getClientMode(options) === "desktop";
}

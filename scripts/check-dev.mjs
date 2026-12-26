export function isDevelopmentTarget(env) {
  if (env.APP_ENV !== "development" || env.MONGODB_DB !== "notika_dev") return false;
  if (env.VERCEL || env.VERCEL_ENV || (env.NODE_ENV && env.NODE_ENV !== "development")) return false;
  try {
    const uri = new URL(env.MONGODB_URI);
    return uri.protocol === "mongodb+srv:" &&
      /^notika-dev\.[a-z0-9]+\.mongodb\.net$/.test(uri.host) &&
      uri.username === "notika_api_dev" && Boolean(uri.password) &&
      uri.pathname === "/notika_dev" && !uri.hash &&
      [...uri.searchParams.keys()].every(key => ["authSource", "retryWrites", "w"].includes(key)) &&
      uri.searchParams.getAll("authSource").length === 1 &&
      uri.searchParams.get("authSource") === "admin";
  } catch {
    return false;
  }
}

if (import.meta.main) {
  if (isDevelopmentTarget(process.env)) {
    console.log("Destino local compatible con notika_dev. Sin conexión a Atlas.");
  } else {
    console.error("Configuración incompatible con el desarrollo local.");
    process.exitCode = 1;
  }
}

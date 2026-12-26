import test from "node:test";
import assert from "node:assert/strict";
import { isDevelopmentTarget } from "./check-dev.mjs";

const uri = "mongodb+srv://notika_api_dev:example@notika-dev.demo.mongodb.net/notika_dev?authSource=admin";
const dev = { APP_ENV: "development", MONGODB_DB: "notika_dev", MONGODB_URI: uri };
test("local development", () => assert.equal(isDevelopmentTarget(dev), true));
for (const [name, change] of Object.entries({
  production: { APP_ENV: "production" },
  missing: { APP_ENV: undefined },
  deployment: { VERCEL_ENV: "preview" },
  runtime: { NODE_ENV: "production" },
  database: { MONGODB_DB: "notika_prod" },
  path: { MONGODB_URI: uri.replace("/notika_dev?", "/notika_prod?") },
  host: { MONGODB_URI: uri.replace("notika-dev.", "notika-prod.") },
  account: { MONGODB_URI: uri.replace("notika_api_dev", "admin") },
  invalid: { MONGODB_URI: "" },
  override: { MONGODB_URI: uri + "&authSource=other" }
})) test(name, () => assert.equal(isDevelopmentTarget({...dev, ...change}), false));

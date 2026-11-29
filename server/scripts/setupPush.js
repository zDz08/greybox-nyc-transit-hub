import { readFile, writeFile } from "node:fs/promises";
import { generateVAPIDKeys } from "web-push";

const envFile = new URL("../.env", import.meta.url);
let text = await readFile(envFile, "utf8").catch(() => "");
const exists = (name) => new RegExp(`^${name}=.+`, "m").test(text);
function add(name, value) {
    const pattern = new RegExp(`^${name}=.*$`, "m");
    text = pattern.test(text) ? text.replace(pattern, `${name}=${value}`) : `${text.trimEnd()}\n${name}=${value}\n`;
}
if (exists("VAPID_PUBLIC_KEY") !== exists("VAPID_PRIVATE_KEY")) throw new Error("Both VAPID keys must be configured together. Keep existing subscriptions in mind before changing them.");
if (!exists("VAPID_PUBLIC_KEY")) {
    const keys = generateVAPIDKeys();
    add("VAPID_PUBLIC_KEY", keys.publicKey); add("VAPID_PRIVATE_KEY", keys.privateKey);
}
if (!exists("VAPID_SUBJECT")) add("VAPID_SUBJECT", "https://localhost");
if (!exists("APP_PUBLIC_URL")) add("APP_PUBLIC_URL", process.argv[2] || "http://localhost:5173");
if (!exists("NOTIFICATIONS_ENABLED")) add("NOTIFICATIONS_ENABLED", "false");
await writeFile(envFile, text, { mode: 0o600 });
console.log("Web Push keys configured in the ignored server/.env. No secrets were printed. Set a real VAPID contact and APP_PUBLIC_URL before deployment, then enable NOTIFICATIONS_ENABLED and restart the backend.");

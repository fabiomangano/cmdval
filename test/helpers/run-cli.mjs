import { fileURLToPath } from "node:url";
import { redirectHome } from "./temporary-storage.mjs";

const [home, ...args] = process.argv.slice(2);
const entry = new URL("../../dist/index.js", import.meta.url);

redirectHome(home);
process.argv = [process.execPath, fileURLToPath(entry), ...args];
await import(entry);

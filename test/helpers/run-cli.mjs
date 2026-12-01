import { fileURLToPath } from "node:url";
import { redirectHome } from "./temporary-storage.mjs";

const [home, ...args] = process.argv.slice(2);
const entry = new URL("../../dist/index.js", import.meta.url);

redirectHome(home);
if (process.env.CMDVAL_TEST_TTY_STDIN === "1") {
  Object.defineProperty(process.stdin, "isTTY", { value: true });
}
process.argv = [process.execPath, fileURLToPath(entry), ...args];
await import(entry);

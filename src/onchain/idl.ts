import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import type { Pvix } from "../../target/types/pvix.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const idlPath = resolve(__dirname, "../../target/idl/pvix.json");

export const IDL = JSON.parse(readFileSync(idlPath, "utf8")) as Pvix;
export type { Pvix };

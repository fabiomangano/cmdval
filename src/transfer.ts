import { createReadStream, createWriteStream } from "node:fs";
import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export async function readImport(source: string | Readable): Promise<string> {
  const input = typeof source === "string" ? createReadStream(source) : source;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of input) {
    if (!(chunk instanceof Uint8Array)) {
      throw new Error("Import input must provide raw bytes.");
    }
    size += chunk.byteLength;
    if (size > MAX_IMPORT_BYTES) {
      throw new Error("Import input exceeds the maximum size of 10 MiB.");
    }
    chunks.push(chunk);
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size));
  } catch (error) {
    throw new Error("Import input is not valid UTF-8.", { cause: error });
  }
}

export async function writeExport(document: string, destination: string | Writable): Promise<void> {
  const output = typeof destination === "string"
    ? createWriteStream(destination, { flags: "wx", encoding: "utf8", mode: 0o600 })
    : destination;
  await pipeline(Readable.from([document]), output);
}

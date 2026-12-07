import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const globalForDbMutex = globalThis as unknown as {
  wpcloudDbLockTail?: Promise<void>;
  wpcloudDbActiveToken?: symbol | null;
  wpcloudDbLockAls?: AsyncLocalStorage<symbol>;
};

function getLockAls(): AsyncLocalStorage<symbol> {
  if (!globalForDbMutex.wpcloudDbLockAls) {
    globalForDbMutex.wpcloudDbLockAls = new AsyncLocalStorage<symbol>();
  }
  return globalForDbMutex.wpcloudDbLockAls;
}

/**
 * Serializes asynchronous read-modify-write database operations in FIFO order
 * across concurrent requests and background timers while permitting safe re-entry
 * within the currently active lock execution chain.
 */
export async function withDbLock<T>(fn: () => Promise<T>): Promise<T> {
  const als = getLockAls();
  const currentToken = als.getStore();
  if (
    currentToken &&
    globalForDbMutex.wpcloudDbActiveToken &&
    currentToken === globalForDbMutex.wpcloudDbActiveToken
  ) {
    return fn();
  }

  const previous = globalForDbMutex.wpcloudDbLockTail ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  globalForDbMutex.wpcloudDbLockTail = gate;

  await previous.catch(() => undefined);

  const token = Symbol("wpcloudDbLock");
  globalForDbMutex.wpcloudDbActiveToken = token;
  try {
    return await als.run(token, fn);
  } finally {
    if (globalForDbMutex.wpcloudDbActiveToken === token) {
      globalForDbMutex.wpcloudDbActiveToken = null;
    }
    release();
  }
}

/**
 * Atomically writes a file by writing to a unique sibling temporary file
 * and renaming it over the target path so readers never observe truncated JSON.
 */
export async function writeFileAtomic(
  filePath: string,
  content: string,
  options?: { mode?: number }
): Promise<void> {
  const resolved = path.resolve(filePath);
  const dir = path.dirname(resolved);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(
    dir,
    `.${path.basename(resolved)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`
  );

  try {
    await fs.writeFile(tmpPath, content, {
      encoding: "utf8",
      ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    });
    await fs.rename(tmpPath, resolved);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

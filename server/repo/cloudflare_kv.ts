/**
 * Cloudflare KV-backed implementation of the repository factory.
 *
 * Keys are namespaced by JSON-encoding the key path. This backend is for a
 * fresh Cloudflare deployment; existing Deno KV data is not migrated.
 */
import type { KvKeyPart, KvRepo } from "@kuboon/kv";
import type { RepoFactory } from "./slides.ts";

export type CloudflareKvNamespace = {
  get(key: string, type?: "text" | "json"): Promise<unknown>;
  put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void>;
  list(options: { prefix?: string }): Promise<{
    keys: Array<{ name: string }>;
  }>;
};

function encodePart(part: KvKeyPart): string {
  if (part instanceof Uint8Array) {
    return Array.from(part, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return encodeURIComponent(String(part));
}

function keyName(prefix: KvKeyPart[], key: KvKeyPart[]): string {
  return `${prefix.map(encodePart).join(":")}:${key.map(encodePart).join(":")}`;
}

class CloudflareKvEntry<T> {
  constructor(
    readonly namespace: CloudflareKvNamespace,
    readonly key: string,
  ) {}

  async get(): Promise<T | null> {
    const value = await this.namespace.get(this.key, "json");
    return (value as T | null) ?? null;
  }

  async update(
    updater: () => T,
    options: { expireIn?: number } = {},
  ): Promise<T> {
    const next = updater();
    const putOptions = options.expireIn
      ? { expirationTtl: Math.ceil(options.expireIn / 1000) }
      : undefined;
    await this.namespace.put(this.key, JSON.stringify(next), putOptions);
    return next;
  }
}

class CloudflareKvRepo<T> {
  constructor(
    readonly namespace: CloudflareKvNamespace,
    readonly prefix: KvKeyPart[],
  ) {}

  entry(...key: KvKeyPart[]): CloudflareKvEntry<T> {
    return new CloudflareKvEntry<T>(
      this.namespace,
      keyName(this.prefix, key),
    );
  }

  async *[Symbol.asyncIterator]() {
    const prefix = `${this.prefix.map(encodePart).join(":")}:`;
    const listed = await this.namespace.list({ prefix });
    for (const item of listed.keys) {
      yield new CloudflareKvEntry<T>(this.namespace, item.name);
    }
  }
}

export function cloudflareKvFactory(
  namespace: CloudflareKvNamespace,
): RepoFactory {
  return <T>(prefix: KvKeyPart[]) =>
    new CloudflareKvRepo<T>(namespace, prefix) as unknown as KvRepo<T>;
}

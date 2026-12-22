/**
 * Build the server as a single Cloudflare Worker module.
 *
 * Static assets are served by Wrangler Assets; this bundle only contains the
 * HTTP application, KV adapter, and Durable Object relay.
 */
if (import.meta.main) {
  await Deno.bundle({
    entrypoints: [import.meta.resolve("../cloudflare/worker.ts")],
    outputDir: new URL("../cloudflare/dist", import.meta.url).pathname,
    platform: "browser",
    format: "esm",
    codeSplitting: false,
    minify: true,
    write: true,
  });
  console.log("[bundler] cloudflare worker complete");
}

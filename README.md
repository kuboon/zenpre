# ZenPre

`---` 区切りの markdown をそのままプレゼンにする、AI 時代のプレゼンツール。

- 要件: [PLAN.md](./PLAN.md)
- 実装計画: [IMPLEMENTATION.md](./IMPLEMENTATION.md)
- スライドを作る AI 向けガイド: [AGENTS.md](./AGENTS.md)(本番では `/AGENTS.md`
  で配信)

## 構成

Deno workspace:

- [`packages/zenpre/`](./packages/zenpre/) — JSR
  [`@kuboon/zenpre`](https://jsr.io/@kuboon/zenpre)。schemas / keys / render (md
  → multipage HTML)/ `<zen-slide-viewer>`(今後 relay_client / recorder を追加)
- [`server/`](./server/) — ZenPre 本体(Remix v3
  fetch-router)
- [`client/`](./client/) — 本体サイトの hydration エントリ
- [`bundler/`](./bundler/) — `Deno.bundle` + Tailwind v4 + daisyUI → `bundled/`

## 開発

```bash
deno task dev    # bundle して localhost:8000 で起動(--watch)
deno task test   # 全 workspace のテスト
deno task check  # type check + lint + fmt --check
deno task build  # bundled/ を生成
```

## Cloudflare Workers

Cloudflare 側には Deno の永続データは移行されません。新しい Worker 用
Namespace と Durable Object binding を作成してからデプロイします。

```bash
# 1 回だけ Worker 用 KV Namespace を作成
npx wrangler kv namespace create ZENPRE_KV
npx wrangler kv namespace create ZENPRE_KV --preview

# wrangler.toml の id / preview_id を上の出力に更新
deno task build
deno task build:cloudflare
npx wrangler deploy
```

GitHub Actions からデプロイする場合は `CLOUDFLARE_API_TOKEN` と
`CLOUDFLARE_ACCOUNT_ID` をリポジトリの Actions secrets に設定してください。

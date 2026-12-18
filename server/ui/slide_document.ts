/**
 * スライド 1 枚を丸ごと表示する HTML ドキュメントの生成。
 *
 * `/s/:slide_id`(KV のスライド)とトップページ(`/` の自動再生プレゼン)の
 * 両方から使う共通レンダラ。markdown を {@link renderSlides} で multipage HTML
 * にして light DOM に SSR し、`<zen-slide-viewer>`(/slide.js)が enhancement
 * する。`autoplay` を渡すとビューアが自動でページ送りする。
 */
import { renderSlides } from "@kuboon/zenpre/render.ts";
import { escapeHtml } from "@kuboon/zenpre/sandbox.ts";
import type { TimelineEntry } from "@kuboon/zenpre/schemas.ts";

/**
 * CTA に使ってよいのは同一サイト内への遷移だけ。`/path`・`#frag`・`?query` を
 * 許可し、`javascript:` 等のスキームや `//host`(スキーム相対)は弾く。
 */
const safeInternalHref = (href: string): string | null =>
  /^(?:\/(?!\/)|#|\?)/.test(href) ? href : null;

/** author CSS を `<style>` に埋める前の最小サニタイズ(style/script の閉じタグ封じ)。 */
const sanitizeCss = (css: string): string =>
  css.replace(/<\/(style|script)/gi, "<\\/$1");

export type SlideDocInput = {
  title: string;
  markdown: string;
  css?: string;
  theme?: string;
  /** 自動再生する場合の 1 ページあたりの表示時間(ms)。省略で自動再生なし。 */
  autoplayMs?: number;
  /** 読み込むクライアントスクリプト(default: "/slide.js")。 */
  clientScript?: string;
  /** Talk(relay)にひも付ける場合の設定。 */
  talk?: { talk_id: string; role: "audience" | "presenter" | "moderator" };
  /** 埋め込み固定 timeline(Player で再生する。reaction layer も出す)。 */
  timeline?: TimelineEntry[];
  /** 画面右上に出す導線リンク(トップページから `/new` へ、等)。 */
  cta?: { href: string; label: string };
  /**
   * phone モックアップの枠に入れて見せる。ランディングページ(`/`)の演出専用。
   * 実際に発表・閲覧するページは枠なしの全画面で表示する(default: false)。
   */
  phoneMock?: boolean;
  /**
   * ステージ(スライド表示部)をページ全体のレイアウトに埋め込む。
   * ランディングページ(`/`)が phone モックアップを自前の構成の一部として
   * 置くために使う。省略時はステージだけを body に置く。
   */
  shell?: (stage: string) => string;
  /** 画面右下に「3 / 10」形式のページ番号を出す(default: false)。 */
  pageCounter?: boolean;
  /**
   * X(Twitter)の Player Card / OGP の meta を出す。このページ自身を
   * `twitter:player` として X のポスト内 iframe で再生させる。
   * URL はすべて絶対 HTTPS URL で渡すこと。
   */
  card?: {
    /** このページの絶対 URL(`og:url` と `twitter:player`)。 */
    url: string;
    /** ポスター画像の絶対 URL(正方形 PNG/JPG)。 */
    image: string;
    /** 説明文。省略時は 1 ページ目の本文から作る。 */
    description?: string;
  };
};

/** X Player Card の iframe サイズ。これより大きいと画像カードに落ちる報告がある。 */
const PLAYER_SIZE = 480;

/** HTML 片からタグを除いたプレーンテキスト(空白を 1 つに畳む)。 */
const htmlToText = (html: string): string =>
  html
    .replace(/<(script|style|svg|iframe)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const truncate = (s: string, max: number): string =>
  [...s].length > max ? [...s].slice(0, max - 1).join("") + "…" : s;

/** 1 ページ目の本文(h1 を除く)から説明文を作る。 */
function describeFirstPage(firstPage: string | undefined): string {
  const body = (firstPage ?? "").replace(/<h1\b[\s\S]*?<\/h1>/i, " ");
  return truncate(htmlToText(body) || "ZenPre のスライド", 200);
}

function cardMeta(
  card: NonNullable<SlideDocInput["card"]>,
  title: string,
  firstPage: string | undefined,
): string {
  const description = truncate(
    card.description ?? describeFirstPage(firstPage),
    200,
  );
  const meta = (attr: "name" | "property", key: string, value: string) =>
    `\n<meta ${attr}="${key}" content="${escapeHtml(value)}">`;
  return [
    meta("name", "description", description),
    meta("property", "og:type", "website"),
    meta("property", "og:site_name", "ZenPre"),
    meta("property", "og:title", truncate(title, 70)),
    meta("property", "og:description", description),
    meta("property", "og:url", card.url),
    meta("property", "og:image", card.image),
    meta("name", "twitter:card", "player"),
    meta("name", "twitter:title", truncate(title, 70)),
    meta("name", "twitter:description", description),
    meta("name", "twitter:image", card.image),
    meta("name", "twitter:player", card.url),
    meta("name", "twitter:player:width", String(PLAYER_SIZE)),
    meta("name", "twitter:player:height", String(PLAYER_SIZE)),
  ].join("");
}

/** スライド表示用の完全な HTML ドキュメントを返す。 */
export async function renderSlideDocument(
  input: SlideDocInput,
): Promise<string> {
  const theme = input.theme ?? "light";
  const rendered = await renderSlides(input.markdown, {});
  const pagesHtml = rendered.pages
    .map((html, i) =>
      `<section class="zen-page" data-page="${
        i + 1
      }"><div class="zen-content prose prose-sm">${html}</div></section>`
    )
    .join("");

  const data = JSON.stringify({
    pages: rendered.pages,
    headings: rendered.headings,
    theme,
    autoplayMs: input.autoplayMs,
  }).replace(/</g, "\\u003c");

  const autoplayAttr = input.autoplayMs
    ? ` autoplay data-autoplay-ms="${input.autoplayMs}"`
    : "";

  const clientScript = input.clientScript ?? "/slide.js";
  const talkScript = input.talk
    ? `\n<script type="application/json" id="zen-talk-data">${
      JSON.stringify(input.talk).replace(/</g, "\\u003c")
    }</script>`
    : "";
  const timelineScript = input.timeline
    ? `\n<script type="application/json" id="zen-timeline-data">${
      JSON.stringify(input.timeline).replace(/</g, "\\u003c")
    }</script>`
    : "";
  // relay(talk)または埋め込み timeline があるとき reaction を表示する。
  const reactionLayer = input.talk || input.timeline
    ? "\n<zen-reaction-layer></zen-reaction-layer>"
    : "";
  // Talk のときは post 一覧を出す。role に応じてフォーム/モデレータ UI を切り替える。
  const talkRole = input.talk?.role;
  const postViewer = talkRole
    ? `\n<zen-post-viewer data-role="${talkRole}"></zen-post-viewer>`
    : "";
  const moderatorUi = talkRole === "presenter" || talkRole === "moderator"
    ? "\n<zen-moderator-ui></zen-moderator-ui>"
    : "";
  // 画面下部のドック。承認待ち(moderator UI)→ 投稿一覧 → 各種バーの順に
  // 縦に積む。client 側のリアクションバー/再生バーもここに追加される。
  const dock = postViewer || moderatorUi
    ? `\n<div class="zen-dock">${moderatorUi}${postViewer}\n</div>`
    : "";

  const ctaHref = input.cta ? safeInternalHref(input.cta.href) : null;
  const cta = input.cta && ctaHref
    ? `\n<a class="zen-cta" href="${escapeHtml(ctaHref)}">${
      escapeHtml(input.cta.label)
    }</a>`
    : "";

  const pageCount = rendered.pages.length;
  // JS 無効でも「1 / N」は見える。ページ送りに応じて client 側で更新する。
  const pageCounter = input.pageCounter
    ? `\n<div class="zen-page-counter" aria-live="polite" data-total="${pageCount}">1 / ${pageCount}</div>`
    : "";

  const viewer =
    `<zen-slide-viewer${autoplayAttr}><div class="zen-track">${pagesHtml}</div></zen-slide-viewer>${reactionLayer}${pageCounter}`;
  // phone モックアップはランディングの演出だけ。閲覧・発表ページは全画面。
  const stage = input.phoneMock
    ? `<div class="zen-stage">
<div class="mockup-phone">
<div class="mockup-phone-camera"></div>
<div class="mockup-phone-display">
${viewer}
</div>
</div>
</div>`
    : `<div class="zen-screen">
${viewer}
</div>`;

  return `<!doctype html>
<html lang="ja" data-theme="${escapeHtml(theme)}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title>${escapeHtml(input.title)} — ZenPre</title>${
    input.card ? cardMeta(input.card, input.title, rendered.pages[0]) : ""
  }
<link rel="stylesheet" href="/style.css">
<style>${sanitizeCss(input.css ?? "")}</style>
</head>
<body${input.shell ? ' class="zen-landing-body"' : ""}>
${input.shell ? input.shell(stage) : stage}${dock}${cta}
<script type="application/json" id="zen-slide-data">${data}</script>${talkScript}${timelineScript}
<script type="module" src="${clientScript}"></script>
</body>
</html>`;
}

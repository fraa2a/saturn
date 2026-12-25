/** The pixels of the startup header's logo (`LARGE_LOGO` in coding-agent's `saturn-look/logo.ts`), one path per shade. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="1 0 30 14" shape-rendering="crispEdges" aria-hidden="true"><path class="p0" d="M22 8h1v1h-1zM21 9h2v1h-2z"/><path class="p1" d="M20 3h2v1h-2zM19 9h2v1h-2zM18 10h4v1h-4zM11 11h1v1h-1zM16 11h4v1h-4zM12 12h1v1h-1z"/><path class="p2" d="M20 2h1v1h-1zM19 3h1v1h-1zM18 4h5v1h-5zM22 5h1v1h-1zM22 6h1v1h-1zM15 10h3v1h-3zM12 11h4v1h-4zM20 11h1v1h-1zM13 12h7v1h-7zM13 13h6v1h-6z"/><path class="p3" d="M18 0h1v1h-1zM19 1h1v1h-1zM19 2h1v1h-1zM18 3h1v1h-1zM16 4h2v1h-2zM9 5h1v1h-1zM14 5h8v1h-8zM9 6h3v1h-3zM21 6h1v1h-1zM9 7h1v1h-1zM20 7h1v1h-1z"/><path class="p4" d="M13 0h5v1h-5zM17 1h2v1h-2zM17 2h2v1h-2zM16 3h2v1h-2zM9 4h2v1h-2zM13 4h3v1h-3zM10 5h4v1h-4zM12 6h9v1h-9zM10 7h4v1h-4zM18 7h2v1h-2zM9 8h1v1h-1zM9 9h2v1h-2z"/><path class="p5" d="M12 1h5v1h-5zM11 2h6v1h-6zM10 3h6v1h-6zM11 4h2v1h-2zM14 7h4v1h-4zM10 8h8v1h-8zM11 9h2v1h-2z"/><path class="r1" d="M23 2h1v1h-1zM28 3h1v1h-1zM28 4h1v1h-1zM3 9h1v1h-1zM3 10h1v1h-1zM8 11h1v1h-1z"/><path class="r2" d="M22 2h1v1h-1zM24 2h5v1h-5zM29 3h1v1h-1zM25 4h1v1h-1zM29 4h1v1h-1zM25 5h1v1h-1zM27 5h1v1h-1zM7 6h1v1h-1zM23 6h1v1h-1zM26 6h1v1h-1zM5 7h1v1h-1zM8 7h1v1h-1zM24 7h1v1h-1zM4 8h1v1h-1zM6 8h1v1h-1zM19 8h3v1h-3zM2 9h1v1h-1zM6 9h1v1h-1zM15 9h1v1h-1zM18 9h1v1h-1zM2 10h1v1h-1zM10 10h1v1h-1zM13 10h2v1h-2zM3 11h5v1h-5zM9 11h1v1h-1z"/><path class="r3" d="M29 2h1v1h-1zM22 3h4v1h-4zM30 3h1v1h-1zM26 4h1v1h-1zM26 5h1v1h-1zM28 5h1v1h-1zM8 6h1v1h-1zM24 6h2v1h-2zM6 7h2v1h-2zM21 7h3v1h-3zM3 8h1v1h-1zM5 8h1v1h-1zM18 8h1v1h-1zM5 9h1v1h-1zM13 9h2v1h-2zM16 9h2v1h-2zM1 10h1v1h-1zM6 10h4v1h-4zM11 10h2v1h-2zM2 11h1v1h-1z"/><path class="r4" d="M26 3h2v1h-2zM27 4h1v1h-1zM4 9h1v1h-1zM4 10h2v1h-2z"/></svg>`;

function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

/** The page's one inline stylesheet (light or dark as the system is), exactly as it appears between `<style>` and `</style>`: a server sending a
 * Content-Security-Policy allows it by this text's hash. */
export const OAUTH_PAGE_STYLE = `
    :root {
      --text: #18181b;
      --text-dim: #52525b;
      --page-bg: #fafafa;
      --font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji";
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --text: #fafafa;
        --text-dim: #a1a1aa;
        --page-bg: #09090b;
      }
    }
    * { box-sizing: border-box; }
    html { color-scheme: light dark; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      background: var(--page-bg);
      color: var(--text);
      font-family: var(--font-sans);
      text-align: center;
    }
    main {
      width: 100%;
      max-width: 560px;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
    }
    .logo {
      width: 180px;
      height: 84px;
      display: block;
      margin-bottom: 24px;
    }
    .p0 { fill: #603a16; }
    .p1 { fill: #845422; }
    .p2 { fill: #a67030; }
    .p3 { fill: #c28c42; }
    .p4 { fill: #d8a658; }
    .p5 { fill: #e8be74; }
    .r1 { fill: #345676; }
    .r2 { fill: #4c7698; }
    .r3 { fill: #6896b8; }
    .r4 { fill: #88b4d2; }
    @media (prefers-color-scheme: dark) {
      .p0 { fill: #5c3e26; }
      .p1 { fill: #8a5e34; }
      .p2 { fill: #b28046; }
      .p3 { fill: #d4a460; }
      .p4 { fill: #ecc888; }
      .p5 { fill: #fae6b6; }
      .r1 { fill: #5c7c98; }
      .r2 { fill: #8ab0ca; }
      .r3 { fill: #bedeee; }
      .r4 { fill: #e8f6fc; }
    }
    h1 {
      margin: 0 0 10px;
      font-size: 28px;
      line-height: 1.15;
      font-weight: 650;
      color: var(--text);
    }
    p {
      margin: 0;
      line-height: 1.7;
      color: var(--text-dim);
      font-size: 15px;
    }
    .details {
      margin-top: 16px;
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--text-dim);
      white-space: pre-wrap;
      word-break: break-word;
    }
  `;

/** The texts of an OAuth landing page; all are escaped. */
export interface OAuthPageOptions {
	title: string;
	heading: string;
	message: string;
	/** Shown below the message in a monospace font. */
	details?: string;
}

/** Renders the OAuth landing page with Saturn's logo and the given texts. */
export function oauthPageHtml(options: OAuthPageOptions): string {
	const title = escapeHtml(options.title);
	const heading = escapeHtml(options.heading);
	const message = escapeHtml(options.message);
	const details = options.details ? escapeHtml(options.details) : undefined;

	return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <title>${title}</title>
  <style>${OAUTH_PAGE_STYLE}</style>
</head>
<body>
  <main>
    <div class="logo">${LOGO_SVG}</div>
    <h1>${heading}</h1>
    <p>${message}</p>
    ${details ? `<div class="details">${details}</div>` : ""}
  </main>
</body>
</html>`;
}

export function oauthSuccessHtml(message: string): string {
	return oauthPageHtml({
		title: "Authentication successful",
		heading: "Authentication successful",
		message,
	});
}

export function oauthErrorHtml(message: string, details?: string): string {
	return oauthPageHtml({
		title: "Authentication failed",
		heading: "Authentication failed",
		message,
		details,
	});
}

/** Saturn as in the startup header, in planet radii of 100: the ring, the planet, then the ring's near half again. */
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-230 -130 460 260" aria-hidden="true"><defs><linearGradient id="planet" x1="0.25" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#E3B872"/><stop offset="0.2" stop-color="#F3D9A4"/><stop offset="0.36" stop-color="#D9A862"/><stop offset="0.52" stop-color="#EBC58A"/><stop offset="0.7" stop-color="#C28F4E"/><stop offset="1" stop-color="#8A5E34"/></linearGradient></defs><g transform="rotate(-14)" fill="none"><g transform="scale(1 0.26)"><circle r="161" stroke="#6394B8" stroke-width="51"/><circle r="209" stroke="#88B2CE" stroke-width="22"/></g><circle r="100" fill="url(#planet)"/><g transform="scale(1 0.26)"><path stroke="#6394B8" stroke-width="51" d="M-161 0A161 161 0 0 0 161 0"/><path stroke="#88B2CE" stroke-width="22" d="M-209 0A209 209 0 0 0 209 0"/></g></g></svg>`;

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
      width: 142px;
      height: 80px;
      display: block;
      margin-bottom: 24px;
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

#!/usr/bin/env node
/**
 * Renders Saturn's brand icons from assets/saturn/logo.svg on a night sky (a blueprint for
 * development), without Icon Composer, so it runs on any OS. Writes the Icon Composer layers,
 * every tracked PNG and ICO of the three channels, and the web app's public copies.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";
import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

type Channel = "development" | "nightly" | "production";

const CANVAS = 1024;

const SKIES = {
  production: { bottom: "#0b1020", middle: "#151b38", top: "#272b58", glow: "#8f9bd6" },
  nightly: { bottom: "#0f0e24", middle: "#1f1c47", top: "#383170", glow: "#a99fdc" },
  development: { bottom: "#0f2450", middle: "#163566", top: "#1d4680", glow: "#9cc4ef" },
} as const;

// Placed around the edges so the mark stays clear.
const STARS = [
  [104, 150, 4, 0.8],
  [196, 92, 2.5, 0.55],
  [300, 168, 3, 0.65],
  [420, 96, 2, 0.45],
  [566, 132, 3, 0.6],
  [690, 84, 2, 0.5],
  [884, 118, 4.5, 0.85],
  [948, 248, 2.5, 0.55],
  [830, 232, 2, 0.4],
  [76, 318, 2.5, 0.5],
  [156, 272, 2, 0.4],
  [944, 452, 3, 0.6],
  [92, 560, 2, 0.45],
  [70, 760, 3.5, 0.7],
  [176, 846, 2, 0.45],
  [268, 928, 3, 0.55],
  [452, 902, 2, 0.4],
  [604, 946, 3, 0.6],
  [742, 872, 2.5, 0.5],
  [884, 900, 4, 0.75],
  [938, 714, 2, 0.45],
  [860, 608, 2.5, 0.5],
] as const;
const NIGHTLY_EXTRA_STARS = [
  [252, 246, 2, 0.45],
  [760, 180, 2.5, 0.55],
  [132, 432, 1.8, 0.4],
  [908, 804, 2, 0.45],
  [356, 848, 2.2, 0.5],
  [520, 66, 1.8, 0.4],
  [668, 812, 1.8, 0.4],
  [54, 904, 2, 0.45],
] as const;
const SPARKLES = [
  [212, 196, 22],
  [818, 322, 16],
  [156, 700, 16],
] as const;

function sky(channel: Channel): string {
  const colors = SKIES[channel];
  const defs = `<defs>
    <linearGradient id="sky" x1="0" y1="${CANVAS}" x2="${CANVAS}" y2="0" gradientUnits="userSpaceOnUse">
      <stop stop-color="${colors.bottom}"/><stop offset="0.55" stop-color="${colors.middle}"/><stop offset="1" stop-color="${colors.top}"/>
    </linearGradient>
    <radialGradient id="glow" cx="760" cy="230" r="560" gradientUnits="userSpaceOnUse">
      <stop stop-color="${colors.glow}" stop-opacity="0.26"/><stop offset="1" stop-color="${colors.glow}" stop-opacity="0"/>
    </radialGradient>
  </defs>`;
  const fill = `<rect width="${CANVAS}" height="${CANVAS}" fill="url(#sky)"/><rect width="${CANVAS}" height="${CANVAS}" fill="url(#glow)"/>`;
  if (channel === "development") {
    const lines = Array.from({ length: 15 }, (_, index) => {
      const at = (index + 1) * 64;
      const opacity = (index + 1) % 4 === 0 ? 0.18 : 0.08;
      return `<path d="M${at} 0V${CANVAS}M0 ${at}H${CANVAS}" stroke="#fff" stroke-opacity="${opacity}" stroke-width="2"/>`;
    }).join("");
    return `${defs}${fill}${lines}`;
  }
  const stars = [...STARS, ...(channel === "nightly" ? NIGHTLY_EXTRA_STARS : [])]
    .map(
      ([x, y, r, o]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#dfe4ff" fill-opacity="${o}"/>`,
    )
    .join("");
  const sparkles = SPARKLES.map(
    ([x, y, size]) =>
      `<path d="M${x - size} ${y}H${x + size}M${x} ${y - size}V${y + size}" stroke="#c9d0f5" stroke-opacity="0.65" stroke-width="3" stroke-linecap="round"/>`,
  ).join("");
  return `${defs}${fill}${stars}${sparkles}`;
}

/** The mark centered in the canvas, `fraction` of its width. `mark` is drawn in a 512 square. */
function glyph(mark: string, channel: Channel, fraction: number): string {
  const size = CANVAS * fraction;
  const offset = (CANVAS - size) / 2;
  const colored = channel === "development" ? mark.replace("#74c5f7", "#a9d8ff") : mark;
  return `<g transform="translate(${offset} ${offset}) scale(${size / 512})">${colored}</g>`;
}

const svg = (size: number, content: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${CANVAS} ${CANVAS}">${content}</svg>`;

interface Tile {
  /** Transparent margin around the body, in canvas units. */
  readonly inset?: number;
  readonly radius?: number;
}

function tile(
  mark: string,
  channel: Channel,
  size: number,
  { inset = 0, radius = 0 }: Tile = {},
): string {
  const body = CANVAS - inset * 2;
  // Small renditions drop the stars, which turn to noise, and enlarge the mark.
  const small = size <= 48;
  const background = small
    ? sky(channel).replace(/<circle[^>]*\/>|<path[^>]*\/>/g, "")
    : sky(channel);
  return svg(
    size,
    `<clipPath id="body"><rect x="${inset}" y="${inset}" width="${body}" height="${body}" rx="${radius}"/></clipPath>
    <g clip-path="url(#body)"><g transform="translate(${inset} ${inset}) scale(${body / CANVAS})">${background}${glyph(mark, channel, small ? 0.92 : 0.74)}</g></g>`,
  );
}

const png = (content: string) => sharp(Buffer.from(content)).png().toBuffer();
const rounded = (mark: string, channel: Channel, size: number) =>
  png(tile(mark, channel, size, { radius: 228 }));
const opaque = (mark: string, channel: Channel, size: number) =>
  sharp(Buffer.from(tile(mark, channel, size)))
    .flatten({ background: SKIES[channel].bottom })
    .removeAlpha()
    .png()
    .toBuffer();
// The classic macOS safe area: an 824 body inset 100 on a 1024 canvas.
const macos = (mark: string, channel: Channel) =>
  png(tile(mark, channel, CANVAS, { inset: 100, radius: 186 }));
const ico = async (mark: string, channel: Channel, sizes: ReadonlyArray<number>) =>
  encodePngIco(
    await Promise.all(
      sizes.map(async (size) => ({ size, contents: await rounded(mark, channel, size) })),
    ),
  );

class SaturnIconRenderError extends Schema.TaggedError<SaturnIconRenderError>()(
  "SaturnIconRenderError",
  { file: Schema.String, cause: Schema.Defect() },
) {}

const P = BRAND_ASSET_PATHS;
const OUTPUTS = {
  production: {
    project: P.productionIconComposerProject,
    ios: P.productionIosIconPng,
    mac: P.productionMacIconPng,
    universal: P.productionLinuxIconPng,
    windows: P.productionWindowsIconIco,
    favicon: P.productionWebFaviconIco,
    favicon16: P.productionWebFavicon16Png,
    favicon32: P.productionWebFavicon32Png,
    appleTouch: P.productionWebAppleTouchIconPng,
    icon192: P.productionWebIcon192Png,
    icon512: P.productionWebIcon512Png,
  },
  nightly: {
    project: P.nightlyIconComposerProject,
    ios: P.nightlyIosIconPng,
    mac: P.nightlyMacIconPng,
    universal: P.nightlyLinuxIconPng,
    windows: P.nightlyWindowsIconIco,
    favicon: P.nightlyWebFaviconIco,
    favicon16: P.nightlyWebFavicon16Png,
    favicon32: P.nightlyWebFavicon32Png,
    appleTouch: P.nightlyWebAppleTouchIconPng,
    icon192: P.nightlyWebIcon192Png,
    icon512: P.nightlyWebIcon512Png,
  },
  development: {
    project: P.developmentIconComposerProject,
    ios: P.developmentIosIconPng,
    mac: P.developmentDesktopIconPng,
    universal: P.developmentUniversalIconPng,
    windows: P.developmentWindowsIconIco,
    favicon: P.developmentWebFaviconIco,
    favicon16: P.developmentWebFavicon16Png,
    favicon32: P.developmentWebFavicon32Png,
    appleTouch: P.developmentWebAppleTouchIconPng,
    icon192: P.developmentWebIcon192Png,
    icon512: P.developmentWebIcon512Png,
  },
} as const;

// Icon Composer draws the glass and the platform shape itself, so the layers are flat.
const ICON_COMPOSER_DOCUMENT = `${JSON.stringify(
  {
    groups: [
      {
        layers: [
          {
            glass: true,
            "image-name": "glyph.svg",
            name: "Saturn",
            position: { scale: 1, "translation-in-points": [0, 0] },
          },
          {
            glass: false,
            "image-name": "background.svg",
            name: "Background",
            position: { scale: 1, "translation-in-points": [0, 0] },
          },
        ],
        shadow: { kind: "neutral", opacity: 0.5 },
        translucency: { enabled: false, value: 0.2 },
      },
    ],
    "supported-platforms": { circles: ["watchOS"], squares: "shared" },
  },
  null,
  2,
)}\n`;

const generateIcons = Effect.fn("saturnIcons.generate")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("..", import.meta.url));
  const write = Effect.fnUntraced(function* (file: string, contents: string | Uint8Array) {
    const target = path.join(root, file);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* typeof contents === "string"
      ? fs.writeFileString(target, contents)
      : fs.writeFile(target, contents);
  });
  const render = Effect.fnUntraced(function* (file: string, image: () => Promise<Uint8Array>) {
    const contents = yield* Effect.tryPromise({
      try: image,
      catch: (cause) => new SaturnIconRenderError({ file, cause }),
    });
    yield* write(file, contents);
  });

  const logo = yield* fs.readFileString(path.join(root, "assets/saturn/logo.svg"));
  const mark = logo.slice(logo.indexOf(">") + 1, logo.lastIndexOf("</svg>")).trim();

  for (const channel of ["production", "nightly", "development"] as const) {
    const out = OUTPUTS[channel];
    yield* write(`${out.project}/icon.json`, ICON_COMPOSER_DOCUMENT);
    yield* write(`${out.project}/Assets/background.svg`, `${svg(CANVAS, sky(channel))}\n`);
    yield* write(`${out.project}/Assets/glyph.svg`, `${svg(CANVAS, glyph(mark, channel, 0.74))}\n`);
    yield* render(out.ios, () => opaque(mark, channel, CANVAS));
    yield* render(out.mac, () => macos(mark, channel));
    yield* render(out.universal, () => rounded(mark, channel, CANVAS));
    yield* render(out.windows, () => ico(mark, channel, WINDOWS_ICON_SIZES));
    yield* render(out.favicon, () => ico(mark, channel, [16, 32, 48]));
    yield* render(out.favicon16, () => rounded(mark, channel, 16));
    yield* render(out.favicon32, () => rounded(mark, channel, 32));
    yield* render(out.appleTouch, () => opaque(mark, channel, 180));
    yield* render(out.icon192, () => rounded(mark, channel, 192));
    yield* render(out.icon512, () => rounded(mark, channel, 512));
  }

  // The vector icon of the web app: its tab, splash screen and manifest, legible at 16px.
  const vectorIcon = `${tile(mark, "production", 32, { radius: 228 }).replace('width="32" height="32"', 'width="512" height="512"')}\n`;
  yield* write("assets/saturn/icon.svg", vectorIcon);
  yield* write("apps/web/public/saturn-icon.svg", vectorIcon);
});

generateIcons().pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);

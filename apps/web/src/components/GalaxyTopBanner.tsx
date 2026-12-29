import { memo } from "react";
import { cn } from "../lib/utils";

const GALAXY_STARS: ReadonlyArray<{
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly opacity: number;
}> = [
  { cx: 24, cy: 9, r: 0.75, opacity: 0.85 },
  { cx: 68, cy: 22, r: 0.55, opacity: 0.55 },
  { cx: 112, cy: 11, r: 0.65, opacity: 0.72 },
  { cx: 164, cy: 24, r: 0.5, opacity: 0.5 },
  { cx: 214, cy: 8, r: 0.8, opacity: 0.9 },
  { cx: 266, cy: 19, r: 0.55, opacity: 0.6 },
  { cx: 318, cy: 12, r: 0.7, opacity: 0.78 },
  { cx: 372, cy: 25, r: 0.5, opacity: 0.5 },
  { cx: 428, cy: 10, r: 0.85, opacity: 0.88 },
  { cx: 484, cy: 21, r: 0.6, opacity: 0.62 },
  { cx: 540, cy: 9, r: 0.7, opacity: 0.75 },
  { cx: 598, cy: 23, r: 0.55, opacity: 0.58 },
  { cx: 652, cy: 13, r: 0.75, opacity: 0.82 },
  { cx: 708, cy: 7, r: 0.55, opacity: 0.65 },
  { cx: 764, cy: 22, r: 0.65, opacity: 0.7 },
  { cx: 822, cy: 11, r: 0.8, opacity: 0.85 },
  { cx: 880, cy: 24, r: 0.5, opacity: 0.52 },
  { cx: 938, cy: 14, r: 0.7, opacity: 0.78 },
  { cx: 996, cy: 8, r: 0.6, opacity: 0.68 },
  { cx: 1054, cy: 21, r: 0.75, opacity: 0.8 },
  { cx: 1112, cy: 12, r: 0.55, opacity: 0.58 },
  { cx: 1170, cy: 25, r: 0.65, opacity: 0.72 },
  { cx: 1228, cy: 9, r: 0.8, opacity: 0.86 },
  { cx: 1286, cy: 20, r: 0.55, opacity: 0.6 },
  { cx: 1344, cy: 13, r: 0.7, opacity: 0.76 },
  { cx: 1402, cy: 24, r: 0.5, opacity: 0.54 },
  { cx: 1460, cy: 10, r: 0.75, opacity: 0.84 },
  { cx: 1518, cy: 22, r: 0.6, opacity: 0.64 },
  { cx: 1576, cy: 11, r: 0.7, opacity: 0.78 },
];

const GALAXY_SPARKLES: ReadonlyArray<{ readonly x: number; readonly y: number }> = [
  { x: 140, y: 16 },
  { x: 456, y: 15 },
  { x: 792, y: 17 },
  { x: 1142, y: 15 },
  { x: 1490, y: 16 },
];

export const GalaxyTopBanner = memo(function GalaxyTopBanner({
  isElectron,
}: {
  readonly isElectron: boolean;
}) {
  return (
    <div
      data-slot="saturn-galaxy-banner"
      className={cn(
        "relative z-40 flex h-[var(--saturn-banner-height)] w-full shrink-0 select-none items-center justify-center overflow-hidden border-b border-indigo-400/20 px-4 text-slate-100",
        isElectron && "drag-region",
      )}
      style={{
        background:
          "radial-gradient(ellipse 36% 140% at 22% 50%, rgba(99, 102, 241, 0.28), transparent 72%), radial-gradient(ellipse 32% 130% at 78% 50%, rgba(56, 189, 248, 0.22), transparent 70%), radial-gradient(ellipse 26% 120% at 50% 0%, rgba(168, 85, 247, 0.24), transparent 75%), linear-gradient(95deg, #060814 0%, #101533 36%, #1a1138 68%, #090d1f 100%)",
      }}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full"
        fill="none"
        preserveAspectRatio="xMidYMid slice"
        viewBox="0 0 1600 32"
        xmlns="http://www.w3.org/2000/svg"
      >
        <g fill="#E2E8F0">
          {GALAXY_STARS.map((star) => (
            <circle
              key={`${star.cx}-${star.cy}`}
              cx={star.cx}
              cy={star.cy}
              r={star.r}
              fillOpacity={star.opacity}
            />
          ))}
        </g>
        <g stroke="#BAE6FD" strokeLinecap="round" strokeOpacity="0.8" strokeWidth="0.75">
          {GALAXY_SPARKLES.map((sparkle) => (
            <g key={`${sparkle.x}-${sparkle.y}`}>
              <path d={`M${sparkle.x - 2.2} ${sparkle.y}H${sparkle.x + 2.2}`} />
              <path d={`M${sparkle.x} ${sparkle.y - 2.2}V${sparkle.y + 2.2}`} />
            </g>
          ))}
        </g>
      </svg>

      <div className="relative z-10 flex items-center gap-2">
        <img
          src="/saturn-icon.svg"
          alt=""
          aria-hidden="true"
          className="size-4 shrink-0 rounded-[4px] ring-1 ring-sky-300/35"
        />
        <span className="text-xs font-semibold tracking-[0.14em] text-slate-50 uppercase">
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product wordmark */}
          {"Saturn"}
        </span>
      </div>
    </div>
  );
});

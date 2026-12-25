/**
 * Saturn in braille dots: a stippled planet inside a tilted double ring. The ring passes in front of the planet
 * below its centre and behind it above, with a gap between them. At `progress` 0 the ring is nearly edge-on and
 * turned; it swings open and spins until it rests at `progress` 1.
 */

import { foregroundAnsi, type RgbColorValue, rgbColor, type TerminalColorMode } from "@earendil-works/pi-tui";

/** Lengths are in columns. A row is as high as two columns are wide. */
export interface LogoSize {
	columns: number;
	rows: number;
	/** Planet radius. */
	planet: number;
	/** Blank margin around the ring where it meets the planet. */
	gap: number;
	/** Radii of the ring parts relative to the planet: inner edge, dark division if any, outer edge. */
	ring: { inner: number; division?: readonly [number, number]; outer: number };
}

export interface LogoPalette {
	/** Whether dots are the bright parts, on a dark terminal, or the dark ones, on a light terminal. */
	dots: "light" | "ink";
	/** From shadow to light. */
	planet: readonly RgbColorValue[];
	ring: readonly RgbColorValue[];
}

export const LARGE_LOGO: LogoSize = {
	columns: 36,
	rows: 10,
	planet: 8.9,
	gap: 1.1,
	ring: { inner: 1.42, division: [1.66, 1.86], outer: 2.04 },
};
/** Too small for a division that stays visible. */
export const SMALL_LOGO: LogoSize = { columns: 20, rows: 5, planet: 4.7, gap: 0.8, ring: { inner: 1.5, outer: 2.1 } };

export const DARK_PALETTE: LogoPalette = {
	dots: "light",
	planet: [
		rgbColor(92, 62, 38),
		rgbColor(138, 94, 52),
		rgbColor(178, 128, 70),
		rgbColor(212, 164, 96),
		rgbColor(236, 200, 136),
		rgbColor(250, 230, 182),
	],
	ring: [
		rgbColor(58, 78, 100),
		rgbColor(92, 124, 152),
		rgbColor(138, 176, 202),
		rgbColor(190, 222, 238),
		rgbColor(232, 246, 252),
	],
};

export const LIGHT_PALETTE: LogoPalette = {
	dots: "ink",
	planet: [
		rgbColor(96, 58, 22),
		rgbColor(132, 84, 34),
		rgbColor(166, 112, 48),
		rgbColor(194, 140, 66),
		rgbColor(216, 166, 88),
		rgbColor(232, 190, 116),
	],
	ring: [
		rgbColor(34, 58, 84),
		rgbColor(52, 86, 118),
		rgbColor(76, 118, 152),
		rgbColor(104, 150, 184),
		rgbColor(136, 180, 210),
	],
};

/** Resting pose: rotation of the drawing and the sine of the angle the viewer sees the ring plane at. */
const REST_ROLL = -0.31;
const REST_TILT = 0.29;
/** Starting pose, before the ring swings open. */
const START_ROLL = 0.32;
const START_TILT = 0.16;
/** Turns the ring spins while it opens. */
const SPIN = 1.25;
/** Direction of the sunlight in view space (x right, y down, z towards the viewer), normalized. */
const SUN = normalize(-0.55, -0.45, 0.7);
/** Samples per dot in each direction. */
const SAMPLES = 3;
/** Size of a dot's square in columns: a cell holds 2 by 4 dots. */
const DOT = 0.5;
/** Bit of each dot in a braille character, by row and column. */
const DOT_BITS = [
	[0x01, 0x08],
	[0x02, 0x10],
	[0x04, 0x20],
	[0x40, 0x80],
] as const;
/** Ordered dither (Bayer 4x4): the dot at a position is drawn when the density there is above its threshold. */
const THRESHOLDS = [
	[0, 8, 2, 10],
	[12, 4, 14, 6],
	[3, 11, 1, 9],
	[15, 7, 13, 5],
].map((row) => row.map((value) => (value + 0.5) / 16));
const RESET = "\x1b[0m";

type Vector = readonly [number, number, number];

interface Pose {
	cosRoll: number;
	sinRoll: number;
	/** Sine and cosine of the angle between the line of sight and the ring plane. */
	tilt: number;
	cosTilt: number;
	/** Turns the ring still has to spin. */
	spin: number;
	/** The sun in the rolled frame (u along the ring's long axis, v across it, z towards the viewer). */
	sun: Vector;
}

interface Sample {
	part: "planet" | "ring";
	/** 0 is the darkest shade, 1 the lightest. */
	light: number;
}

interface Cell {
	char: string;
	/** The dots drawn in it. */
	samples: Sample[];
}

/** Draws the logo at `progress` (0 is the first frame, 1 the still one). Each line is `size.columns` wide. */
export function renderLogo(size: LogoSize, palette: LogoPalette, progress: number, mode: TerminalColorMode): string[] {
	return drawCells(size, palette.dots, poseAt(progress)).map((row) =>
		row
			.map(({ char, samples }) => {
				if (samples.length === 0) return char;
				return `${foregroundAnsi(averageColor(samples, palette), mode)}${char}${RESET}`;
			})
			.join(""),
	);
}

/** Draws the still logo in the default text colour. */
export function renderPlainLogo(size: LogoSize): string[] {
	return drawCells(size, "light", poseAt(1)).map((row) => row.map(({ char }) => char).join(""));
}

function drawCells(size: LogoSize, dots: LogoPalette["dots"], pose: Pose): Cell[][] {
	return Array.from({ length: size.rows }, (_, row) =>
		Array.from({ length: size.columns }, (_, column) => {
			let bits = 0;
			const samples: Sample[] = [];
			DOT_BITS.forEach((pair, j) => {
				pair.forEach((bit, i) => {
					const x = column + i * DOT - size.columns / 2;
					const y = 2 * row + j * DOT - size.rows;
					const sample = averageSample(x, y, size, pose);
					if (!sample) return;
					const threshold = THRESHOLDS[j]![(column * 2 + i) % 4]!;
					if (densityAt(x, y, sample, dots, size, pose) <= threshold) return;
					bits |= bit;
					samples.push(sample);
				});
			});
			return { char: bits === 0 ? " " : String.fromCodePoint(0x2800 + bits), samples };
		}),
	);
}

/** How many of the dots around a point are drawn, from 0 to 1. */
function densityAt(
	x: number,
	y: number,
	sample: Sample,
	dots: LogoPalette["dots"],
	size: LogoSize,
	pose: Pose,
): number {
	if (sample.part === "ring") return sample.light < 0.2 ? 0.3 : 1;
	const light = clamp((sample.light - 0.12) / 0.8);
	const density = dots === "ink" ? 0.9 - 0.62 * light : 0.08 + 0.8 * light ** 1.5;
	// A fuller edge at the sides keeps the disc round.
	const isEdge = !sampleAt(x - 0.3, y + 0.25, size, pose) || !sampleAt(x + 0.8, y + 0.25, size, pose);
	if (!isEdge) return density;
	return Math.max(density, dots === "ink" || light > 0.25 ? 0.95 : 0.5);
}

function averageColor(samples: Sample[], palette: LogoPalette): RgbColorValue {
	const sum = [0, 0, 0];
	for (const { part, light } of samples) {
		const shades = palette[part];
		// Dots alone look darker than a filled area, so the planet starts at a lighter shade.
		const level = part === "ring" ? light : light * 0.8 + 0.2;
		const { r, g, b } = shades[Math.min(shades.length - 1, Math.floor(clamp(level) * shades.length))]!;
		sum[0]! += r;
		sum[1]! += g;
		sum[2]! += b;
	}
	const [r, g, b] = sum.map((value) => Math.round(value / samples.length));
	return rgbColor(r!, g!, b!);
}

function poseAt(progress: number): Pose {
	// Ease out: fast at the start, settling slowly into the rest pose.
	const rest = 1 - (1 - progress) ** 3;
	const roll = START_ROLL + (REST_ROLL - START_ROLL) * rest;
	const tilt = START_TILT + (REST_TILT - START_TILT) * rest;
	const cosRoll = Math.cos(roll);
	const sinRoll = Math.sin(roll);
	const cosTilt = Math.sqrt(1 - tilt * tilt);
	const [x, y, z] = SUN;
	// The sun turned with the drawing, so the light stays put while the ring rolls.
	const u = x * cosRoll + y * sinRoll;
	const v = y * cosRoll - x * sinRoll;
	return { cosRoll, sinRoll, tilt, cosTilt, spin: SPIN * (1 - rest), sun: [u, v, z] };
}

/** What the square of one dot shows, or undefined where most of it is background. */
function averageSample(x: number, y: number, size: LogoSize, pose: Pose): Sample | undefined {
	const light = { planet: 0, ring: 0 };
	const count = { planet: 0, ring: 0 };
	for (let i = 0; i < SAMPLES * SAMPLES; i++) {
		const dx = (((i % SAMPLES) + 0.5) / SAMPLES) * DOT;
		const dy = ((Math.floor(i / SAMPLES) + 0.5) / SAMPLES) * DOT;
		const sample = sampleAt(x + dx, y + dy, size, pose);
		if (!sample) continue;
		light[sample.part] += sample.light;
		count[sample.part]++;
	}
	if (count.planet + count.ring < (SAMPLES * SAMPLES) / 2) return undefined;
	const part = count.ring >= count.planet ? "ring" : "planet";
	return { part, light: light[part] / count[part] };
}

/** What a point shows, in columns from the centre of the planet. */
function sampleAt(x: number, y: number, size: LogoSize, pose: Pose): Sample | undefined {
	const [u, v] = toRolled(x, y, size, pose);
	const distance = Math.hypot(u, v);
	// Positive v is the half of the ring nearer the viewer.
	if (isOnRing(u, v, size, pose) && (v > 0 || distance > 1 + size.gap / size.planet)) {
		return { part: "ring", light: ringLight(u, v, size, pose) };
	}
	if (distance > 1 || isNearFrontRing(x, y, size, pose)) return undefined;
	return { part: "planet", light: planetLight(u, v, size, pose) };
}

/** Turns a point into the ring's axes and planet radii. */
function toRolled(x: number, y: number, size: LogoSize, pose: Pose): [number, number] {
	return [(x * pose.cosRoll + y * pose.sinRoll) / size.planet, (y * pose.cosRoll - x * pose.sinRoll) / size.planet];
}

function isOnRing(u: number, v: number, size: LogoSize, pose: Pose): boolean {
	return isRingRadius(Math.hypot(u, v / pose.tilt), size);
}

function isRingRadius(radius: number, { ring }: LogoSize): boolean {
	if (radius < ring.inner || radius > ring.outer) return false;
	return !ring.division || radius <= ring.division[0] || radius >= ring.division[1];
}

function isNearFrontRing(x: number, y: number, size: LogoSize, pose: Pose): boolean {
	const { gap } = size;
	const around = [
		[x, y - gap],
		[x, y + gap],
		[x - gap, y],
		[x + gap, y],
	] as const;
	return around.some(([nearX, nearY]) => {
		const [u, v] = toRolled(nearX, nearY, size, pose);
		return v > 0 && isOnRing(u, v, size, pose);
	});
}

function ringLight(u: number, v: number, { ring }: LogoSize, pose: Pose): number {
	const across = v / pose.tilt;
	if (isInPlanetShadow([u, v, across * pose.cosTilt], pose.sun)) return 0.12;
	const position = (Math.hypot(u, across) - ring.inner) / (ring.outer - ring.inner);
	const base = position < 0.22 ? 0.45 : position < 0.66 ? 0.95 : 0.65;
	// Clumps along the ring show it turning and fade out as it comes to rest.
	const angle = Math.atan2(across, u) - pose.spin * 2 * Math.PI;
	return Math.max(0.2, base + 0.3 * (pose.spin / SPIN) * Math.cos(angle * 3));
}

/** Whether the ray from a point to the sun hits the planet. */
function isInPlanetShadow(point: Vector, sun: Vector): boolean {
	const along = dot(point, sun);
	return along < 0 && along * along > dot(point, point) - 1;
}

function planetLight(u: number, v: number, size: LogoSize, pose: Pose): number {
	const z = Math.sqrt(Math.max(0, 1 - u * u - v * v));
	const diffuse = Math.max(0, dot([u, v, z], pose.sun));
	// Height along the planet's axis, which stands upright on the ring plane.
	const latitude = -v * pose.cosTilt + z * pose.tilt;
	const light = 0.16 + 0.78 * diffuse + 0.11 * Math.cos(latitude * 9.5);
	return isInRingShadow([u, v, z], latitude, size, pose) ? light * 0.55 : light;
}

/** Whether the ray from a point of the planet, `latitude` above the ring plane, passes through the ring. */
function isInRingShadow(point: Vector, latitude: number, size: LogoSize, pose: Pose): boolean {
	const { sun } = pose;
	const climb = -sun[1] * pose.cosTilt + sun[2] * pose.tilt;
	const steps = -latitude / climb;
	if (!(steps > 0)) return false;
	return isRingRadius(
		Math.hypot(point[0] + steps * sun[0], point[1] + steps * sun[1], point[2] + steps * sun[2]),
		size,
	);
}

function dot(a: Vector, b: Vector): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function clamp(value: number): number {
	return Math.max(0, Math.min(1, value));
}

function normalize(x: number, y: number, z: number): [number, number, number] {
	const length = Math.hypot(x, y, z);
	return [x / length, y / length, z / length];
}

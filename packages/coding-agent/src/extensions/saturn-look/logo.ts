/**
 * Saturn in half blocks: a banded planet inside a tilted ring with a gap between them. The ring passes in front
 * of the planet below its centre and behind it above. At `progress` 0 the ring is nearly edge-on and turned; it
 * swings open and spins until it rests at `progress` 1.
 */

import { backgroundAnsi, type Color, foregroundAnsi, rgbColor, type TerminalColorMode } from "@earendil-works/pi-tui";

export interface LogoSize {
	columns: number;
	rows: number;
	/** Planet radius in pixels. A pixel is one column wide and half a row high, which is about square. */
	planet: number;
}

export interface LogoPalette {
	/** From shadow to light. */
	planet: readonly Color[];
	ring: readonly Color[];
}

export const LARGE_LOGO: LogoSize = { columns: 32, rows: 7, planet: 7 };
export const SMALL_LOGO: LogoSize = { columns: 20, rows: 4, planet: 4 };

export const DARK_PALETTE: LogoPalette = {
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

/** Radii of the ring parts relative to the planet: inner edge, the dark division and the outer edge. */
const RING_INNER = 1.35;
const DIVISION_INNER = 1.86;
const DIVISION_OUTER = 1.98;
const RING_OUTER = 2.2;
/** Resting pose: rotation of the drawing and the sine of the angle the viewer sees the ring plane at. */
const REST_ROLL = -0.25;
const REST_TILT = 0.2;
/** Starting pose, before the ring swings open. */
const START_ROLL = 0.32;
const START_TILT = 0.14;
/** Turns the ring spins while it opens. */
const SPIN = 1.25;
/** Direction of the sunlight in view space (x right, y down, z towards the viewer), normalized. */
const SUN = normalize(-0.45, -0.4, 0.8);
/** Samples per pixel in each direction. */
const SAMPLES = 4;
const RESET = "\x1b[0m";

interface Pose {
	cosRoll: number;
	sinRoll: number;
	/** Sine and cosine of the angle between the line of sight and the ring plane. */
	tilt: number;
	cosTilt: number;
	/** Turns the ring still has to spin. */
	spin: number;
	/** The sun in the rolled frame (u along the ring's long axis, v across it, z towards the viewer). */
	sun: readonly [number, number, number];
}

type Part = "planet" | "ring";

interface Sample {
	part: Part;
	/** 0 is the darkest shade, 1 the lightest. */
	light: number;
}

/** Draws the logo at `progress` (0 is the first frame, 1 the still one). Each line is `size.columns` wide. */
export function renderLogo(size: LogoSize, palette: LogoPalette, progress: number, mode: TerminalColorMode): string[] {
	const pose = poseAt(progress);
	const color = (column: number, line: number): Color | undefined => {
		const pixel = pixelAt(column, line, size, pose);
		if (!pixel) return undefined;
		const shades = palette[pixel.part];
		return shades[Math.max(0, Math.min(shades.length - 1, Math.floor(pixel.light * shades.length)))];
	};
	const lines: string[] = [];
	for (let row = 0; row < size.rows; row++) {
		let line = "";
		for (let column = 0; column < size.columns; column++) {
			const top = color(column, row * 2);
			const bottom = color(column, row * 2 + 1);
			if (top && bottom) line += `${foregroundAnsi(top, mode)}${backgroundAnsi(bottom, mode)}▀${RESET}`;
			else if (top) line += `${foregroundAnsi(top, mode)}▀${RESET}`;
			else if (bottom) line += `${foregroundAnsi(bottom, mode)}▄${RESET}`;
			else line += " ";
		}
		lines.push(line);
	}
	return lines;
}

/** Draws the still logo in the default text colour. A blank outline sets the planet apart from the ring. */
export function renderPlainLogo(size: LogoSize): string[] {
	const pose = poseAt(1);
	const partAt = (column: number, line: number): Part | undefined => pixelAt(column, line, size, pose)?.part;
	const isLit = (column: number, line: number): boolean => {
		const part = partAt(column, line);
		if (part !== "planet") return part === "ring";
		const neighbours = [
			partAt(column - 1, line),
			partAt(column + 1, line),
			partAt(column, line - 1),
			partAt(column, line + 1),
		];
		return !neighbours.includes("ring");
	};
	const lines: string[] = [];
	for (let row = 0; row < size.rows; row++) {
		let line = "";
		for (let column = 0; column < size.columns; column++) {
			const top = isLit(column, row * 2);
			const bottom = isLit(column, row * 2 + 1);
			line += top ? (bottom ? "█" : "▀") : bottom ? "▄" : " ";
		}
		lines.push(line);
	}
	return lines;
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

/** The pixel at a grid position, or undefined where the terminal background shows. */
function pixelAt(column: number, line: number, size: LogoSize, pose: Pose): Sample | undefined {
	const light = { planet: 0, ring: 0 };
	const count = { planet: 0, ring: 0 };
	for (let i = 0; i < SAMPLES * SAMPLES; i++) {
		const x = column + ((i % SAMPLES) + 0.5) / SAMPLES - size.columns / 2;
		const y = line + (Math.floor(i / SAMPLES) + 0.5) / SAMPLES - size.rows;
		const sample = sampleAt(x / size.planet, y / size.planet, pose);
		if (!sample) continue;
		light[sample.part] += sample.light;
		count[sample.part]++;
	}
	if (count.planet + count.ring < (SAMPLES * SAMPLES) / 2) return undefined;
	const part = count.ring >= count.planet ? "ring" : "planet";
	return { part, light: light[part] / count[part] };
}

/** What a point shows, in planet radii from the centre of the planet. */
function sampleAt(x: number, y: number, pose: Pose): Sample | undefined {
	const u = x * pose.cosRoll + y * pose.sinRoll;
	const v = y * pose.cosRoll - x * pose.sinRoll;
	// The ring point behind this screen point; positive `across` is the half nearer the viewer.
	const across = v / pose.tilt;
	const radius = Math.hypot(u, across);
	const onRing = radius >= RING_INNER && radius <= RING_OUTER;
	const onPlanet = u * u + v * v <= 1;
	if (onRing && (v > 0 || !onPlanet)) return { part: "ring", light: ringLight(u, across, radius, pose) };
	if (onPlanet) return { part: "planet", light: planetLight(u, v, pose) };
	return undefined;
}

function ringLight(u: number, across: number, radius: number, pose: Pose): number {
	if (radius >= DIVISION_INNER && radius <= DIVISION_OUTER) return 0.05;
	// The inner ring is fainter than the broad middle one.
	const base = radius < 1.55 ? 0.42 : radius < DIVISION_INNER ? 0.86 : 0.66;
	// Clumps along the ring show it turning and fade out as it comes to rest.
	const angle = Math.atan2(across, u) - pose.spin * 2 * Math.PI;
	const clumps = 0.25 * (pose.spin / SPIN) * Math.cos(angle * 3);
	return base + clumps;
}

function planetLight(u: number, v: number, pose: Pose): number {
	const z = Math.sqrt(Math.max(0, 1 - u * u - v * v));
	const [su, sv, sz] = pose.sun;
	const diffuse = Math.max(0, u * su + v * sv + z * sz);
	// Height along the planet's axis, which stands upright on the ring plane.
	const latitude = -v * pose.cosTilt + z * pose.tilt;
	const bands = 0.2 * Math.cos(latitude * 7.5) + (Math.abs(latitude) > 0.75 ? -0.06 : 0);
	return 0.3 + 0.58 * diffuse + bands;
}

function normalize(x: number, y: number, z: number): [number, number, number] {
	const length = Math.hypot(x, y, z);
	return [x / length, y / length, z / length];
}

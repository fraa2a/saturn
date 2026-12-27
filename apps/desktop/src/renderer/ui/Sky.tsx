/**
 * The composer is the planet, and a ring of ice goes round it. In a new conversation the ring shows whole. Later only
 * the half behind the planet is left above it: its lit part is the share of the context window in use, with a break
 * where the free part begins. The ice drifts at rest and runs while the agent works.
 */

import { useEffect, useRef } from "react";

/** Relative radii of the ring's two bands, with the dark gap between them. */
const BANDS = [
	[0.8, 0.915],
	[0.945, 1],
] as const;
const STARS = 46;
/** Half of the break between used and free, in radians. */
const BREAK = 0.035;
const DRIFT = 0.012;
const RUN = 0.22;
const ICE = "140, 207, 248";
const SNOW = "255, 255, 255";

interface Ring {
	isWhole: boolean;
	centreX: number;
	centreY: number;
	radiusX: number;
	radiusY: number;
	/** In radians. */
	tilt: number;
	ice: number;
}

/** The arc above the composer: how high it rises at its middle, and how far below the edge its centre lies. */
const RISE = 32;
const DEPTH = 28;

function placeRing(isWhole: boolean, width: number, height: number): Ring {
	if (isWhole) {
		return {
			isWhole,
			centreX: width / 2,
			centreY: height / 2,
			radiusX: width * 0.485,
			radiusY: Math.min(height * 0.37, width * 0.3),
			tilt: -0.1,
			ice: Math.round(width * 9),
		};
	}
	return {
		isWhole,
		centreX: width / 2,
		centreY: height + DEPTH,
		radiusX: width / 2,
		radiusY: RISE + DEPTH,
		tilt: 0,
		ice: Math.round(width * 6),
	};
}

interface Particle {
	angle: number;
	radius: number;
	size: number;
	light: number;
	/** Inner ice goes round faster. */
	pace: number;
	white: boolean;
}

interface Star {
	x: number;
	y: number;
	size: number;
	phase: number;
}

interface SkyProps {
	isWorking: boolean;
	/** The whole ring, for a new conversation. */
	isWhole: boolean;
	filled: number;
}

export function Sky({ isWorking, isWhole, filled }: SkyProps) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const target = useRef({ isWorking, filled });
	target.current = { isWorking, filled };

	useEffect(() => {
		const element = canvas.current!;
		const context = element.getContext("2d")!;
		const isStill = matchMedia("(prefers-reduced-motion: reduce)");
		const random = createRandom(7);
		const stars = Array.from({ length: STARS }, (): Star => {
			// Fewer stars close to the ring.
			const y = random() ** 1.4;
			return { x: random(), y, size: random() > 0.86 ? 2 : 1, phase: random() * Math.PI * 2 };
		});
		let particles: Particle[] = [];
		let width = 0;
		let height = 0;
		let ring = placeRing(isWhole, 0, 0);
		let frame = 0;
		let last = 0;
		let speed = DRIFT;
		let lit = target.current.filled;

		const draw = (time: number) => {
			// Two frames in three are enough for a drift.
			const elapsed = Math.min(100, time - last);
			if (elapsed < 30 && last !== 0) {
				frame = requestAnimationFrame(draw);
				return;
			}
			last = time;
			speed += ((target.current.isWorking ? RUN : DRIFT) - speed) * 0.04;
			lit += (target.current.filled - lit) * 0.08;
			context.clearRect(0, 0, width, height);
			drawStars(context, stars, width, isWhole ? height : height - RISE - 14, isStill.matches ? 0 : time);
			for (const particle of particles) {
				particle.angle = (particle.angle + (speed * particle.pace * elapsed) / 1000) % (Math.PI * 2);
			}
			drawRing(context, particles, ring, lit);
			if (!isStill.matches) frame = requestAnimationFrame(draw);
		};

		const observer = new ResizeObserver(([entry]) => {
			const scale = window.devicePixelRatio;
			({ width, height } = entry!.contentRect);
			element.width = Math.round(width * scale);
			element.height = Math.round(height * scale);
			context.setTransform(scale, 0, 0, scale, 0, 0);
			ring = placeRing(isWhole, width, height);
			particles = createIce(ring.ice, random);
			cancelAnimationFrame(frame);
			last = 0;
			lit = target.current.filled;
			draw(performance.now());
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [isWhole]);

	return <canvas ref={canvas} className="sky" data-whole={isWhole} />;
}

function createIce(count: number, random: () => number): Particle[] {
	return Array.from({ length: count }, () => {
		const [inner, outer] = BANDS[random() < 0.6 ? 0 : 1];
		const radius = inner + (outer - inner) * random();
		return {
			angle: random() * Math.PI * 2,
			radius,
			size: random() > 0.85 ? 2 : 1.2,
			light: 0.35 + 0.65 * random(),
			pace: (1 / radius) ** 1.5,
			white: random() > 0.8,
		};
	});
}

function drawStars(
	context: CanvasRenderingContext2D,
	stars: Star[],
	width: number,
	height: number,
	time: number,
): void {
	for (const { x, y, size, phase } of stars) {
		const twinkle = 0.55 + 0.45 * Math.sin(time / 1400 + phase);
		context.fillStyle = `rgba(255, 255, 255, ${(0.18 + 0.5 * twinkle) * (size > 1 ? 1 : 0.7)})`;
		context.fillRect(Math.round(x * width), Math.round(y * height), size, size);
	}
}

function drawRing(context: CanvasRenderingContext2D, particles: Particle[], ring: Ring, filled: number): void {
	const { isWhole, centreX, centreY, radiusX, radiusY } = ring;
	const cos = Math.cos(ring.tilt);
	const sin = Math.sin(ring.tilt);
	const boundary = Math.PI * (1 + filled);
	for (const { angle, radius, size, light, white } of particles) {
		if (!isWhole && (angle < Math.PI || Math.abs(angle - boundary) < BREAK)) continue;
		const alongX = Math.cos(angle) * radius * radiusX;
		const alongY = Math.sin(angle) * radius * radiusY;
		// The ends of the arc fade where the ring turns towards the viewer. The far half of a whole ring is dimmer.
		const shade = isWhole
			? 0.72 + 0.28 * Math.sin(angle)
			: Math.min(1, Math.sin(angle - Math.PI) * 2.4) * (angle < boundary ? 1 : 0.34);
		context.fillStyle = `rgba(${white ? SNOW : ICE}, ${light * shade})`;
		context.fillRect(centreX + alongX * cos - alongY * sin, centreY + alongX * sin + alongY * cos, size, size);
	}
}

/** The same sky in every conversation. */
function createRandom(seed: number): () => number {
	let state = seed;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

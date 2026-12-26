/**
 * The sky above the composer. The composer is the planet and a ring of ice passes behind it: its lit part is the share
 * of the context window in use, with a break where the free part begins. The ice drifts at rest and runs while the
 * agent works.
 */

import { useEffect, useRef } from "react";

const HEIGHT = 96;
/** The ring's height above the composer at its middle. */
const RISE = 30;
/** The ring's centre lies this far below the composer's upper edge. */
const DEPTH = 26;
/** Relative radii of the ring's two bands, with the dark gap between them. */
const BANDS = [
	[0.84, 0.92],
	[0.945, 1],
] as const;
const ICE_PER_PIXEL = 3.2;
const STARS = 46;
/** Half of the break between used and free, in radians. */
const BREAK = 0.035;
const DRIFT = 0.012;
const RUN = 0.22;
const ICE = "140, 207, 248";
const SNOW = "255, 255, 255";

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

export function Sky({ isWorking, filled }: { isWorking: boolean; filled: number }) {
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
			context.clearRect(0, 0, width, HEIGHT);
			drawStars(context, stars, width, isStill.matches ? 0 : time);
			for (const particle of particles) {
				particle.angle = (particle.angle + (speed * particle.pace * elapsed) / 1000) % (Math.PI * 2);
			}
			drawRing(context, particles, width, lit);
			if (!isStill.matches) frame = requestAnimationFrame(draw);
		};

		const observer = new ResizeObserver(([entry]) => {
			const scale = window.devicePixelRatio;
			width = entry!.contentRect.width;
			element.width = Math.round(width * scale);
			element.height = Math.round(HEIGHT * scale);
			context.setTransform(scale, 0, 0, scale, 0, 0);
			particles = createIce(Math.round(width * ICE_PER_PIXEL), random);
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
	}, []);

	return <canvas ref={canvas} className="sky" style={{ height: HEIGHT }} />;
}

function createIce(count: number, random: () => number): Particle[] {
	return Array.from({ length: count }, () => {
		const [inner, outer] = BANDS[random() < 0.6 ? 0 : 1];
		const radius = inner + (outer - inner) * random();
		return {
			// Only the half behind the planet shows, but ice goes all the way round.
			angle: random() * Math.PI * 2,
			radius,
			size: random() > 0.85 ? 2 : 1.3,
			light: 0.35 + 0.65 * random(),
			pace: (1 / radius) ** 1.5,
			white: random() > 0.8,
		};
	});
}

function drawStars(context: CanvasRenderingContext2D, stars: Star[], width: number, time: number): void {
	for (const { x, y, size, phase } of stars) {
		const twinkle = 0.55 + 0.45 * Math.sin(time / 1400 + phase);
		context.fillStyle = `rgba(255, 255, 255, ${(0.18 + 0.5 * twinkle) * (size > 1 ? 1 : 0.7)})`;
		context.fillRect(Math.round(x * width), Math.round(y * (HEIGHT - RISE - 14)), size, size);
	}
}

function drawRing(context: CanvasRenderingContext2D, particles: Particle[], width: number, filled: number): void {
	const centre = width / 2;
	const radiusX = width / 2;
	const radiusY = RISE + DEPTH;
	// The composer covers the ring below its edge, except at the two ends.
	const boundary = Math.PI * (1 + filled);
	for (const { angle, radius, size, light, white } of particles) {
		if (angle < Math.PI || Math.abs(angle - boundary) < BREAK) continue;
		const x = centre + Math.cos(angle) * radius * radiusX;
		const y = HEIGHT + DEPTH + Math.sin(angle) * radius * radiusY;
		if (y > HEIGHT) continue;
		const isUsed = angle < boundary;
		// The ends fade where the ring turns towards the viewer.
		const side = Math.min(1, Math.sin(angle - Math.PI) * 2.4);
		const alpha = light * side * (isUsed ? 1 : 0.42);
		context.fillStyle = `rgba(${white ? SNOW : ICE}, ${alpha})`;
		context.fillRect(x, y, size, size);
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

import { motion, useReducedMotion } from "framer-motion";

const INK = "#1C1B19";
const TEAL = "#0F766E";
const AMBER = "#B45309";

/**
 * A night passing in a few strokes: the moon sets on the left, the sun rises on the right, over one horizon line.
 * Drawn once. With reduced motion the finished drawing is shown.
 */
export function HeroArt() {
  const reduce = useReducedMotion() === true;
  const draw = (delay: number, duration = 1.4) =>
    reduce
      ? { initial: false as const }
      : {
          initial: { pathLength: 0, opacity: 0 },
          animate: { pathLength: 1, opacity: 1 },
          transition: { pathLength: { delay, duration, ease: "easeInOut" as const }, opacity: { delay, duration: 0.2 } },
        };
  const move = (delay: number, from: number) =>
    reduce
      ? { initial: false as const }
      : { initial: { y: from }, animate: { y: 0 }, transition: { delay, duration: 2.2, ease: [0.22, 1, 0.36, 1] as const } };

  return (
    <svg viewBox="0 0 360 200" role="img" aria-labelledby="hero-art-title" className="h-auto w-full max-w-md">
      <title id="hero-art-title">A moon setting and a sun rising over one horizon line</title>
      <defs>
        <clipPath id="above-horizon">
          <rect x="0" y="0" width="360" height="150" />
        </clipPath>
      </defs>
      <g clipPath="url(#above-horizon)">
        <motion.g {...move(0.2, -46)}>
          {/* The moon: a crescent, sinking from higher up to sit half under the horizon. */}
          <motion.path
            d="M96 112 a34 34 0 1 0 30 50 a27 27 0 1 1 -30 -50 Z"
            fill="none"
            stroke={INK}
            strokeWidth="1.6"
            strokeLinejoin="round"
            {...draw(0.1)}
          />
        </motion.g>
        <motion.g {...move(1.2, 52)}>
          <motion.circle cx="262" cy="150" r="30" fill="none" stroke={AMBER} strokeWidth="1.6" {...draw(1.3)} />
          {[-60, -30, 0, 30, 60].map((angle, i) => {
            const rad = ((angle - 90) * Math.PI) / 180;
            const x1 = 262 + Math.cos(rad) * 40;
            const y1 = 150 + Math.sin(rad) * 40;
            const x2 = 262 + Math.cos(rad) * 54;
            const y2 = 150 + Math.sin(rad) * 54;
            return (
              <motion.path
                key={angle}
                d={`M${x1.toFixed(1)} ${y1.toFixed(1)} L${x2.toFixed(1)} ${y2.toFixed(1)}`}
                stroke={AMBER}
                strokeWidth="1.6"
                strokeLinecap="round"
                {...draw(2 + i * 0.08, 0.5)}
              />
            );
          })}
        </motion.g>
      </g>
      <motion.path d="M8 150 L352 150" stroke={INK} strokeWidth="1.2" {...draw(0, 1.1)} />
      <motion.path d="M40 166 L150 166 M200 166 L320 166" stroke={TEAL} strokeWidth="1" strokeDasharray="2 6" {...draw(0.6, 1)} />
    </svg>
  );
}

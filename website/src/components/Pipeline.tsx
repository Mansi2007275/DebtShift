import { LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { useEffect, useId, useState } from "react";
import { STAGES, stageIndex } from "../lib/pipeline";
import type { Stage } from "../lib/types";

interface PipelineProps {
  /** The stage the crew is in now, from GET /api/status. null: nothing is running, so nothing is lit. */
  active?: Stage | null;
  /** On the home page the dot walks the line to show the order. It is not run data and lights no stage. */
  demo?: boolean;
  /** A short note under the active stage, such as the current step. */
  activeNote?: string | null;
}

const DEMO_STEP_MS = 1_800;

/** Scout -> Fixer (Tirion) -> Babysitter -> Reporter. A dot travels from stage to stage. */
export function Pipeline({ active = null, demo = false, activeNote = null }: PipelineProps) {
  const reduce = useReducedMotion() === true;
  const groupId = useId();
  const current = stageIndex(active);
  const [demoIndex, setDemoIndex] = useState(0);

  useEffect(() => {
    if (!demo || reduce) return undefined;
    const timer = setInterval(() => setDemoIndex((i) => (i + 1) % STAGES.length), DEMO_STEP_MS);
    return () => clearInterval(timer);
  }, [demo, reduce]);

  let dotAt = -1;
  if (demo) dotAt = reduce ? -1 : demoIndex;
  else dotAt = current;

  return (
    <LayoutGroup id={groupId}>
      <ol className="relative grid gap-8 md:grid-cols-4 md:gap-6">
        <span
          aria-hidden="true"
          className="absolute bottom-2 left-[7px] top-2 w-px bg-rule-strong md:bottom-auto md:left-0 md:right-0 md:top-[7px] md:h-px md:w-auto"
        />
        {STAGES.map((stage, i) => {
          const isActive = !demo && i === current;
          return (
            <li key={stage.id} className="relative pl-9 md:pl-0 md:pt-9" aria-current={isActive ? "step" : undefined}>
              <span
                aria-hidden="true"
                className={`absolute left-0 top-0 h-[15px] w-[15px] rounded-full border ${
                  isActive ? "border-teal bg-teal-soft" : "border-rule-strong bg-paper"
                }`}
              >
                {dotAt === i && (
                  <motion.span
                    layoutId="pipeline-dot"
                    className="absolute left-[2px] top-[2px] h-[9px] w-[9px] rounded-full bg-teal"
                    transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 120, damping: 20 }}
                  />
                )}
              </span>
              <p className="kicker">
                {String(i + 1).padStart(2, "0")} · {stage.role}
              </p>
              <h3 className={`mt-1 font-serif text-2xl ${isActive ? "text-teal" : "text-ink"}`}>
                {stage.name}
                {stage.id === "fixer" && <span className="font-sans text-sm text-muted"> (Tirion)</span>}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-muted">{stage.line}</p>
              {isActive && activeNote !== null && <p className="mt-2 font-mono text-xs text-teal">{activeNote}</p>}
            </li>
          );
        })}
      </ol>
    </LayoutGroup>
  );
}

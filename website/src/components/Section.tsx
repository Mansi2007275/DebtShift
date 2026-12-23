import type { ReactNode } from "react";
import { Reveal } from "./Motion";

interface SectionProps {
  id?: string;
  kicker: string;
  title: string;
  intro?: ReactNode;
  children: ReactNode;
  aside?: ReactNode;
}

/** A newspaper-style section: kicker, serif headline over a rule, then the body. Fades up once on scroll. */
export function Section({ id, kicker, title, intro, children, aside }: SectionProps) {
  const headingId = id === undefined ? undefined : `${id}-title`;
  return (
    <section id={id} aria-labelledby={headingId} className="mt-20 md:mt-28">
      <Reveal>
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-3">
          <div>
            <p className="kicker">{kicker}</p>
            <h2 id={headingId} className="mt-1 font-serif text-3xl leading-tight md:text-4xl">
              {title}
            </h2>
          </div>
          {aside}
        </div>
        {intro !== undefined && <div className="mt-4 max-w-2xl text-base leading-relaxed text-muted">{intro}</div>}
        <div className="mt-8">{children}</div>
      </Reveal>
    </section>
  );
}

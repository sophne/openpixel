// Pieces the home page's agent row and the agent landing pages (/agents, /agents/[slug]) share.
import Image from "next/image";
import Link from "next/link";
import AiIcon from "@/components/AiIcon";
import CopyButton from "@/components/CopyButton";
import Sprite from "@/components/Sprite";
import { AGENT_PAGES, agentHref, type AgentPage, type Step } from "@/lib/agent-pages";
import { featureArt } from "@/lib/feature-art";

/** An agent's dark Dock tile, with its mark drawn on top when it has no Mac app. */
export function AgentIcon({ icon, className }: { icon: AgentPage["icon"]; className?: string }) {
  return (
    <span className={`agent-icon${className ? ` ${className}` : ""}`}>
      <Image src={icon.src} alt="" width={128} height={128} unoptimized />
      {icon.mark ? (
        <Image
          className={`agent-mark${icon.markClass ? ` ${icon.markClass}` : ""}`}
          src={icon.mark}
          alt=""
          width={64}
          height={64}
          unoptimized
        />
      ) : null}
      {icon.sparkle ? <AiIcon /> : null}
    </span>
  );
}

/**
 * The row of agent cards, each a link to that agent's page. The page being read is marked rather than linked
 * again, so the row also says where you are.
 */
export function AgentGrid({ current }: { current?: string }) {
  // "Any agent" (the overview) closes the row, as on the home page.
  const list = [...AGENT_PAGES.filter((a) => a.slug), ...AGENT_PAGES.filter((a) => !a.slug)];
  return (
    <ul className="agent-grid">
      {list.map((a) => (
        <li key={a.name}>
          <Link
            className="agent-card"
            href={agentHref(a)}
            aria-current={current === a.slug ? "page" : undefined}
            aria-label={a.slug ? `Pixel art with ${a.name}` : "Pixel art with any agent"}
          >
            <AgentIcon icon={a.icon} />
            <span>{a.name}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** Setup steps, numbered, each with the command or settings to copy. */
export function AgentSteps({ steps }: { steps: Step[] }) {
  return (
    <ol className="ag-steps">
      {steps.map((s, i) => (
        <li key={i}>
          <span className="ag-step-n" aria-hidden="true">
            {i + 1}
          </span>
          <div className="ag-step-body">
            <p>{s.text}</p>
            {s.link ? (
              <a className="cmp-btn primary ag-step-link" href={s.link.href}>
                {s.link.label}
              </a>
            ) : null}
            {s.code ? (
              <div className={`ag-code${s.file ? " file" : ""}`}>
                {s.file ? null : (
                  <span className="ag-code-prompt" aria-hidden="true">
                    $
                  </span>
                )}
                <pre>
                  <code>{s.code}</code>
                </pre>
                <CopyButton text={s.code} />
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Things to ask, each with a sprite of the kind of thing it makes, ready to copy into the agent. */
export function AgentPrompts({ prompts }: { prompts: AgentPage["prompts"] }) {
  return (
    <ul className="trio ag-prompts">
      {prompts.map((p) => (
        <li key={p.text} className="card">
          <div className="card-art">
            <Sprite art={featureArt[p.art]} scale={4} label="" />
          </div>
          <p className="ag-prompt">“{p.text}”</p>
          <CopyButton text={`Use OpenPixel: ${p.text}.`} label="Copy prompt" />
        </li>
      ))}
    </ul>
  );
}

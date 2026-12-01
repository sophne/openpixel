// One agent's landing page (/agents/[slug]), or the overview for any agent (/agents): laid out like the home page,
// with the agent's setup, prompts to try and the other agents.
import Image from "next/image";
import { AgentGrid, AgentIcon, AgentPrompts, AgentSteps } from "@/components/AgentBits";
import AppWindow from "@/components/AppWindow";
import DownloadButton, { DownloadNote } from "@/components/DownloadButton";
import JsonLd from "@/components/JsonLd";
import { Footer, Header, Headline } from "@/components/Chrome";
import { Closing, FaqSection } from "@/components/CompareBits";
import { agentHref, type AgentPage } from "@/lib/agent-pages";
import { articleFaqJsonLd, breadcrumbJsonLd } from "@/lib/seo";
import editor3dShot from "../../public/editor-3d.png";

export default function AgentLanding({ a }: { a: AgentPage }) {
  const path = agentHref(a);
  const any = !a.slug;
  const who = any ? "your agent" : a.name;
  const place = `agent-${a.slug || "any"}`;

  return (
    <>
      <Header />
      <JsonLd
        data={breadcrumbJsonLd(
          any
            ? [["AI agents", "/agents"]]
            : [
                ["AI agents", "/agents"],
                [a.name, path],
              ],
        )}
      />
      <JsonLd data={articleFaqJsonLd({ path, name: `${a.lead} ${a.rest}`, faq: a.faq })} />
      <main className="cmp cmp-page">
        <section className="wrap cmp-hero detail">
          {/* The agent and OpenPixel, side by side: what this page puts together. */}
          <div className="ag-pair" aria-hidden="true">
            <AgentIcon icon={a.icon} className="large" />
            <span className="ag-plus">+</span>
            <Image className="ag-us" src="/dock/openpixel.png" alt="" width={128} height={128} priority unoptimized />
          </div>
          <h1 className="cmp-vs">
            {a.lead}
            <br />
            <span>{a.rest}</span>
          </h1>
          <p className="cmp-intro">{a.intro}</p>
          <div className="cmp-buttons">
            <DownloadButton place={place} className="cmp-btn primary" />
            <a className="cmp-btn" href="#connect">
              Connect {who}
            </a>
          </div>
          <DownloadNote className="cmp-note" free />
        </section>

        <div className="wrap cmp-hero-shot">
          <AppWindow
            src={editor3dShot}
            alt={`The OpenPixel editor with a voxel mushroom house that ${who} can build, its layers in the sidebar`}
            title="Mushroom house"
          />
        </div>

        <section className="block" id="connect">
          <div className="wrap">
            <Headline lead={`Connect ${who}.`} rest="Once, in about a minute." />
            <div className="ag-connect">
              <AgentSteps steps={a.steps} />
              {a.stepsNote ? <p className="ag-note">{a.stepsNote}</p> : null}
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Then just ask." rest={`Prompts to try with ${who}.`} />
            <AgentPrompts prompts={a.prompts} />
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead={`Why draw with ${who} in OpenPixel?`} rest="Pixel art that holds up in a game." />
            <div className="quad three">
              {a.why.map((w) => (
                <div key={w.title}>
                  <h3>{w.title}</h3>
                  <p>{w.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="block">
          <div className="wrap">
            <Headline lead="Works with every agent." rest="Pick yours." />
            <AgentGrid current={a.slug} />
          </div>
        </section>

        <Closing title={any ? "Draw with your agent today" : `Draw with ${a.name} today`} place={place} />

        <FaqSection rest={any ? "About AI pixel art." : `About OpenPixel and ${a.name}.`} faq={a.faq} />
      </main>
      <Footer />
    </>
  );
}

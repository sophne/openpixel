import type { Metadata } from "next";
import { notFound } from "next/navigation";
import AgentLanding from "@/components/AgentLanding";
import { AGENT_PAGES, agentPage } from "@/lib/agent-pages";
import { pageMeta } from "@/lib/seo";

export function generateStaticParams() {
  return AGENT_PAGES.filter((a) => a.slug).map((a) => ({ slug: a.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const a = agentPage((await params).slug);
  if (!a?.slug) return {};
  return pageMeta({ path: `/agents/${a.slug}`, title: a.title, description: a.description, keywords: a.keywords });
}

export default async function AgentPageRoute({ params }: { params: Promise<{ slug: string }> }) {
  const a = agentPage((await params).slug);
  if (!a?.slug) notFound();
  return <AgentLanding a={a} />;
}

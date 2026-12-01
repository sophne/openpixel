import type { Metadata } from "next";
import AgentLanding from "@/components/AgentLanding";
import { agentPage } from "@/lib/agent-pages";
import { pageMeta } from "@/lib/seo";

const a = agentPage("")!;

export const metadata: Metadata = pageMeta({
  path: "/agents",
  title: a.title,
  description: a.description,
  keywords: a.keywords,
});

export default function AgentsPage() {
  return <AgentLanding a={a} />;
}

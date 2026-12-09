import type { Metadata } from "next";
import Link from "next/link";
import JsonLd from "@/components/JsonLd";
import { Footer, Header, Headline } from "@/components/Chrome";
import { CLOUD_APP_URL, FREE_STORAGE, MIN_SEATS, SEAT_STORAGE, SEAT_TIERS } from "@/lib/cloud";
import { REPO_URL } from "@/lib/github";
import { breadcrumbJsonLd, pageMeta } from "@/lib/seo";

export const metadata: Metadata = pageMeta({
  path: "/pricing",
  title: "Pricing: the free editor, OpenPixel Cloud and team plans",
  description: `OpenPixel is free. OpenPixel Cloud keeps your files online for free (${FREE_STORAGE}); a team plan adds sharing, invitations and live editing for $2 per editor a month, less for larger teams. Viewers are free, and you can run the server yourself.`,
});

export default function Pricing() {
  return (
    <>
      <Header />
      <JsonLd data={breadcrumbJsonLd([["Pricing", "/pricing"]])} />
      <main>
        <section className="page-head wrap">
          <Headline as="h1" lead="Pricing." rest="The editor is free. Teams pay for working together." />
        </section>
        <article className="prose wrap">
          <h2>The editor: free</h2>
          <p>
            The OpenPixel app for Mac, Windows and Linux is free and open source, with every tool, export and AI agent
            connection. Your files stay on your computer unless you choose otherwise. <Link href="/downloads">Download it</Link>.
          </p>

          <h2>OpenPixel Cloud: free for your own files</h2>
          <p>
            Sign in to <a href={CLOUD_APP_URL}>OpenPixel Cloud</a> to keep {FREE_STORAGE} of files online, with their
            history, and open them from any computer or from the browser. No card needed.
          </p>

          <h2>Team plan: sharing and live editing</h2>
          <p>
            A team plan turns on invitations, share links and editing the same file together, live. You pay for each
            editor and admin, at least {MIN_SEATS} seats. Viewers, and people you share a single file with, are free.
            Each seat adds {SEAT_STORAGE} of storage for the team.
          </p>
          <table className="price-table">
            <thead>
              <tr>
                <th scope="col">Team size</th>
                <th scope="col">Per seat, per month</th>
              </tr>
            </thead>
            <tbody>
              {SEAT_TIERS.map((t) => (
                <tr key={t.seats}>
                  <td>{t.seats}</td>
                  <td>{t.price}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            The whole team pays the rate its size reaches: 25 seats are 25 × $1.75. Prices are in US dollars; sales tax
            or VAT is added where it applies and shown before you pay. Payments go through Stripe. Change seats or
            cancel at any time from the team&rsquo;s settings; changes are prorated.
          </p>
          <p>
            If a plan ends, nothing is deleted: the team&rsquo;s files stay readable and can be downloaded, and
            editing together stops until the plan is back.
          </p>

          <h2>Your own server: free</h2>
          <p>
            The Cloud server is open source too. Run it on your own machine and every feature is on, with no plan and
            no limits but the ones you set. See <Link href="/cloud">OpenPixel Cloud</Link> and the{" "}
            <a href={`${REPO_URL}/tree/main/cloud`} target="_blank" rel="noopener noreferrer">
              server&rsquo;s guide
            </a>
            .
          </p>
        </article>
      </main>
      <Footer />
    </>
  );
}

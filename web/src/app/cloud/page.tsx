import type { Metadata } from "next";
import Link from "next/link";
import JsonLd from "@/components/JsonLd";
import { Footer, Header, Headline } from "@/components/Chrome";
import { CLOUD_APP_URL, FREE_STORAGE } from "@/lib/cloud";
import { REPO_URL } from "@/lib/github";
import { breadcrumbJsonLd, pageMeta } from "@/lib/seo";

export const metadata: Metadata = pageMeta({
  path: "/cloud",
  title: "OpenPixel Cloud: your pixel art online, shared and edited together",
  description:
    "OpenPixel Cloud keeps sprites and voxel models online with their history, opens them in the browser, and lets a team share files and edit them together, live. Hosted by OpenPixel or on your own server.",
});

export default function Cloud() {
  return (
    <>
      <Header />
      <JsonLd data={breadcrumbJsonLd([["Cloud", "/cloud"]])} />
      <main>
        <section className="page-head wrap">
          <Headline as="h1" lead="OpenPixel Cloud." rest="Your files online, and your team in them." />
        </section>
        <article className="prose wrap">
          <p>
            <a href={CLOUD_APP_URL}>Open OpenPixel Cloud</a> in the browser, or sign in from the app: Settings → Cloud.
          </p>

          <h2>Your files</h2>
          <p>
            Save a sprite, model or canvas to the Cloud and it keeps every revision: go back to any of them, name the
            ones that matter, and restore deleted files from the trash for 30 days. Files open in the app on any
            computer, or in the browser. Free for {FREE_STORAGE}.
          </p>

          <h2>Teams</h2>
          <p>
            Make a team and invite people by email as admins, editors or viewers. Editors add and change the
            team&rsquo;s files; viewers open them and watch others work. With a <Link href="/pricing">team plan</Link>,
            anyone in the team can open a file together with others and see each other&rsquo;s changes and cursors as
            they happen.
          </p>

          <h2>Sharing one file</h2>
          <p>
            A share link brings someone into a single file, to view or to edit, without joining the team. Turn the
            link off or make a new one at any time; the people it brought in can be removed one by one.
          </p>

          <h2>Your own server</h2>
          <p>
            The server is open source (MIT). Run it with Docker and Postgres on your own machine, and point the app at
            it in Settings → Cloud. On your own server there are no plans: sharing and live editing are always on.
            The{" "}
            <a href={`${REPO_URL}/tree/main/cloud`} target="_blank" rel="noopener noreferrer">
              server&rsquo;s README
            </a>{" "}
            lists every setting.
          </p>

        </article>
      </main>
      <Footer />
    </>
  );
}

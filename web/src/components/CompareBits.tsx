// Pieces the compare (/compare/[slug]) and alternative (/alternatives/[slug]) pages share, laid out like the
// home page's sections: a two-tone headline at the left of the container, then the content.
import Image from "next/image";
import Link from "next/link";
import DownloadButton, { DownloadNote } from "@/components/DownloadButton";
import { Headline } from "@/components/Chrome";
import { CHECKED, type Cell, type Row } from "@/lib/compare";
import type { Faq } from "@/lib/faq";
import { REPO_URL } from "@/lib/github";

export function Mark({ cell, us }: { cell: Cell; us?: boolean }) {
  const label = { yes: "Supported", partial: "Limited", no: "Unavailable" }[cell.v];
  return (
    <div className={`cmp-cell${us ? " us" : ""}`}>
      <svg width="20" height="20" viewBox="0 0 20 20" role="img" aria-label={label}>
        {cell.v === "yes" ? (
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        ) : cell.v === "partial" ? (
          <path d="M5 10h10" />
        ) : (
          <path d="M6 6l8 8M14 6l-8 8" />
        )}
      </svg>
      {cell.note ? <span>{cell.note}</span> : null}
    </div>
  );
}

/** The feature table with its legend and the note on where the facts come from. */
export function FeatureTable({ name, rows }: { name: string; rows: Row[] }) {
  return (
    <>
      <ul className="cmp-legend" aria-label="Legend">
        <li>
          <Mark cell={{ v: "yes" }} /> Supported
        </li>
        <li>
          <Mark cell={{ v: "partial" }} /> Limited
        </li>
        <li>
          <Mark cell={{ v: "no" }} /> Unavailable
        </li>
      </ul>
      <div className="cmp-table-wrap">
        <table className="cmp-table">
          <caption className="sr-only">OpenPixel and {name} feature comparison</caption>
          <thead>
            <tr>
              <th scope="col">Feature</th>
              <th scope="col" className="us">
                <span className="cmp-th-brand">
                  <Image src="/app-icon.svg" alt="" width={20} height={20} />
                  OpenPixel
                </span>
              </th>
              <th scope="col">{name}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.feature}>
                <th scope="row">{r.feature}</th>
                <td className="us">
                  <Mark cell={r.us} us />
                </td>
                <td>
                  <Mark cell={r.them} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cmp-footnote">
        Details about {name} come from its own website and store, checked in {CHECKED}. Spotted something out of date?{" "}
        <a href={`${REPO_URL}/issues`} target="_blank" rel="noopener noreferrer">
          Tell us on GitHub
        </a>
        . {name} is a trademark of its owner.
      </p>
    </>
  );
}

/** The closing call to download, like the home page's. */
export function Closing({ title, place }: { title: string; place: string }) {
  return (
    <section className="block closing">
      <div className="wrap center">
        <Headline lead={`${title}.`} rest="Free and open source, with agents built in." />
        <div className="row-buttons center">
          <DownloadButton place={place} className="button primary large" />
          <a className="button large" href={REPO_URL} target="_blank" rel="noopener noreferrer">
            View on GitHub
          </a>
        </div>
        <DownloadNote className="cmp-closing-note" free />
      </div>
    </section>
  );
}

/** Questions and answers, after the closing call. */
export function FaqSection({ rest, faq }: { rest: string; faq: Faq[] }) {
  return (
    <section className="block" aria-labelledby="page-faq">
      <div className="wrap">
        <h2 className="headline" id="page-faq">
          Questions.
          <br />
          <span>{rest}</span>
        </h2>
        <div className="cmp-faq-list">
          {faq.map((f) => (
            <details key={f.q} className="faq-item">
              <summary>
                <h3>{f.q}</h3>
                <span className="faq-icon" aria-hidden="true" />
              </summary>
              <div className="faq-answer">
                <p>{f.a}</p>
                {f.link ? (
                  <p>
                    <Link href={f.link.href}>{f.link.label}</Link>
                  </p>
                ) : null}
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

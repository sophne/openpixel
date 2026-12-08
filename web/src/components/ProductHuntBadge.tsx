/** Product Hunt's "Featured" badge for the OpenPixel launch, as Product Hunt's embed code gives it. The image is
 *  served by api.producthunt.com (allowed in next.config.ts) so its vote count stays current. */
export default function ProductHuntBadge({ className }: { className?: string }) {
  return (
    <a
      className={className ? `ph-badge ${className}` : "ph-badge"}
      href="https://www.producthunt.com/products/openpixel-2?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-openpixel-2"
      target="_blank"
      rel="noopener noreferrer"
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- Product Hunt serves the badge with a live vote count */}
      <img
        alt="OpenPixel - The pixel art editor your AI agent can draw in | Product Hunt"
        width={250}
        height={54}
        src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1347416&theme=light&t=1796643248535"
      />
    </a>
  );
}

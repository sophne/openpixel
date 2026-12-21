/** OpenPixel Cloud, as the website describes it: where it runs and what a team plan costs. The prices are Stripe's
    (cloud/src/billing); change them there first, then here. */
export const CLOUD_APP_URL = "https://app.openpixel.dev";

/** Volume tiers: the whole team pays the rate its size reaches. USD per seat per month, before tax. */
export const SEAT_TIERS = [
  { seats: "5–19 seats", price: "$2.00" },
  { seats: "20–99 seats", price: "$1.75" },
  { seats: "100 seats or more", price: "$1.50" },
] as const;

export const MIN_SEATS = 5;
export const FREE_STORAGE = "300 MB";
export const SEAT_STORAGE = "2 GB";

// Where usage data starts off. This list is the one place that decides it: GET /t tells the page (web/telemetry.js), and
// the sink stores nothing from these countries unless the visitor switched it on. Everywhere else it is on by default,
// disclosed, with the same switch. To start it off everywhere, make startsOff() return "europe" for every country and
// say so in web/privacy.html; test/telemetry.test.mjs holds that page to this list.
//
// The EU and the EEA ask for consent before a page has a browser send its measurements (ePrivacy Directive art. 5(3); EDPB
// Guidelines 2/2023). The UK and Switzerland ask for less (information and a way out), and are here because Ivar's choice
// was Europe (Dec 24 2026). The French overseas regions and Åland are EU territory with country codes of their own.
export const EUROPE = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", // EU
  "GF", "GP", "MQ", "MF", "RE", "YT", "AX", // EU, own codes
  "IS", "LI", "NO", // EEA
  "GB", "CH",
]);

/** Why usage data starts off for a visitor from `country` (request.cf.country): "europe", "unknown", or null where it starts on. */
export function startsOff(country) {
  if (typeof country !== "string" || !/^[A-Z]{2}$/.test(country) || country === "XX") return "unknown";   // T1 is Tor
  return EUROPE.has(country) ? "europe" : null;
}

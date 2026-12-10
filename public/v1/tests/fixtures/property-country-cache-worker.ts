import { appendFile } from "node:fs/promises";
import { cachedPropertyCountry } from "../../commerce/property-country-cache.js";

const [key, calls, mode] = process.argv.slice(2);
const country = await cachedPropertyCountry(key!, async () => {
  if (mode === "cached-only") throw new Error("A restarted worker called the provider again");
  await appendFile(calls!, "lookup\n");
  await new Promise(resolve => setTimeout(resolve, 350));
  return "CA";
});
if (country !== "CA") throw new Error(`Unexpected country: ${country}`);
process.exit(0);

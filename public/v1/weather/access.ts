/** Weather's two switches (docs/architecture/weather.md, "Switches"): off, nothing of it is read, shown or offered. */
import { isAppFlagEnabled } from "../platform/app_flags.js";
import { forbidden } from "../platform/errors.js";

export type WeatherFeature = "storms" | "forecast";
export const weatherOn = async (orgId: string, feature: WeatherFeature) => await isAppFlagEnabled(orgId, "weather", feature).catch(() => false);
export async function requireWeather(orgId: string, feature: WeatherFeature) {
  if (!(await weatherOn(orgId, feature))) throw forbidden("weather_disabled", feature === "storms" ? "Storms are turned off for this company." : "The forecast is turned off for this company.");
}

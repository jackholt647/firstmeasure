/** Weather as published data and actions (docs/architecture/weather.md). One provider, `weather`: each part gives its exports. */
import { registerDataProvider } from "../platform/publication/providers.js";
import { forecastExports, registerForecastActions } from "./forecast_publication.js";
import { stormExports } from "./storm_publication.js";

export function registerWeatherPublication() {
  registerDataProvider({ id: "weather", version: "1", apps: ["scheduling", "canvassing", "crm"], exports: { ...forecastExports, ...stormExports } });
  registerForecastActions();
}

import type { LibraryKind } from "../contracts.js";
import { WEATHER_DEFAULTS_ID, WEATHER_DEFAULTS_KIND, weatherDefaultsSchema, type WeatherDefaults } from "../../weather/defaults.js";

/**
 * Hail sizes and colours, from what size a storm is shown or told about, and the work limits a forecast day is held
 * against (docs/architecture/weather.md). One entry, `default`. An organization that set its own limits keeps them.
 */
export const weatherDefaultsKind: LibraryKind<WeatherDefaults> = {
  kind: WEATHER_DEFAULTS_KIND,
  title: "Weather",
  description: "Hail sizes and colours, storm sizes worth showing and telling about, and the weather that stops work.",
  idPattern: /^default$/,
  schema: weatherDefaultsSchema as unknown as LibraryKind<WeatherDefaults>["schema"],
  titleOf: () => "Weather",
  validate(_data, ctx) {
    return ctx.id === WEATHER_DEFAULTS_ID ? [] : [`There is one weather entry, ${WEATHER_DEFAULTS_ID}.`];
  }
};

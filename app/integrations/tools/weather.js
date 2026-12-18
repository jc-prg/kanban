'use strict';
/** Weather tool (data kind `weather`, global, read only): Today widget location or any place. */
const { weatherLabel } = require('../../features/today/backend/weather');
const { ok } = require('./answer');

// WMO code → text (features/today/backend/weather.js; empty → left out)
const sky = code => weatherLabel(code) || undefined;
const hhmm = t => (typeof t === "string" && t.length >= 16 ? t.slice(11, 16) : undefined);
const dayBrief = d => d && { date: d.date, min: d.min, max: d.max, sky: sky(d.code), rain: d.precipMax };

/** @returns {Array<{ name, scope, write, description, input, run }>} */
module.exports = (z, { api }) => [
  {
    name: "get_weather", scope: "weather", write: false,
    description:
      "Weather forecast (Open-Meteo; temperatures °C, rain = precipitation probability %). Without place / lat+lon: " +
      "the Today widget's location. view: summary (default — now, today, tomorrow, next rainy hour), hours (next 12 h) " +
      "or week (7 days).",
    input: {
      place: z.string().min(2).max(100).optional().describe("Place name, e.g. \"Hamburg\""),
      lat:   z.number().min(-90).max(90).optional().describe("Latitude (with lon)"),
      lon:   z.number().min(-180).max(180).optional().describe("Longitude (with lat)"),
      view:  z.enum(["summary", "hours", "week"]).optional().describe("Default summary"),
    },
    run: async ({ place, lat, lon, view = "summary" }) => {
      const qs = new URLSearchParams();
      if (place) qs.set("place", place);
      else if (lat !== undefined || lon !== undefined) {
        if (lat === undefined || lon === undefined) throw new Error("lat and lon are needed together");
        qs.set("lat", String(lat)); qs.set("lon", String(lon));
      }
      const w = await api("GET", `/api/today/weather${qs.size ? "?" + qs : ""}`);
      const out = { location: w.label || (w.place ? w.place.name : undefined), time: w.current?.time };
      if (view === "hours") {
        out.hours = (w.hours || []).map(h => ({ time: hhmm(h.time), temp: h.temp, rain: h.precip, sky: sky(h.code) }));
      } else if (view === "week") {
        out.days = (w.days || []).map(dayBrief);
      } else {
        out.now = { temp: w.current?.temp, sky: sky(w.current?.code) };
        out.today = w.today && { ...dayBrief(w.today), sunrise: hhmm(w.today.sunrise), sunset: hhmm(w.today.sunset) };
        out.tomorrow = dayBrief(w.tomorrow);
        const rain = (w.hours || []).find(h => (h.precip ?? 0) >= 50);
        if (rain) out.next_rain = { time: hhmm(rain.time), rain: rain.precip };
      }
      return ok(out);
    }
  },
];

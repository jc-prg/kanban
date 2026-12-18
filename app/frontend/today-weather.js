// ---- Today: Weather (tile; also used by the Today bar) tile (TODAY_TILES.weather) ----
// Loaded after today.js (index.html); registers its tile in TODAY_TILES — see the registry comment in today.js.

// ---- Weather helpers (pure; unit-tested) ----

/** WMO weather code → { icon, label }. */
function _todayWeatherKind(code, isDay = true) {
  const c = Number(code);
  if (c === 0)                      return { icon: isDay ? 'wxSun' : 'wxMoon', label: 'Clear' };
  if (c === 1 || c === 2)           return { icon: isDay ? 'wxPartly' : 'wxMoonCloud', label: c === 1 ? 'Mostly clear' : 'Partly cloudy' };
  if (c === 3)                      return { icon: 'wxCloud', label: 'Overcast' };
  if (c === 45 || c === 48)         return { icon: 'wxFog', label: 'Fog' };
  if (c >= 51 && c <= 57)           return { icon: 'wxRain', label: 'Drizzle' };
  if (c >= 61 && c <= 67)           return { icon: 'wxRain', label: 'Rain' };
  if (c >= 71 && c <= 77)           return { icon: 'wxSnow', label: 'Snow' };
  if (c >= 80 && c <= 82)           return { icon: 'wxRain', label: 'Showers' };
  if (c === 85 || c === 86)         return { icon: 'wxSnow', label: 'Snow showers' };
  if (c >= 95)                      return { icon: 'wxThunder', label: 'Thunderstorm' };
  return { icon: 'wxCloud', label: '' };
}

/** First upcoming hour with ≥ 50 % precipitation probability, or null. */
function _todayNextRain(hours) {
  return (hours || []).find(h => (h.precip ?? 0) >= 50) || null;
}

/** ISO 8601 week number. */
function _todayIsoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return Math.ceil(((t - yearStart) / 86_400_000 + 1) / 7);
}

// Weather (tile + Today bar): reused for 15 minutes by the automatic refresh (the server caches
// Open-Meteo for as long); a failed request is not kept.
const _TODAY_WEATHER_MS = 15 * 60 * 1000;
let _todayWeatherCache = null;   // { at, promise }

function _todayWeather() {
  if (!_todayWeatherCache || Date.now() - _todayWeatherCache.at >= _TODAY_WEATHER_MS) {
    const promise = _todayFetchJson('/api/today/widgets/weather');
    _todayWeatherCache = { at: Date.now(), promise };
    promise.catch(() => { if (_todayWeatherCache?.promise === promise) _todayWeatherCache = null; });
  }
  return _todayWeatherCache.promise;
}

// ---- Weather ----

/** Weather tile range: 1 = today (current state + hours), 7 = the 7-day forecast. */
function _todayWeatherDays(cfg) {
  return cfg?.widgets?.weather?.days === 7 ? 7 : 1;
}

async function _todaySetWeatherDays(days) {
  const widgets = { ...(_todayCfg.widgets || {}), weather: { ...(_todayCfg.widgets?.weather || {}), days } };
  _todayCfg = { ..._todayCfg, widgets };
  _todaySetTileActions('weather');
  _todayLoadTile('weather');   // the forecast is cached (_todayWeather): no new request
  try {
    const res = await fetch('/api/today/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ widgets }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    _todayCfg = data.config;
  } catch (err) {
    showMessage(`Could not save the weather range: ${err.message}`);
  }
}

/** 7-day view: the following days in a row like the hourly strip (today is the top area) — date, icon, max, min, rain chance. */
function _todayWeatherWeekHtml(days, t) {
  const fmt = d => new Date(`${d.date}T12:00:00`).toLocaleDateString([], { day: '2-digit', month: '2-digit' });
  return `<div class="today-wx-hours today-wx-week" data-hscroll>${days.filter(d => d && d.date !== _todayToday()).map(d => {
    const k = _todayWeatherKind(d.code);
    return `<div class="today-wx-hour today-wx-wday" title="${escHtml(k.label)}">`
      + `<span class="today-muted">${escHtml(fmt(d))}</span>${SVGICONS[k.icon](16, 16)}`
      + `<span>${t(d.max)}</span><span class="today-muted">${t(d.min)}</span>`
      + `<span class="today-wx-precip" style="--p:${d.precipMax ?? 0}%">${d.precipMax ?? 0}%</span></div>`;
  }).join('')}</div>`;
}

function _todayRenderWeather(body, data, el) {
  _todaySetCount(el, 0);
  const kind = _todayWeatherKind(data.current.code, data.current.isDay);
  const t = v => v == null ? '–' : `${Math.round(v)}°`;
  const hm = s => (s || '').slice(11, 16);
  // Top: current state + today's range — the same in both views
  const top = `<div class="today-wx">
      <span class="today-wx-big">${SVGICONS[kind.icon](40, 40)}</span>
      <div class="today-wx-now"><strong>${t(data.current.temp)}</strong><span>${escHtml(kind.label)}</span>
        <span class="today-muted">${escHtml(data.label || '')}</span></div>
      <div class="today-wx-day">
        <span>${t(data.today?.min)} / ${t(data.today?.max)}</span>
        ${data.today?.precipMax != null ? `<span class="today-muted">rain ${data.today.precipMax} %</span>` : ''}
        ${data.today?.sunrise ? `<span class="today-muted">☀ ${escHtml(hm(data.today.sunrise))}–${escHtml(hm(data.today.sunset))}</span>` : ''}
      </div>
    </div>`;
  if (_todayWeatherDays(_todayCfg) === 7 && data.days?.length) {
    body.innerHTML = top + _todayWeatherWeekHtml(data.days, t);
    return;
  }
  const tomorrow = data.tomorrow ? _todayWeatherKind(data.tomorrow.code) : null;
  body.innerHTML = `${top}
    <div class="today-wx-hours" data-hscroll>${(data.hours || []).map(h => {
      const k = _todayWeatherKind(h.code, h.isDay !== false);
      return `<div class="today-wx-hour" title="${escHtml(k.label)}"><span class="today-muted">${escHtml(hm(h.time))}</span>${SVGICONS[k.icon](16, 16)}<span>${t(h.temp)}</span><span class="today-wx-precip" style="--p:${h.precip ?? 0}%">${h.precip ?? 0}%</span></div>`;
    }).join('')}</div>
    ${tomorrow ? `<div class="today-wx-tomorrow today-muted">Tomorrow: ${SVGICONS[tomorrow.icon](14, 14)} ${escHtml(tomorrow.label)} · ${t(data.tomorrow.min)} / ${t(data.tomorrow.max)}${data.tomorrow.precipMax != null ? ` · rain ${data.tomorrow.precipMax} %` : ''}</div>` : ''}`;
}

// ---- Tile ----

TODAY_TILES.weather = {
  title: 'Weather',
  desc: 'Forecast for the rest of the day or the next 7 days (Open-Meteo), updated every 15 minutes',
  settings: true,
  load: () => _todayWeather(),
  render: _todayRenderWeather,
  actions: () => [
    { label: '7 days', title: _todayWeatherDays(_todayCfg) === 7 ? 'Showing 7 days — click for today' : 'Show the 7-day forecast',
      active: _todayWeatherDays(_todayCfg) === 7, run: () => _todaySetWeatherDays(_todayWeatherDays(_todayCfg) === 7 ? 1 : 7) },
  ],
};

// Willow RPC status page. Reads summary.json, which probe.py writes on every run.
'use strict';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December'];
const STALE_MINUTES = 30;

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function utc(t) {
  return new Date(t * 1000);
}
function pad(n) {
  return String(n).padStart(2, '0');
}
function hm(d) {
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
function dayShort(d) {
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
function dayLong(d) {
  return `${d.getUTCDate()} ${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
function fromIsoDay(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function timeUtc(t) {
  const d = utc(t);
  return `${dayShort(d)}, ${hm(d)} UTC`;
}
function count(n) {
  return n.toLocaleString('en-US');
}

// A share as a percentage, cut (never rounded up) to two decimals.
function pct(h, n) {
  if (!n) return null;
  if (h === n) return '100%';
  return (Math.floor((h * 10000) / n) / 100).toFixed(2) + '%';
}

function age(s) {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function duration(s) {
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

function ago(t, now) {
  const m = Math.floor((now - t) / 60);
  if (m < 1) return 'just now';
  if (m === 1) return '1 minute ago';
  if (m < 120) return `${m} minutes ago`;
  return `${Math.floor(m / 60)} hours ago`;
}

function names(list) {
  if (list.length <= 2) return list.join(' and ');
  if (list.length <= 4) return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`;
}

// ------------------------------------------------------------------ tooltip

const tip = () => $('tip');

function showTip(target, html) {
  const t = tip();
  t.innerHTML = html;
  t.hidden = false;
  const r = target.getBoundingClientRect();
  const w = t.offsetWidth;
  const h = t.offsetHeight;
  let x = r.left + r.width / 2 - w / 2;
  x = Math.max(8, Math.min(x, window.innerWidth - w - 8));
  let y = r.top - h - 8;
  if (y < 8) y = r.bottom + 8;
  t.style.left = `${x}px`;
  t.style.top = `${y}px`;
}
function hideTip() {
  tip().hidden = true;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function bindTips(container) {
  const show = (e) => {
    const b = e.target.closest('.bar');
    if (b && b.dataset.tip) showTip(b, b.dataset.tip);
  };
  container.addEventListener('mouseover', show);
  container.addEventListener('click', show);
  container.addEventListener('mouseleave', hideTip);
}
window.addEventListener('scroll', hideTip, { passive: true });

// ------------------------------------------------------------------ bars

// One bar per day; `unit` names what was counted ("probes", "readings").
function bars(days, values, unit, upWord) {
  const wrap = el('div', 'bars-wrap');
  const row = el('div', 'bars');
  let withData = 0;
  let downDays = 0;
  days.forEach((day, i) => {
    const v = values[i];
    const b = el('span', 'bar');
    const label = dayShort(fromIsoDay(day));
    if (!v || !v[1]) {
      b.dataset.tip = `<strong>${label}</strong>No data`;
    } else {
      withData += 1;
      const [h, n] = v;
      if (h < n) downDays += 1;
      b.classList.add(h < n ? 'bar--down' : 'bar--up');
      b.dataset.tip = `<strong>${label}</strong>${upWord} in ${count(h)} of ${count(n)} ${unit} (${pct(h, n)})`;
    }
    row.appendChild(b);
  });
  row.setAttribute('role', 'img');
  row.setAttribute(
    'aria-label',
    `Last ${days.length} days: ${withData} with data, ${downDays} with downtime.`,
  );
  wrap.appendChild(row);
  bindTips(row);
  return wrap;
}

function axis(days) {
  const a = el('div', 'bars-axis');
  const left = el('span');
  left.appendChild(el('span', 'long', `${days.length} days ago`));
  left.appendChild(el('span', 'short', `${Math.ceil(days.length / 2)} days ago`));
  a.appendChild(left);
  a.appendChild(el('span', null, 'Today'));
  const wrap = el('div', 'bars-wrap');
  wrap.appendChild(a);
  return wrap;
}

// ------------------------------------------------------------------ chains

function stateCell(last, latestRun, limit, unit) {
  const cell = el('div', 'state');
  if (!last || last[4] !== latestRun) {
    cell.appendChild(el('span', 'state-word', 'No data'));
    return cell;
  }
  const [ok, blockAge, , note] = last;
  cell.classList.add(ok ? 'state--up' : 'state--down');
  cell.appendChild(el('span', 'state-word', ok ? 'Up' : 'Down'));
  let detail;
  if (ok) detail = `${unit} ${age(blockAge)} old`;
  else if (note && note.startsWith('behind')) detail = `${unit} ${age(blockAge)} old, limit ${age(limit)}`;
  else detail = (note || '').replace(/ \(first try: .*\)$/, '');
  cell.appendChild(el('span', 'state-detail', detail));
  cell.title = ok ? `Newest ${unit} ${age(blockAge)} old (limit ${age(limit)})` : detail;
  return cell;
}

function headRow(days, sinceLabel, first = 'Chain') {
  const li = el('li', 'row row--head');
  li.appendChild(el('div', 'name-head', first));
  li.appendChild(el('div', 'state-head', 'Now'));
  li.appendChild(axis(days));
  const p = el('div', 'pct', 'Uptime');
  p.appendChild(el('small', null, sinceLabel));
  li.appendChild(p);
  return li;
}

function renderChains(s) {
  const root = $('chain-groups');
  root.textContent = '';
  const since = s.probes.first ? `since ${dayShort(utc(s.probes.first)).replace(/ \d{4}$/, '')}` : '';
  const groups = s.groups.map((g) => ({ ...g, chains: s.chains.filter((c) => c.group === g.id) }));
  const known = new Set(s.groups.map((g) => g.id));
  const orphans = s.chains.filter((c) => !known.has(c.group));
  if (orphans.length && groups.length) groups[1 % groups.length].chains.push(...orphans);
  for (const g of groups) {
    if (!g.chains.length) continue;
    const section = el('div', 'group');
    section.appendChild(el('h3', 'group-title', g.label));
    const ul = el('ul', 'rows');
    ul.appendChild(headRow(s.days, since));
    for (const c of g.chains) {
      const li = el('li', 'row');
      const name = el('div', 'name', c.name);
      name.appendChild(el('span', 'cid', c.id));
      li.appendChild(name);
      li.appendChild(stateCell(c.last, s.probes.last, c.limit, c.id === 'stellar' ? 'ledger' : 'block'));
      li.appendChild(bars(s.days, c.days, 'probes', 'Up'));
      const p = el('div', 'pct', pct(c.up, c.total) ?? 'No data');
      if (c.total) p.title = `Up in ${count(c.up)} of ${count(c.total)} probes`;
      li.appendChild(p);
      ul.appendChild(li);
    }
    section.appendChild(ul);
    root.appendChild(section);
  }
}

// ------------------------------------------------------------------ banner

const SEAL =
  '<svg class="seal" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">' +
  '<circle cx="14" cy="14" r="13" fill="none" stroke="#d0a94f" stroke-width="2"/>' +
  '<path d="M8.5 14.5l3.6 3.6 7.4-7.6" fill="none" stroke="#d0a94f" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

function renderBanner(s, now) {
  const b = $('banner');
  const last = s.probes.last;
  let cls;
  let main;
  if (!last) {
    cls = 'banner--stale';
    main = "The first probe hasn't run yet.";
  } else {
    const inRun = s.chains.filter((c) => c.last && c.last[4] === last);
    const down = inRun.filter((c) => !c.last[0]).map((c) => c.name);
    if (now - last > STALE_MINUTES * 60) {
      cls = 'banner--stale';
      main = `The last probe ran ${ago(last, now)}, so this may be out of date.`;
    } else if (!down.length) {
      cls = 'banner--up';
      main = `All ${inRun.length} chains are up.`;
    } else {
      cls = 'banner--down';
      main = down.length === 1 ? `${down[0]} is down.` : `${down.length} chains are down: ${names(down)}.`;
    }
  }
  b.className = `banner ${cls}`;
  b.innerHTML =
    (cls === 'banner--up' ? SEAL : '') +
    `<span class="banner-text"><span class="banner-main">${escapeHtml(main)}</span>` +
    (last ? `<span class="banner-sub">Last probe ${timeUtc(last)} (${ago(last, now)}).</span>` : '') +
    '</span>';
}

// ------------------------------------------------------------------ history

function renderHealth(s, now) {
  const root = $('health');
  root.textContent = '';
  const h = s.health;
  if (!h) {
    root.appendChild(el('p', 'empty', 'No health check data.'));
    return;
  }
  const start = utc(h.start);
  const ul = el('ul', 'rows');
  ul.appendChild(headRow(s.days, `since ${dayShort(start).replace(/ \d{4}$/, '')}`, 'Endpoint'));
  const li = el('li', 'row');
  const name = el('div', 'name', 'Health check');
  name.appendChild(el('span', 'cid', '/v1/rpc/health'));
  li.appendChild(name);
  const state = el('div', 'state');
  const ended = now - h.last > 2 * 3600;
  if (ended) {
    const end = utc(h.last);
    $('health-range').textContent = ` This page has its readings up to ${dayLong(end)}, ${hm(end)} UTC.`;
    state.appendChild(el('span', 'state-detail', `Readings to ${dayShort(end).replace(/ \d{4}$/, '')}, ${hm(end)} UTC`));
  } else if (now - h.last > 30 * 60) {
    state.appendChild(el('span', 'state-word', 'No data'));
    state.appendChild(el('span', 'state-detail', `last reading ${ago(h.last, now)}`));
  } else {
    state.classList.add(h.lastOk ? 'state--up' : 'state--down');
    state.appendChild(el('span', 'state-word', h.lastOk ? 'Up' : 'Down'));
    state.appendChild(el('span', 'state-detail', `as of ${hm(utc(h.last))} UTC`));
  }
  li.appendChild(state);
  li.appendChild(bars(s.days, h.days, 'readings', 'Healthy'));
  const p = el('div', 'pct', pct(h.h, h.n));
  p.title = `Healthy in ${count(h.h)} of ${count(h.n)} readings`;
  li.appendChild(p);
  ul.appendChild(li);
  root.appendChild(ul);

  const table = el('table', 'months');
  table.innerHTML = '<thead><tr><th>Month</th><th class="num">Uptime</th><th class="num">Readings</th></tr></thead>';
  const body = el('tbody');
  const lastMonth = h.months.length - 1;
  h.months.forEach(([m, mh, mn], i) => {
    const [y, mo] = m.split('-').map(Number);
    let label = `${MONTHS_LONG[mo - 1]} ${y}`;
    if (i === 0) label += ` (from ${start.getUTCDate()} ${MONTHS[mo - 1]}, ${hm(start)} UTC)`;
    else if (i === lastMonth) label += ended ? ` (to ${utc(h.last).getUTCDate()} ${MONTHS[mo - 1]}, ${hm(utc(h.last))} UTC)` : ' (to date)';
    const tr = el('tr');
    tr.appendChild(el('td', null, label));
    tr.appendChild(el('td', 'num', pct(mh, mn)));
    tr.appendChild(el('td', 'num', count(mn)));
    body.appendChild(tr);
  });
  const tr = el('tr');
  tr.appendChild(el('td', null, `Since ${dayLong(start)}`));
  tr.appendChild(el('td', 'num', pct(h.h, h.n)));
  tr.appendChild(el('td', 'num', count(h.n)));
  body.appendChild(tr);
  table.appendChild(body);
  root.appendChild(table);
}

// ------------------------------------------------------------------ incidents

function span(start, end) {
  const a = utc(start);
  if (end == null) return `${dayShort(a)}, ${hm(a)} to now`;
  const b = utc(end);
  if (dayShort(a) === dayShort(b)) return `${dayShort(a)}, ${hm(a)}–${hm(b)}`;
  return `${dayShort(a)}, ${hm(a)} to ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}, ${hm(b)}`;
}

function renderIncidents(s) {
  const root = $('incident-list');
  root.textContent = '';
  const list = s.incidents || [];
  if (!list.length) {
    root.appendChild(el('p', 'empty', 'No incidents.'));
    return;
  }
  const ul = el('ul', 'incidents');
  const SHOWN = 10;
  list.forEach((it, i) => {
    const li = el('li', 'incident');
    const ongoing = it.end == null || it.ongoing;
    if (ongoing && it.kind !== 'note') li.classList.add('incident--ongoing');
    if (i >= SHOWN) li.hidden = true;
    li.appendChild(el('div', 'incident-when', span(it.start, it.kind === 'probe' ? it.end : it.ongoing ? null : it.end)));
    let what;
    let dur = '';
    if (it.kind === 'health') {
      what = ongoing ? 'Health check failing' : 'Health check failed';
      dur = `failing for about ${duration(it.failSeconds)}`;
    } else if (it.kind === 'probe') {
      what = `${names(it.chains)} ${ongoing ? (it.chains.length > 1 ? 'are' : 'is') : it.chains.length > 1 ? 'were' : 'was'} down`;
      dur = ongoing ? 'ongoing' : duration(it.end - it.start);
    } else {
      what = 'Note';
    }
    const w = el('div', 'incident-what', what);
    if (it.note) w.appendChild(el('span', 'note', it.note));
    li.appendChild(w);
    li.appendChild(el('div', 'incident-dur', dur));
    ul.appendChild(li);
  });
  root.appendChild(ul);
  if (list.length > SHOWN) {
    const btn = el('button', 'more', `Show all ${list.length}`);
    btn.type = 'button';
    btn.addEventListener('click', () => {
      ul.querySelectorAll('li[hidden]').forEach((li) => (li.hidden = false));
      btn.remove();
    });
    root.appendChild(btn);
  }
}

// ------------------------------------------------------------------ theme

// The <head> script sets data-theme before first paint. The header button flips it and
// remembers the choice; until someone picks, the page follows the system setting.
const THEME_KEY = 'willow-theme';

function storedTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return t === 'light' || t === 'dark' ? t : null;
  } catch (e) {
    return null;
  }
}

function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  const btn = $('theme-toggle');
  if (!btn) return;
  const label = `Switch to ${t === 'dark' ? 'light' : 'dark'} mode`;
  btn.setAttribute('aria-label', label);
  btn.title = label;
}

function initTheme() {
  const btn = $('theme-toggle');
  setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      setTheme(next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (e) {
        /* storage blocked: the choice lasts this visit */
      }
    });
  }
  const mq = window.matchMedia && matchMedia('(prefers-color-scheme: dark)');
  if (mq && mq.addEventListener) {
    mq.addEventListener('change', (e) => {
      if (!storedTheme()) setTheme(e.matches ? 'dark' : 'light');
    });
  }
}

// ------------------------------------------------------------------ load

async function load() {
  try {
    const r = await fetch(`summary.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const s = await r.json();
    const now = Math.floor(Date.now() / 1000);
    if (s.probes.first) $('probe-start').textContent = dayLong(utc(s.probes.first));
    renderBanner(s, now);
    renderChains(s);
    renderHealth(s, now);
    renderIncidents(s);
  } catch (e) {
    const b = $('banner');
    b.className = 'banner banner--stale';
    b.innerHTML = '<span class="banner-text"><span class="banner-main">The status data didn\'t load. Try again in a minute.</span></span>';
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  load();
  setInterval(load, 60 * 1000);
});

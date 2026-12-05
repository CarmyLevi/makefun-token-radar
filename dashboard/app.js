// Token Radar dashboard: renders window.RADAR (written by main.ts as data.js
// beside dashboard/). Static and offline: no network calls anywhere. The board
// is filterable and sortable; selecting a row opens its detail view with the
// model inputs and the farm plan. Deep links: #slug=<slug> opens a detail,
// #q=<text>, #cat=<category> and #watch=yes preset the filters.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var rows = DATA.rows;
  var model = DATA.model;
  var selected = null;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function fmtFull(n) { return '$' + Math.round(n).toLocaleString('en-US'); }
  function fmtPct(n) {
    if (n === null || n === undefined) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return days + 'd';
  }

  // The page recomputes a row's value from the snapshot figures with the same
  // formula main.ts used, so the displayed number can be checked by hand.
  function impliedOf(r) {
    var change = r.change_7d === null || r.change_7d === undefined ? 0
      : Math.min(model.momentum_cap, Math.max(model.momentum_floor, r.change_7d));
    var momentum = 1 + (change / 100) * model.momentum_weight;
    var age = r.age_days === null || r.age_days === undefined ? model.unknown_age_days : r.age_days;
    var maturity = model.maturity_base + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var breadth = 1 + Math.min(r.chains.length, model.chain_cap) * model.chain_bonus;
    return Math.max(1, Math.round(r.tvl_usd * model.tvl_share * momentum * maturity * breadth));
  }

  function renderStats() {
    var totalTvl = rows.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var totalImplied = rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var watchCount = rows.filter(function (r) { return r.on_watchlist; }).length;
    document.getElementById('stats').innerHTML =
      '<div class="stat"><span>Protocols in snapshot</span><b>' + DATA.universe_size + '</b></div>' +
      '<div class="stat"><span>Pre-token protocols</span><b>' + DATA.pretoken_size + '</b></div>' +
      '<div class="stat"><span>On the board</span><b>' + rows.length + '</b></div>' +
      '<div class="stat"><span>Watchlist covered</span><b>' + watchCount + ' / ' + DATA.watchlist_size + '</b></div>' +
      '<div class="stat"><span>Board TVL</span><b>' + fmtUsd(totalTvl) + '</b></div>' +
      '<div class="stat"><span>Total implied value</span><b>' + fmtUsd(totalImplied) + '</b></div>';
    document.getElementById('meta').textContent =
      'Snapshot as of ' + DATA.as_of + ' (watchlist floor ' + fmtUsd(DATA.floor_usd) + ' TVL). Model ' + model.name + '.';
    document.getElementById('status').innerHTML =
      '<b>Ranked board.</b> ' + rows.length + ' pre-token protocols by implied value. ' +
      'Rows marked WATCHLIST are the snapshot watchlist (the floor); the rest are the largest pre-token protocols below it. Click a row for its farm plan.';
  }

  function fillCategories() {
    var cats = [];
    rows.forEach(function (r) { if (cats.indexOf(r.category) === -1) cats.push(r.category); });
    cats.sort();
    var sel = document.getElementById('cat');
    cats.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c;
      sel.appendChild(o);
    });
  }

  function currentView() {
    var q = document.getElementById('q').value.trim().toLowerCase();
    var cat = document.getElementById('cat').value;
    var mintvl = Number(document.getElementById('mintvl').value) || 0;
    var watch = document.getElementById('watch').value;
    var sort = document.getElementById('sort').value;
    var view = rows.filter(function (r) {
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) === -1) return false;
      if (cat !== 'all' && r.category !== cat) return false;
      if (r.tvl_usd < mintvl) return false;
      if (watch === 'yes' && !r.on_watchlist) return false;
      if (watch === 'no' && r.on_watchlist) return false;
      return true;
    });
    view.sort(function (a, b) {
      if (sort === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (sort === 'change') return (b.change_7d || 0) - (a.change_7d || 0);
      if (sort === 'age') return (b.age_days || 0) - (a.age_days || 0);
      return a.rank - b.rank;
    });
    return view;
  }

  function renderTable() {
    var view = currentView();
    var html = '';
    view.forEach(function (r) {
      var chgCls = (r.change_7d || 0) >= 0 ? 'up' : 'down';
      html += '<tr data-slug="' + esc(r.slug) + '"' + (selected === r.slug ? ' class="sel"' : '') + '>' +
        '<td>' + r.rank + '</td>' +
        '<td><span class="nm">' + esc(r.name) + '</span>' + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="sl">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td>' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="' + chgCls + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td>' + fmtAge(r.age_days) + '</td>' +
        '<td><b>' + fmtUsd(r.implied_value_usd) + '</b></td></tr>';
    });
    document.getElementById('rows').innerHTML = html || '<tr><td colspan="7">No protocols match these filters. Try widening them.</td></tr>';
    document.getElementById('count').textContent = 'Showing ' + view.length + ' of ' + rows.length + ' protocols.';
    var trs = document.querySelectorAll('#rows tr[data-slug]');
    trs.forEach(function (tr) {
      tr.addEventListener('click', function () { selectRow(tr.getAttribute('data-slug')); });
    });
  }

  function selectRow(slug) {
    selected = slug;
    var r = rows.filter(function (x) { return x.slug === slug; })[0];
    renderTable();
    if (!r) return;
    var check = impliedOf(r);
    var steps = r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    document.getElementById('detail').innerHTML =
      '<h2>' + esc(r.name) + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="slug">' + esc(r.slug) + ' · rank #' + r.rank + ' of ' + rows.length + '</div>' +
      '<div class="kv">' +
        '<span>Implied value</span><b>' + fmtFull(r.implied_value_usd) + '</b>' +
        '<span>TVL</span><b>' + fmtFull(r.tvl_usd) + '</b>' +
        '<span>7d TVL change</span><b class="' + ((r.change_7d || 0) >= 0 ? 'up' : 'down') + '">' + fmtPct(r.change_7d) + '</b>' +
        '<span>Category</span><b>' + esc(r.category) + '</b>' +
        '<span>Chains</span><b>' + esc(r.chains.join(', ') || 'n/a') + '</b>' +
        '<span>Age at snapshot</span><b>' + fmtAge(r.age_days) + '</b>' +
      '</div>' +
      '<h3>Model check</h3>' +
      '<p class="formula">implied = ' + fmtFull(r.tvl_usd) + ' x ' + model.tvl_share + ' x momentum x maturity x breadth = ' + fmtFull(check) +
      (check === r.implied_value_usd ? ' (matches board.json)' : ' (board: ' + fmtFull(r.implied_value_usd) + ')') + '</p>' +
      '<h3>How to farm it</h3><ol>' + steps + '</ol>' +
      '<p class="note">Research only: farming costs gas and time, points may never convert to a token, and any future token can be worth zero. Verify the protocol, its audits and its official channels before depositing anything.</p>';
  }

  function applyHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = {};
    hash.split('&').forEach(function (pair) {
      var kv = pair.split('=');
      if (kv.length === 2) params[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1]);
    });
    if (params.q) document.getElementById('q').value = params.q;
    if (params.cat) document.getElementById('cat').value = params.cat;
    if (params.watch) document.getElementById('watch').value = params.watch;
    if (params.mintvl) document.getElementById('mintvl').value = params.mintvl;
    if (params.sort) document.getElementById('sort').value = params.sort;
    renderTable();
    if (params.slug) selectRow(params.slug);
  }

  document.getElementById('reset').addEventListener('click', function () {
    document.getElementById('q').value = '';
    document.getElementById('cat').value = 'all';
    document.getElementById('mintvl').value = '0';
    document.getElementById('watch').value = 'all';
    document.getElementById('sort').value = 'rank';
    renderTable();
  });
  ['q', 'cat', 'mintvl', 'watch', 'sort'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', renderTable);
    document.getElementById(id).addEventListener('change', renderTable);
  });

  renderStats();
  fillCategories();
  renderTable();
  applyHash();
})();

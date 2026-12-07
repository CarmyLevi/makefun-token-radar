// Token Radar dashboard v2: renders window.RADAR (written by main.ts as data.js
// beside dashboard/). Static and offline: no network calls anywhere. The board
// ranks pre-token protocols by expected value (launch value stepped down by
// token odds), with verdicts, an integrity strip, a held-out model card, lanes
// accounting for every snapshot protocol, a model sandbox that re-ranks live,
// and a detail view with a value waterfall, odds breakdown, size curve and
// costed farm plan. Deep links: #slug=<slug> opens a detail; #q=, #cat=,
// #verdict=, #watch= preset filters.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var rows = DATA.rows;
  var model = DATA.model;
  var selected = null;
  var sandbox = { share: model.tvl_share, mom: model.momentum_weight, oddsOn: true };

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

  // Recompute a row under the sandbox parameters with the same formula main.ts
  // used, so the sandbox and the board can never silently disagree.
  function launchOf(r, share, momW) {
    var change = r.change_7d === null || r.change_7d === undefined ? 0
      : Math.min(model.momentum_cap, Math.max(model.momentum_floor, r.change_7d));
    var momentum = 1 + (change / 100) * momW;
    var age = r.age_days === null || r.age_days === undefined ? model.unknown_age_days : r.age_days;
    var maturity = model.maturity_base + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var breadth = 1 + Math.min(r.chains.length, model.chain_cap) * model.chain_bonus;
    return { value: Math.max(1, Math.round(r.tvl_usd * share * momentum * maturity * breadth)), momentum: momentum, maturity: maturity, breadth: breadth };
  }
  function expectedOf(r) {
    var launch = launchOf(r, sandbox.share, sandbox.mom).value;
    return sandbox.oddsOn ? Math.max(1, Math.round(launch * r.token_odds)) : launch;
  }

  function renderStats() {
    var totalTvl = rows.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var totalExpected = rows.reduce(function (s, r) { return s + r.implied_value_usd; }, 0);
    var watchCount = rows.filter(function (r) { return r.on_watchlist; }).length;
    var farmCount = rows.filter(function (r) { return r.verdict === 'FARM'; }).length;
    document.getElementById('stats').innerHTML =
      '<div class="stat"><span>Protocols in snapshot</span><b>' + DATA.universe_size + '</b></div>' +
      '<div class="stat"><span>Pre-token protocols</span><b>' + DATA.pretoken_size + '</b></div>' +
      '<div class="stat"><span>On the board</span><b>' + rows.length + '</b></div>' +
      '<div class="stat"><span>Watchlist covered</span><b>' + watchCount + ' / ' + DATA.watchlist_size + '</b></div>' +
      '<div class="stat"><span>FARM verdicts</span><b>' + farmCount + '</b></div>' +
      '<div class="stat"><span>Total expected value</span><b>' + fmtUsd(totalExpected) + '</b></div>';
    var mc = DATA.model_card;
    document.getElementById('integrity').innerHTML =
      '<b>Integrity:</b> watchlist ' + watchCount + '/' + DATA.watchlist_size + ' covered · ' +
      DATA.universe_size + ' protocols accounted for (' + rows.length + ' ranked + ' + DATA.below_board_size + ' pre-token below the board + ' + DATA.excluded_size + ' wrapped/staked/bridged products never ranked + ' + DATA.live_size + ' live-token set aside) · ' +
      'odds model held-out Brier ' + mc.brier_model + ' vs naive baseline ' + mc.brier_baseline + ' · deterministic: same snapshot, same bytes.';
    document.getElementById('meta').textContent =
      'Snapshot as of ' + DATA.as_of + ' (watchlist floor ' + fmtUsd(DATA.floor_usd) + ' TVL). Model ' + model.name + '.';
    document.getElementById('status').innerHTML =
      '<b>Ranked board.</b> ' + rows.length + ' pre-token protocols by expected value (launch value x token odds). ' +
      'Verdicts: FARM = top expected value with decent odds, WATCH = promising, WAIT = sharp 7d drop, SKIP = expected value too small to chase. Click a row for its waterfall and farm plan.';
    var liveNames = DATA.lanes.live_top.map(function (p) { return esc(p.name) + ' (' + fmtUsd(p.mcap_usd) + ')'; }).join(', ');
    document.getElementById('lanes').innerHTML =
      '<b>Every protocol accounted for.</b> Ranked lane: ' + rows.length + ' pre-token protocols above. ' +
      'Below-the-board lane: ' + DATA.below_board_size + ' pre-token protocols with smaller expected value. ' +
      'Never-ranked lane: ' + DATA.excluded_size + ' wrapped, staked or bridged products of tokens that already trade, plus exchange products — not launches still to come. ' +
      'Live-token lane (set aside, token already trades): ' + DATA.live_size + ' protocols; largest by market cap: ' + liveNames + '.';
    var abl = mc.ablation.map(function (a) {
      return a.term + ' ' + (a.helps ? 'kept' : 'dropped') + ' (Brier without it: ' + a.brier_without + ')';
    }).join(' · ');
    document.getElementById('modelcard').innerHTML =
      '<b>Model card (held-out).</b> Category base rates fitted on ' + mc.fit_size + ' protocols, scored on ' + mc.holdout_size + ' held out. ' +
      'Odds model Brier ' + mc.brier_model + ' vs constant-rate baseline ' + mc.brier_baseline + ' (lower is better). ' +
      'Terms that fail the held-out ablation are dropped from the final scoring: ' + abl + '.';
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
    var verdict = document.getElementById('verdict').value;
    var mintvl = Number(document.getElementById('mintvl').value) || 0;
    var watch = document.getElementById('watch').value;
    var sort = document.getElementById('sort').value;
    var view = rows.filter(function (r) {
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) === -1) return false;
      if (cat !== 'all' && r.category !== cat) return false;
      if (verdict !== 'all' && r.verdict !== verdict) return false;
      if (r.tvl_usd < mintvl) return false;
      if (watch === 'yes' && !r.on_watchlist) return false;
      if (watch === 'no' && r.on_watchlist) return false;
      return true;
    });
    view.sort(function (a, b) {
      if (sort === 'tvl') return b.tvl_usd - a.tvl_usd;
      if (sort === 'odds') return b.token_odds - a.token_odds;
      if (sort === 'change') return (b.change_7d || 0) - (a.change_7d || 0);
      if (sort === 'age') return (b.age_days || 0) - (a.age_days || 0);
      return expectedOf(b) - expectedOf(a);
    });
    return view;
  }

  function renderTable() {
    var view = currentView();
    var html = '';
    view.forEach(function (r, i) {
      var chgCls = (r.change_7d || 0) >= 0 ? 'up' : 'down';
      var oddsPct = Math.round(r.token_odds * 100);
      html += '<tr data-slug="' + esc(r.slug) + '"' + (selected === r.slug ? ' class="sel"' : '') + '>' +
        '<td>' + (i + 1) + '</td>' +
        '<td><span class="nm">' + esc(r.name) + '</span>' + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="sl">' + esc(r.slug) + ' · board #' + r.rank + '</span></td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td>' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="' + chgCls + '">' + fmtPct(r.change_7d) + '</td>' +
        '<td>' + oddsPct + '%<div class="oddsbar"><i style="width:' + oddsPct + '%"></i></div></td>' +
        '<td><b>' + fmtUsd(expectedOf(r)) + '</b></td>' +
        '<td><span class="vbadge v-' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    });
    document.getElementById('rows').innerHTML = html || '<tr><td colspan="8">No protocols match these filters. Try widening them.</td></tr>';
    document.getElementById('count').textContent = 'Showing ' + view.length + ' of ' + rows.length + ' protocols.' +
      (sandbox.share !== model.tvl_share || sandbox.mom !== model.momentum_weight || !sandbox.oddsOn ? ' Sandbox parameters active: ranking recomputed live.' : '');
    var trs = document.querySelectorAll('#rows tr[data-slug]');
    trs.forEach(function (tr) {
      tr.addEventListener('click', function () { selectRow(tr.getAttribute('data-slug')); });
    });
  }

  // Size curve: log TVL (x) against expected value (y) for same-category peers,
  // the selected protocol marked. Pure SVG from the board's own figures.
  function sizeCurve(r) {
    var peers = rows.filter(function (x) { return x.category === r.category; });
    if (peers.length < 3) peers = rows;
    var w = 340, h = 150, pad = 26;
    var xs = peers.map(function (x) { return Math.log10(Math.max(x.tvl_usd, 1)); });
    var ys = peers.map(function (x) { return Math.log10(Math.max(x.implied_value_usd, 1)); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    function px(x) { return pad + (x - x0) / Math.max(x1 - x0, 0.001) * (w - pad * 2); }
    function py(y) { return h - pad - (y - y0) / Math.max(y1 - y0, 0.001) * (h - pad * 2); }
    var dots = peers.map(function (x) {
      var sel = x.slug === r.slug;
      return '<circle cx="' + px(Math.log10(Math.max(x.tvl_usd, 1))).toFixed(1) + '" cy="' + py(Math.log10(Math.max(x.implied_value_usd, 1))).toFixed(1) + '" r="' + (sel ? 5 : 2.5) + '" fill="' + (sel ? '#fbbf24' : '#38bdf8') + '" opacity="' + (sel ? 1 : 0.55) + '"/>';
    }).join('');
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Size curve">' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#0e1728"/>' + dots +
      '<text x="' + pad + '" y="' + (h - 6) + '" fill="#93a5c2" font-size="9">TVL (log) →</text>' +
      '<text x="4" y="12" fill="#93a5c2" font-size="9">expected value (log)</text></svg>' +
      '<p class="note">' + esc(r.name) + ' (gold) among ' + peers.length + ' ' + esc(r.category) + ' peers on the board.</p>';
  }

  function selectRow(slug) {
    selected = slug;
    var r = rows.filter(function (x) { return x.slug === slug; })[0];
    renderTable();
    if (!r) return;
    var L = launchOf(r, model.tvl_share, model.momentum_weight);
    var p = r.odds_parts;
    var steps = r.farm_plan.map(function (s) {
      return '<li>' + esc(s.text) + '<br><span class="ct">Est. cost: ' + esc(s.cost) + ' · time: ' + esc(s.time) + '</span></li>';
    }).join('');
    var perHour = r.farm_hours > 0 ? fmtUsd(r.implied_value_usd / r.farm_hours) : 'n/a';
    document.getElementById('detail').innerHTML =
      '<h2>' + esc(r.name) + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') + ' <span class="vbadge v-' + r.verdict + '">' + r.verdict + '</span></h2>' +
      '<div class="slug">' + esc(r.slug) + ' · board rank #' + r.rank + ' of ' + rows.length + '</div>' +
      '<div class="kv">' +
        '<span>Expected value</span><b>' + fmtFull(r.implied_value_usd) + '</b>' +
        '<span>Launch value</span><b>' + fmtFull(r.launch_value_usd) + '</b>' +
        '<span>Token odds</span><b>' + Math.round(r.token_odds * 100) + '%</b>' +
        '<span>TVL</span><b>' + fmtFull(r.tvl_usd) + '</b>' +
        '<span>7d TVL change</span><b class="' + ((r.change_7d || 0) >= 0 ? 'up' : 'down') + '">' + fmtPct(r.change_7d) + '</b>' +
        '<span>Category</span><b>' + esc(r.category) + '</b>' +
        '<span>Chains</span><b>' + esc(r.chains.join(', ') || 'n/a') + '</b>' +
        '<span>Age at snapshot</span><b>' + fmtAge(r.age_days) + '</b>' +
      '</div>' +
      '<h3>Value waterfall</h3><div class="wf">' +
        '<div><span>TVL</span><b>' + fmtFull(r.tvl_usd) + '</b></div>' +
        '<div><span>x TVL share ' + model.tvl_share + '</span><b>' + fmtFull(r.tvl_usd * model.tvl_share) + '</b></div>' +
        '<div><span>x momentum ' + L.momentum.toFixed(3) + '</span><b>' + fmtFull(r.tvl_usd * model.tvl_share * L.momentum) + '</b></div>' +
        '<div><span>x maturity ' + L.maturity.toFixed(3) + '</span><b>' + fmtFull(r.tvl_usd * model.tvl_share * L.momentum * L.maturity) + '</b></div>' +
        '<div><span>x breadth ' + L.breadth.toFixed(3) + ' = launch value</span><b>' + fmtFull(L.value) + (L.value === r.launch_value_usd ? ' ✓' : '') + '</b></div>' +
        '<div><span>x token odds ' + Math.round(r.token_odds * 100) + '% = expected value</span><b>' + fmtFull(r.implied_value_usd) + '</b></div>' +
      '</div>' +
      '<h3>Odds breakdown (log-odds)</h3><div class="wf">' +
        '<div><span>Category base rate</span><b>' + Math.round(p.base_rate * 100) + '%</b></div>' +
        '<div><span>Age term</span><b>' + (p.age >= 0 ? '+' : '') + p.age.toFixed(2) + '</b></div>' +
        '<div><span>Size term</span><b>' + (p.size >= 0 ? '+' : '') + p.size.toFixed(2) + '</b></div>' +
        '<div><span>Momentum term</span><b>' + (p.momentum >= 0 ? '+' : '') + p.momentum.toFixed(2) + '</b></div>' +
        '<div><span>Breadth term</span><b>' + (p.breadth >= 0 ? '+' : '') + p.breadth.toFixed(2) + '</b></div>' +
      '</div>' +
      '<h3>Size curve</h3>' + sizeCurve(r) +
      '<h3>Costed farm plan</h3><ol>' + steps + '</ol>' +
      '<p class="note">Plan totals (estimates): about ' + fmtFull(r.farm_cost_usd) + ' all-in and ' + r.farm_hours + ' hours over the first season, for an expected value of ' + fmtFull(r.implied_value_usd) + ' (' + perHour + ' per hour at full capture, before any airdrop dilution). Research only: points may never convert, and any future token can be worth zero. Verify audits and official channels before depositing.</p>';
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
    if (params.verdict) document.getElementById('verdict').value = params.verdict;
    if (params.watch) document.getElementById('watch').value = params.watch;
    if (params.mintvl) document.getElementById('mintvl').value = params.mintvl;
    if (params.sort) document.getElementById('sort').value = params.sort;
    renderTable();
    if (params.slug) selectRow(params.slug);
  }

  document.getElementById('reset').addEventListener('click', function () {
    document.getElementById('q').value = '';
    document.getElementById('cat').value = 'all';
    document.getElementById('verdict').value = 'all';
    document.getElementById('mintvl').value = '0';
    document.getElementById('watch').value = 'all';
    document.getElementById('sort').value = 'rank';
    renderTable();
  });
  ['q', 'cat', 'verdict', 'mintvl', 'watch', 'sort'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', renderTable);
    document.getElementById(id).addEventListener('change', renderTable);
  });
  document.getElementById('s-share').addEventListener('input', function (e) {
    sandbox.share = Number(e.target.value) / 100;
    document.getElementById('s-share-v').textContent = e.target.value + '%';
    renderTable();
  });
  document.getElementById('s-mom').addEventListener('input', function (e) {
    sandbox.mom = Number(e.target.value) / 100;
    document.getElementById('s-mom-v').textContent = e.target.value + '%';
    renderTable();
  });
  document.getElementById('s-odds').addEventListener('change', function (e) {
    sandbox.oddsOn = e.target.value === 'on';
    renderTable();
  });

  renderStats();
  fillCategories();
  renderTable();
  applyHash();
})();

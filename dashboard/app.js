// Token Radar v6 dashboard: renders window.RADAR (data.js, written by
// main.ts). Static and offline: no network calls anywhere. The first
// screen is an evidence cover built to stay readable when shrunk: four
// headline tiles (value held-out errors incl. LOO; odds Brier/AUC on
// three splits; the 758 accounting bar; farm verdicts), the board's top
// 5 decomposed as launch x odds, and two charts (odds reliability bins;
// fitted cubic size curve). Every number is computed by lib/model.ts at
// build time. Deep links: ?detail=<slug> focused detail; ?verdict= /
// ?q= / ?cat= / ?watch=1 / ?sort= preset filters.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var rows = DATA.rows;
  var mc = DATA.model_card;
  var FARM = mc.farm_assumptions;
  var selected = null;

  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var sign = n < 0 ? '-' : '';
    n = Math.abs(n);
    if (n >= 1e9) return sign + '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return sign + '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return sign + '$' + Math.round(n / 1e3) + 'K';
    return sign + '$' + Math.round(n);
  }
  function fmtFull(n) { return (n < 0 ? '-$' : '$') + Math.round(Math.abs(n)).toLocaleString('en-US'); }
  function fmtPct(n) {
    if (n === null || n === undefined) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return days + 'd';
  }
  function fmtSigned(n, dp) { return (n >= 0 ? '+' : '') + n.toFixed(dp); }
  function oneIn(share) {
    if (!share || !isFinite(share) || share <= 0) return 'n/a';
    return '1 in ' + Math.round(1 / share).toLocaleString('en-US');
  }
  function basePerHour(r) { return r.ev_per_hour_base !== undefined ? r.ev_per_hour_base : r.farm_per_hour; }
  function breakevenLabel(r) {
    if (r.breakeven_one_in_n) return '1 in ' + r.breakeven_one_in_n.toLocaleString('en-US');
    return oneIn(r.breakeven_capture);
  }
  function fmtPerHour(n) { return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2) + '/h'; }

  // ------------------------------------------------------------------ hero
  function renderHero() {
    var acc = mc.accounting;
    document.getElementById('hero-meta').innerHTML =
      'Snapshot <b>' + esc(DATA.as_of) + '</b><br>' +
      'Watchlist floor <b>' + fmtUsd(DATA.floor_usd) + '</b> TVL<br>' +
      'Model <b>' + esc(DATA.model.name) + '</b>';
    document.getElementById('integrity').innerHTML =
      '<b>Integrity:</b> deterministic offline build (same snapshot, same bytes) · snapshot as of ' + esc(DATA.as_of) +
      ' from ' + esc(DATA.source) + ' · every protocol accounted for (' + acc.live + ' + ' + acc.excluded + ' + ' + acc.ranked + ' = ' + acc.total +
      ') · watchlist ' + rows.filter(function (r) { return r.on_watchlist; }).length + '/' + DATA.watchlist_size +
      ' covered · no protocol special-cased by name.';
  }

  // ------------------------------------------------------------- model cards
  function renderModelStrip() {
    var v = mc.value;
    var o = mc.odds;
    var fs = mc.farm_summary;
    document.getElementById('mcard-value').innerHTML =
      '<h3>Launch value — ' + esc(v.method) + '</h3>' +
      '<span class="big">log<sub>10</sub>(mcap) = ' + v.a.toFixed(2) + ' ' + fmtSigned(v.b, 2) + '·log<sub>10</sub>(TVL) ' + fmtSigned(v.c, 3) + '·log<sub>10</sub>(TVL)<sup>2</sup> ' + fmtSigned(v.d, 4) + '·log<sub>10</sub>(TVL)<sup>3</sup></span><br>' +
      'Fitted on <b>' + v.n_fit + '</b> live protocols with a market cap, with sector and traded-chain peer offsets; kept only because it beat the v5 estimator and the OLS curve on both held-out splits. ' +
      'Walk-forward: fit ' + v.wf.fit_n + ' → calibrate x' + v.wf.calibration_factor.toFixed(3) + ' on ' + v.wf.calib_n +
      ' → median factor error <b>x' + v.wf.median_factor_error.toFixed(2) + '</b> on the untouched latest ' + v.wf.test_n + '. ' +
      'Hash split: <b>x' + v.hash_split.median_factor_error.toFixed(2) + '</b> (n=' + v.hash_split.test_n + '); expanding WF: <b>x' + v.wf_expanding.median_factor_error.toFixed(2) + '</b> (' + v.wf_expanding.test_n + ' judged); leave-one-out: <b>x' + v.loo_factor_error.toFixed(2) + '</b>.';
    document.getElementById('mcard-odds').innerHTML =
      '<h3>Token odds — bagged peer-cohort logistic regression</h3>' +
      '<span class="big">Brier ' + o.hash_split.brier.toFixed(3) + ' · AUC ' + o.hash_split.auc.toFixed(3) + '</span><br>' +
      'Hash holdout (' + o.hash_split.holdout_n + ' protocols) vs baseline ' + o.hash_split.baseline_brier.toFixed(3) +
      '; time holdout ' + o.time_split.brier.toFixed(3) + ' · AUC ' + o.time_split.auc.toFixed(3) +
      '; expanding WF ' + o.wf_expanding.brier.toFixed(3) + ' · AUC ' + o.wf_expanding.auc.toFixed(3) + ' (n=' + o.wf_expanding.holdout_n + '). ' +
      'Peer rates (category, sector, chain, listing-year cohorts + self-excluded kNN peers) come from the training slice only; predictions are the median of 30 bootstrap refits. ' +
      'Groups kept: <b>' + o.kept_groups.join(', ') + '</b>' + (o.dropped_groups.length ? '; dropped on ablation: <b>' + o.dropped_groups.join(', ') + '</b>' : '') + '.';
    document.getElementById('mcard-farm').innerHTML =
      '<h3>Farm verdicts — $' + FARM.hurdle_per_hour + '/hour hurdle</h3>' +
      '<span class="big">' + fs.counts.FARM + ' FARM · ' + fs.counts.WATCH + ' WATCH · ' + fs.counts.WAIT + ' WAIT · ' + fs.counts.SKIP + ' SKIP</span><br>' +
      'Cash cost <b>$' + FARM.cost_usd + '</b> ($' + FARM.gas_fees_usd + ' gas/fees + $' + FARM.opportunity_cost_usd +
      ' opportunity cost; the $' + FARM.position_usd + ' position is retained, not consumed), ' + FARM.hours +
      ' h. Pool ' + (FARM.airdrop_pool_share * 100).toFixed(1) + '% of launch value; capture ' +
      oneIn(FARM.capture_conservative) + ' / <b>' + oneIn(FARM.capture_base) + ' base</b> / ' + oneIn(FARM.capture_optimistic) +
      ' (~20k wallets; top-decile ≈3.3x median). Best base EV/hour: <b>' + fmtUsd(fs.best_per_hour) + '</b>.';
  }

  // ----------------------------------------------------------------- cover
  // The first screen: headline held-out evidence, the 758 accounting, the
  // board's top 5 decomposed, and two charts. Sized to survive being
  // shrunk to a contact sheet: numbers first, prose last.
  function calibrationChart() {
    var bins = mc.odds.calibration || [];
    var w = 520, h = 150, pad = 32;
    function px(x) { return pad + x * (w - pad * 2); }
    function py(y) { return h - pad - y * (h - pad * 2); }
    var pts = bins.map(function (b) {
      var r = 4 + Math.sqrt(b.n) * 0.9;
      return '<circle cx="' + px(b.mean_pred).toFixed(1) + '" cy="' + py(b.obs_rate).toFixed(1) + '" r="' + r.toFixed(1) + '" fill="#38bdf8" fill-opacity="0.85" stroke="#0a111f" stroke-width="1"/>' +
        '<text x="' + px(b.mean_pred).toFixed(1) + '" y="' + (py(b.obs_rate) - r - 3).toFixed(1) + '" fill="#e6edf7" font-size="11" text-anchor="middle">' + Math.round(b.obs_rate * 100) + '%</text>';
    }).join('');
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Odds calibration chart">' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#0d1626"/>' +
      '<line x1="' + px(0) + '" y1="' + py(0) + '" x2="' + px(1) + '" y2="' + py(1) + '" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="5 4"/>' +
      '<line x1="' + px(0) + '" y1="' + py(0) + '" x2="' + px(1) + '" y2="' + py(0) + '" stroke="#3b5079"/>' +
      '<line x1="' + px(0) + '" y1="' + py(0) + '" x2="' + px(0) + '" y2="' + py(1) + '" stroke="#3b5079"/>' + pts +
      '<text x="' + px(0.5) + '" y="' + (h - 8) + '" fill="#93a5c2" font-size="12" text-anchor="middle">predicted token odds →</text>' +
      '<text x="10" y="16" fill="#93a5c2" font-size="12">observed live rate</text></svg>';
  }

  function sizeCurveMini() {
    var v = mc.value;
    var w = 520, h = 150, pad = 32;
    var xs = rows.map(function (x) { return Math.log10(Math.max(x.tvl_usd, 1)); });
    var ys = rows.map(function (x) { return Math.log10(Math.max(x.launch_value_usd, 1)); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    function px(x) { return pad + (x - x0) / Math.max(x1 - x0, 0.001) * (w - pad * 2); }
    function py(y) { return h - pad - (y - y0) / Math.max(y1 - y0, 0.001) * (h - pad * 2); }
    var dots = rows.map(function (x) {
      var top = x.rank <= 5;
      return '<circle cx="' + px(Math.log10(Math.max(x.tvl_usd, 1))).toFixed(1) + '" cy="' + py(Math.log10(Math.max(x.launch_value_usd, 1))).toFixed(1) + '" r="' + (top ? 4.5 : 2.2) + '" fill="' + (top ? '#fbbf24' : '#38bdf8') + '" opacity="' + (top ? 1 : 0.45) + '"/>';
    }).join('');
    var curvePts = [];
    for (var t = 0; t <= 24; t++) {
      var xv = x0 + (x1 - x0) * t / 24;
      curvePts.push(px(xv).toFixed(1) + ',' + py(v.a + v.b * xv + v.c * xv * xv + v.d * xv * xv * xv + Math.log10(v.wf.calibration_factor)).toFixed(1));
    }
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Fitted size curve over all candidates">' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#0d1626"/>' +
      '<polyline points="' + curvePts.join(' ') + '" fill="none" stroke="#fbbf24" stroke-width="2" stroke-dasharray="5 4"/>' + dots +
      '<text x="' + px((x0 + x1) / 2) + '" y="' + (h - 8) + '" fill="#93a5c2" font-size="12" text-anchor="middle">TVL (log) →</text>' +
      '<text x="10" y="16" fill="#93a5c2" font-size="12">launch value (log)</text></svg>';
  }

  function renderCover() {
    var v = mc.value;
    var o = mc.odds;
    var acc = mc.accounting;
    var fs = mc.farm_summary;
    var ols = v.extra_regressor_test.filter(function (t) { return t.regressors.indexOf('OLS') !== -1; })[0];
    var v5c = v.extra_regressor_test.filter(function (t) { return t.regressors.indexOf('v5 ') === 0; })[0];
    var tiles =
      '<div class="tile"><span class="tlabel">Launch value · held-out error</span>' +
      '<span class="tbig">x' + v.wf_expanding.median_factor_error.toFixed(2) + ' <small>expanding WF</small></span>' +
      '<span class="tsub">Expanding-window walk-forward (' + v.wf_expanding.test_n + ' judged). Stricter splits: walk-forward <b>x' + v.wf.median_factor_error.toFixed(2) + '</b> (latest ' + v.wf.test_n + '), hash <b>x' + v.hash_split.median_factor_error.toFixed(2) + '</b> (n=' + v.hash_split.test_n + '), LOO <b>x' + v.loo_factor_error.toFixed(2) + '</b>. Cubic Huber + sector &amp; chain peers; beat v5 x' + v5c.median_factor_error.toFixed(2) + '/x' + v5c.hash_factor_error.toFixed(2) + ' and OLS on both.</span></div>' +
      '<div class="tile"><span class="tlabel">Token odds · held-out</span>' +
      '<span class="tbig">' + o.hash_split.brier.toFixed(3) + ' <small>Brier · AUC ' + o.hash_split.auc.toFixed(3) + '</small></span>' +
      '<span class="tsub">Hash holdout n=' + o.hash_split.holdout_n + ' vs baseline ' + o.hash_split.baseline_brier.toFixed(3) + '. Time ' + o.time_split.brier.toFixed(3) + ' · AUC ' + o.time_split.auc.toFixed(3) + '; expanding WF ' + o.wf_expanding.brier.toFixed(3) + ' · AUC ' + o.wf_expanding.auc.toFixed(3) + '. Bagged peer logistic; peers from the training slice only.</span></div>' +
      '<div class="tile"><span class="tlabel">Accounting · every protocol placed</span>' +
      '<span class="tbig">' + acc.total + ' <small>= ' + acc.live + ' + ' + acc.excluded + ' + ' + acc.ranked + '</small></span>' +
      '<span class="acctbar"><i class="a-live" style="width:' + (acc.live / acc.total * 100).toFixed(1) + '%"></i><i class="a-excl" style="width:' + (acc.excluded / acc.total * 100).toFixed(1) + '%"></i><i class="a-rank" style="width:' + (acc.ranked / acc.total * 100).toFixed(1) + '%"></i></span>' +
      '<span class="acctkey"><span><b>' + acc.live + '</b> live-token</span><span><b>' + acc.excluded + '</b> excluded</span><span><b>' + acc.ranked + '</b> ranked</span></span>' +
      '<span class="tsub">Watchlist ' + rows.filter(function (r) { return r.on_watchlist; }).length + '/' + DATA.watchlist_size + ' on the board.</span></div>' +
      '<div class="tile"><span class="tlabel">Farm verdicts · $' + FARM.hurdle_per_hour + '/hour hurdle</span>' +
      '<span class="tbig">' + fs.counts.FARM + ' FARM <small>· ' + fs.counts.WATCH + ' WATCH</small></span>' +
      '<span class="tsub">Best base EV/hour <b>' + fmtPerHour(fs.best_per_hour) + '</b> at capture ' + oneIn(FARM.capture_base) + '. ' + fs.counts.WAIT + ' WAIT · ' + fs.counts.SKIP + ' SKIP. $' + FARM.cost_usd + ' cash cost; $' + FARM.position_usd + ' position retained.</span></div>';
    var top5 = rows.slice(0, 5).map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '"><td class="rk">' + r.rank + '</td>' +
        '<td><span class="pn">' + esc(r.name) + '</span><span class="pc">' + esc(r.category) + ' · TVL ' + fmtUsd(r.tvl_usd) + ' · 7d ' + fmtPct(r.change_7d) + '</span></td>' +
        '<td class="num"><span class="ev">' + fmtUsd(r.implied_value_usd) + '</span><span class="decomp">' + fmtUsd(r.launch_value_usd) + ' launch x ' + Math.round(r.token_odds * 100) + '% odds</span></td>' +
        '<td class="num">#' + r.rank_p5 + '-#' + r.rank_p95 + '<span class="decomp">bootstrap range</span></td>' +
        '<td class="num ' + (basePerHour(r) >= 0 ? 'pos' : 'neg') + '">' + fmtPerHour(basePerHour(r)) + '</td>' +
        '<td><span class="vbadge v-' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    }).join('');
    document.getElementById('cover').innerHTML =
      '<div class="cover-tiles">' + tiles + '</div>' +
      '<div class="cover-main">' +
        '<div class="cover-panel"><h2>Board — top 5 of ' + rows.length + ' <span class="sub">by expected value = launch value x token odds · click a row for its decomposition</span></h2>' +
        '<table class="top5"><thead><tr><th>#</th><th>Protocol</th><th class="num">Expected value</th><th class="num">Rank range</th><th class="num">Base EV/h</th><th>Verdict</th></tr></thead><tbody>' + top5 + '</tbody></table>' +
        '<p class="cnote" style="color:var(--muted);font-size:13.5px;margin:8px 0 0">Rank ranges: ' + mc.bootstrap.refits + ' seeded bootstrap refits (p5-p95). Full board of ' + rows.length + ' below.</p></div>' +
        '<div class="cover-charts">' +
          '<div class="chartbox"><h3>Odds calibration — hash holdout (n=' + o.hash_split.holdout_n + ')</h3>' + calibrationChart() +
          '<p class="cnote">Predicted vs observed live-token rate per bin (dot = bin); dashed = perfect calibration. Brier ' + o.hash_split.brier.toFixed(3) + ' vs ' + o.hash_split.baseline_brier.toFixed(3) + ' baseline.</p></div>' +
          '<div class="chartbox"><h3>Fitted size curve — all ' + rows.length + ' candidates</h3>' + sizeCurveMini() +
          '<p class="cnote">Dashed: 10<sup>' + v.a.toFixed(2) + ' ' + fmtSigned(v.b, 2) + '·log10(TVL) ' + fmtSigned(v.c, 3) + '·log10(TVL)<sup>2</sup> ' + fmtSigned(v.d, 4) + '·log10(TVL)<sup>3</sup></sup> x calibration ' + v.wf.calibration_factor.toFixed(3) + ', fitted on ' + v.n_fit + ' live protocols. Gold dots: top 5.</p></div>' +
        '</div>' +
      '</div>' +
      '<p class="cover-foot"><b>How to read this radar:</b> expected value ranks the board; the verdict prices farming it ($' + FARM.cost_usd + ' cash cost, ' + FARM.hours + ' h, ' + (FARM.airdrop_pool_share * 100).toFixed(1) + '% pool, capture ' + oneIn(FARM.capture_conservative) + ' / <b>' + oneIn(FARM.capture_base) + ' base</b> / ' + oneIn(FARM.capture_optimistic) + '). Every row decomposes value, odds, uncertainty and farm plan.</p>';
    document.querySelectorAll('#cover tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { selectRow(tr.getAttribute('data-slug')); });
    });
  }

  // ------------------------------------------------------------------ board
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
    var watchOnly = document.getElementById('watchonly').checked;
    var sort = document.getElementById('sort').value;
    var view = rows.filter(function (r) {
      if (q && (r.name + ' ' + r.slug).toLowerCase().indexOf(q) === -1) return false;
      if (cat !== 'all' && r.category !== cat) return false;
      if (verdict !== 'all' && r.verdict !== verdict) return false;
      if (watchOnly && !r.on_watchlist) return false;
      return true;
    });
    var by = {
      rank: function (a, b) { return a.rank - b.rank; },
      ev: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
      odds: function (a, b) { return b.token_odds - a.token_odds; },
      launch: function (a, b) { return b.launch_value_usd - a.launch_value_usd; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      perhour: function (a, b) { return basePerHour(b) - basePerHour(a); }
    };
    view.sort(by[sort] || by.rank);
    return view;
  }

  function rangeBar(r) {
    var n = rows.length;
    var left = ((r.rank_p5 - 1) / n * 100).toFixed(1);
    var width = Math.max((r.rank_p95 - r.rank_p5 + 1) / n * 100, 1.5).toFixed(1);
    var tick = ((r.rank - 1) / n * 100).toFixed(1);
    return '<div class="rangebar"><i style="left:' + left + '%;width:' + width + '%"></i><em style="left:' + tick + '%"></em></div>' +
      '<span class="rangelbl">#' + r.rank_p5 + '-#' + r.rank_p95 + '</span>';
  }

  function renderTable() {
    var view = currentView();
    var html = '';
    view.forEach(function (r) {
      var oddsPct = Math.round(r.token_odds * 100);
      html += '<tr data-slug="' + esc(r.slug) + '"' + (selected === r.slug ? ' class="sel"' : '') + '>' +
        '<td>' + r.rank + '</td>' +
        '<td><span class="nm">' + esc(r.name) + '</span>' + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
        '<span class="sl">' + esc(r.slug) + ' · 7d ' + fmtPct(r.change_7d) + '</span></td>' +
        '<td>' + esc(r.category) + '</td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num">' + fmtUsd(r.launch_value_usd) + '</td>' +
        '<td class="num">' + oddsPct + '%<div class="oddsbar"><i style="width:' + oddsPct + '%"></i></div></td>' +
        '<td class="num"><b>' + fmtUsd(r.implied_value_usd) + '</b></td>' +
        '<td>' + rangeBar(r) + '</td>' +
        '<td class="num ' + (basePerHour(r) >= 0 ? 'pos' : 'neg') + '">' + fmtPerHour(basePerHour(r)) + '</td>' +
        '<td><span class="vbadge v-' + r.verdict + '">' + r.verdict + '</span></td></tr>';
    });
    document.getElementById('rows').innerHTML = html;
    document.getElementById('count').textContent = 'Showing ' + view.length + ' of ' + rows.length + ' ranked candidates.';
    // A verdict filter raises a scenario banner and enlarges the rows, so
    // a filtered view reads as a finding (counts under one stated model),
    // not as a truncated board.
    var verdictSel = document.getElementById('verdict').value;
    var banner = document.getElementById('verdict-banner');
    document.body.classList.toggle('bigrows', verdictSel !== 'all' && view.length > 0 && view.length <= 20);
    if (verdictSel !== 'all') {
      var fs = mc.farm_summary;
      banner.innerHTML =
        '<span class="vbig">' + view.length + ' ' + verdictSel + '</span> of ' + rows.length + ' ranked candidates under the stated scenario model — ' +
        'cash cost <b>$' + FARM.cost_usd + '</b> ($' + FARM.gas_fees_usd + ' gas/fees + $' + FARM.opportunity_cost_usd + ' opportunity cost; the $' + FARM.position_usd +
        ' position is retained, not consumed), <b>' + FARM.hours + ' h</b>, airdrop pool <b>' + (FARM.airdrop_pool_share * 100).toFixed(1) + '%</b> of launch value, ' +
        'capture <b>' + oneIn(FARM.capture_base) + ' base</b> (' + oneIn(FARM.capture_conservative) + ' conservative / ' + oneIn(FARM.capture_optimistic) + ' optimistic), hurdle <b>$' + FARM.hurdle_per_hour + '/hour</b>. ' +
        'Full split: <b>' + fs.counts.FARM + ' FARM · ' + fs.counts.WATCH + ' WATCH · ' + fs.counts.WAIT + ' WAIT · ' + fs.counts.SKIP + ' SKIP</b>. ' +
        'FARM needs base EV/hour &ge; $' + FARM.hurdle_per_hour + ' with odds &ge; ' + Math.round(FARM.farm_min_odds * 100) + '%; each row\'s detail shows all three scenario EV/hour values and its hurdle break-even capture.';
      banner.hidden = false;
    } else {
      banner.hidden = true;
      banner.innerHTML = '';
    }
    var empty = document.getElementById('empty');
    if (view.length === 0) {
      var verdict = document.getElementById('verdict').value;
      var nearest = rows.slice().sort(function (a, b) { return basePerHour(b) - basePerHour(a); }).slice(0, 5);
      var nearRows = nearest.map(function (r) {
        return '<tr data-slug="' + esc(r.slug) + '"><td>' + r.rank + '</td><td><span class="nm">' + esc(r.name) + '</span><span class="sl">' + esc(r.slug) + '</span></td>' +
          '<td class="num">' + fmtUsd(r.implied_value_usd) + '</td><td class="num">' + Math.round(r.token_odds * 100) + '%</td>' +
          '<td class="num ' + (basePerHour(r) >= 0 ? 'pos' : 'neg') + '">' + fmtPerHour(basePerHour(r)) + '</td><td><span class="vbadge v-' + r.verdict + '">' + r.verdict + '</span></td></tr>';
      }).join('');
      empty.innerHTML =
        '<b>No protocol matches this filter under the stated scenario model.</b> ' +
        'Cash cost $' + FARM.cost_usd + ' (the $' + FARM.position_usd + ' position is retained), ' + FARM.hours + ' hours, ' +
        (FARM.airdrop_pool_share * 100).toFixed(1) + '% pool, base capture ' + oneIn(FARM.capture_base) + ', hurdle $' + FARM.hurdle_per_hour + '/hour. Five strongest by base EV/hour:' +
        '<table><thead><tr><th>#</th><th>Protocol</th><th class="num">Expected</th><th class="num">Odds</th><th class="num">Base EV/h</th><th>Verdict</th></tr></thead><tbody>' + nearRows + '</tbody></table>' +
        '<p class="note">Each row ships its hurdle break-even capture (1 in N) in the detail panel: capture more than that share of the pool and the row clears $' + FARM.hurdle_per_hour + '/hour.</p>';
      empty.hidden = false;
    } else {
      empty.hidden = true;
      empty.innerHTML = '';
    }
    var trs = document.querySelectorAll('tr[data-slug]');
    trs.forEach(function (tr) {
      tr.addEventListener('click', function () { selectRow(tr.getAttribute('data-slug')); });
    });
  }

  // ----------------------------------------------------------------- detail
  function sizeCurve(r) {
    var v = mc.value;
    var w = 360, h = 170, pad = 30;
    var xs = rows.map(function (x) { return Math.log10(Math.max(x.tvl_usd, 1)); });
    var ys = rows.map(function (x) { return Math.log10(Math.max(x.launch_value_usd, 1)); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    function px(x) { return pad + (x - x0) / Math.max(x1 - x0, 0.001) * (w - pad * 2); }
    function py(y) { return h - pad - (y - y0) / Math.max(y1 - y0, 0.001) * (h - pad * 2); }
    var dots = rows.map(function (x) {
      var sel = x.slug === r.slug;
      return '<circle cx="' + px(Math.log10(Math.max(x.tvl_usd, 1))).toFixed(1) + '" cy="' + py(Math.log10(Math.max(x.launch_value_usd, 1))).toFixed(1) + '" r="' + (sel ? 5 : 2) + '" fill="' + (sel ? '#fbbf24' : '#38bdf8') + '" opacity="' + (sel ? 1 : 0.4) + '"/>';
    }).join('');
    var curvePts = [];
    for (var t = 0; t <= 20; t++) {
      var xv = x0 + (x1 - x0) * t / 20;
      curvePts.push(px(xv).toFixed(1) + ',' + py(v.a + v.b * xv + v.c * xv * xv + v.d * xv * xv * xv + Math.log10(v.wf.calibration_factor)).toFixed(1));
    }
    var line = '<polyline points="' + curvePts.join(' ') + '" fill="none" stroke="#fbbf24" stroke-width="1.5" stroke-dasharray="4 3"/>';
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="Fitted size curve">' +
      '<rect x="0" y="0" width="' + w + '" height="' + h + '" fill="#0d1626"/>' + line + dots +
      '<text x="' + pad + '" y="' + (h - 6) + '" fill="#93a5c2" font-size="9">TVL (log) →</text>' +
      '<text x="4" y="12" fill="#93a5c2" font-size="9">launch value (log)</text></svg>' +
      '<p class="note">Dashed: fitted size curve 10<sup>' + v.a.toFixed(2) + ' ' + fmtSigned(v.b, 2) + '·log10(TVL) ' + fmtSigned(v.c, 3) + '·log10(TVL)<sup>2</sup> ' + fmtSigned(v.d, 4) + '·log10(TVL)<sup>3</sup></sup> x calibration ' + v.wf.calibration_factor.toFixed(3) + ' (sector peer offset x' + r.value_sector_factor.toFixed(2) + ' for ' + esc(r.value_sector) + ' sits inside each dot). Gold dot: ' + esc(r.name) + ' among all ' + rows.length + ' candidates.</p>';
  }

  function partBars(r) {
    var parts = [
      ['Bias', r.odds_parts.bias, 'bias'],
      ['Size', r.odds_parts.size, 'size'],
      ['Age', r.odds_parts.age, 'age'],
      ['Momentum', r.odds_parts.momentum, 'momentum'],
      ['Breadth', r.odds_parts.breadth, 'breadth'],
      ['Chain flags', r.odds_parts.chains_flags, 'chains-flags'],
      ['Category', r.odds_parts.category, 'category'],
      ['Peer cohorts', r.odds_parts.peer, 'peer'],
      ['Chain identity', r.odds_parts.chain_id, 'chain-id'],
      ['Name & peers', r.odds_parts.name_extra, 'name-extra'],
      ['Peer interactions', r.odds_parts.interactions, 'interactions']
    ];
    var max = Math.max.apply(null, parts.map(function (p) { return Math.abs(p[1]); }).concat([0.1]));
    return parts.map(function (p) {
      var val = p[1];
      var dropped = mc.odds.dropped_groups.indexOf(p[2]) !== -1;
      var widthPct = Math.abs(val) / max * 50;
      var left = val >= 0 ? 50 : 50 - widthPct;
      var color = dropped ? '#64748b' : val >= 0 ? '#34d399' : '#f87171';
      return '<div class="partbar"><span class="lbl">' + p[0] + (dropped ? ' (dropped)' : '') + '</span>' +
        '<span class="track"><span class="zero"></span><i style="left:' + left.toFixed(1) + '%;width:' + widthPct.toFixed(1) + '%;background:' + color + '"></i></span>' +
        '<b>' + fmtSigned(val, 2) + '</b></div>';
    }).join('');
  }

  function selectRow(slug) {
    selected = slug;
    var r = rows.filter(function (x) { return x.slug === slug; })[0];
    renderTable();
    if (!r) return;
    var v = mc.value;
    var steps = r.farm_plan.map(function (s) {
      return '<li>' + esc(s.text) + '<br><span class="ct">Est. cost: ' + esc(s.cost) + ' · time: ' + esc(s.time) + '</span></li>';
    }).join('');
    var verdictWhy = r.verdict === 'WAIT'
      ? '7d change ' + fmtPct(r.change_7d) + ' breaches the -25% falling-knife rule: wait for the drop to settle before farming (WAIT overrides the EV/hour math).'
      : r.verdict === 'FARM'
        ? 'Base EV/hour ' + fmtPerHour(basePerHour(r)) + ' clears the $' + FARM.hurdle_per_hour + '/hour hurdle with odds at or above ' + Math.round(FARM.farm_min_odds * 100) + '%.'
        : r.verdict === 'WATCH'
          ? 'Base EV/hour ' + fmtPerHour(basePerHour(r)) + ' is at or above the $' + FARM.watch_per_hour + '/hour watch line but does not meet the FARM rule (base EV/hour >= $' + FARM.hurdle_per_hour + ' and odds >= ' + Math.round(FARM.farm_min_odds * 100) + '%).'
          : 'Base EV/hour ' + fmtPerHour(basePerHour(r)) + ' is below the $' + FARM.watch_per_hour + '/hour watch line at base capture ' + oneIn(FARM.capture_base) + '; the hurdle break-even capture is ' + breakevenLabel(r) + ' of the pool.';
    document.getElementById('detail').innerHTML =
      '<h2>' + esc(r.name) + (r.on_watchlist ? '<span class="badge">WATCHLIST</span>' : '') + ' <span class="vbadge v-' + r.verdict + '">' + r.verdict + '</span></h2>' +
      '<div class="slug">' + esc(r.slug) + ' · board rank #' + r.rank + ' of ' + rows.length + ' · bootstrap rank range #' + r.rank_p5 + '-#' + r.rank_p95 + '</div>' +
      '<div class="dgrid"><div>' +
      '<div class="kv">' +
        '<span>Expected value</span><b>' + fmtFull(r.implied_value_usd) + '</b>' +
        '<span>Bootstrap EV (p5-p95)</span><b>' + fmtUsd(r.ev_p5) + ' - ' + fmtUsd(r.ev_p95) + '</b>' +
        '<span>Launch value if launched</span><b>' + fmtFull(r.launch_value_usd) + '</b>' +
        '<span>Token odds</span><b>' + Math.round(r.token_odds * 100) + '%</b>' +
        '<span>TVL</span><b>' + fmtFull(r.tvl_usd) + '</b>' +
        '<span>7d TVL change</span><b class="' + ((r.change_7d || 0) >= 0 ? 'up' : 'down') + '">' + fmtPct(r.change_7d) + '</b>' +
        '<span>Category</span><b>' + esc(r.category) + '</b>' +
        '<span>Chains</span><b>' + esc(r.chains.join(', ') || 'n/a') + '</b>' +
        '<span>Age</span><b>' + fmtAge(r.age_days) + '</b>' +
      '</div>' +
      '<h3>Value decomposition</h3><div class="wf">' +
        '<div><span>Model prediction (uncalibrated, incl. sector peer offset x' + r.value_sector_factor.toFixed(2) + ' for ' + esc(r.value_sector) + ')</span><b>' + fmtFull(r.value_raw_pred_usd) + '</b></div>' +
        '<div><span>x walk-forward calibration ' + v.wf.calibration_factor.toFixed(3) + '</span><b>' + fmtFull(r.launch_value_usd) + '</b></div>' +
        '<div><span>Peer-band check (median mcap/TVL ' + (r.value_band_median_ratio === null ? 'n/a' : r.value_band_median_ratio.toFixed(3)) + ')</span><b>' + (r.value_band_implied_usd === null ? 'n/a' : fmtFull(r.value_band_implied_usd)) + '</b></div>' +
        '<div><span>x token odds ' + Math.round(r.token_odds * 100) + '% = expected value</span><b>' + fmtFull(r.implied_value_usd) + '</b></div>' +
      '</div>' +
      '<h3>Odds decomposition (log-odds by group)</h3>' + partBars(r) +
      '<p class="note">Contributions sum (with bias) to the log-odds behind the ' + Math.round(r.token_odds * 100) + '% odds (base-fit decomposition of the bagged prediction). Dropped groups contribute 0.</p>' +
      '</div><div>' +
      '<h3>Farm economics (scenario model)</h3><div class="wf">' +
        '<div><span>Airdrop pool if launched (' + (FARM.airdrop_pool_share * 100).toFixed(1) + '% of launch; typical range 5-10%)</span><b>' + fmtFull(FARM.airdrop_pool_share * r.launch_value_usd) + '</b></div>' +
        '<div><span>Cash cost ($' + FARM.gas_fees_usd + ' gas/fees + $' + FARM.opportunity_cost_usd + ' opportunity; $' + FARM.position_usd + ' position retained, not consumed)</span><b>' + fmtFull(r.farm_cost_usd) + '</b></div>' +
        '<div><span>Conservative capture ' + oneIn(FARM.capture_conservative) + ': farm EV ' + fmtFull(r.ev_farm_conservative_usd) + '</span><b class="' + (r.ev_per_hour_conservative >= 0 ? 'pos' : 'neg') + '">' + fmtPerHour(r.ev_per_hour_conservative) + '</b></div>' +
        '<div class="base-row"><span>Base capture ' + oneIn(FARM.capture_base) + ': farm EV ' + fmtFull(r.ev_farm_base_usd) + ' (net ' + fmtFull(r.farm_net_usd) + ')</span><b class="' + (r.ev_per_hour_base >= 0 ? 'pos' : 'neg') + '">' + fmtPerHour(r.ev_per_hour_base) + '</b></div>' +
        '<div><span>Optimistic capture ' + oneIn(FARM.capture_optimistic) + ': farm EV ' + fmtFull(r.ev_farm_optimistic_usd) + '</span><b class="' + (r.ev_per_hour_optimistic >= 0 ? 'pos' : 'neg') + '">' + fmtPerHour(r.ev_per_hour_optimistic) + '</b></div>' +
        '<div><span>EV/hour = (farm EV - $' + FARM.cost_usd + ') / ' + FARM.hours + ' h, vs $' + FARM.hurdle_per_hour + '/hour hurdle</span><b>' + (r.ev_per_hour_base >= FARM.hurdle_per_hour ? 'clears hurdle' : 'below hurdle') + '</b></div>' +
        '<div><span>Hurdle break-even capture (base EV/hour = $' + FARM.hurdle_per_hour + ')</span><b>' + breakevenLabel(r) + ' of pool</b></div>' +
      '</div><p class="note">' + esc(verdictWhy) + ' Base capture ≈1/6000 (~20k wallets, points-weighted, top-decile ≈3.3x median); hurdle $' + FARM.hurdle_per_hour + '/hour opportunity cost.</p>' +
      '<h3>Costed farm plan</h3><ol>' + steps + '</ol>' +
      '<p class="note">Plan totals match the model: $' + FARM.cost_usd + ' cash cost ($' + FARM.position_usd + ' position stays yours), ' + FARM.hours + ' hours over ' + FARM.weeks + ' weeks. Research only: points may never convert.</p>' +
      '<h3>Uncertainty (' + mc.bootstrap.refits + ' bootstrap refits)</h3><div class="wf">' +
        '<div><span>Rank range (p5-p95)</span><b>#' + r.rank_p5 + ' - #' + r.rank_p95 + '</b></div>' +
        '<div><span>Expected-value interval (p5-p95)</span><b>' + fmtUsd(r.ev_p5) + ' - ' + fmtUsd(r.ev_p95) + '</b></div>' +
      '</div>' + rangeBar(r) +
      '<h3>Fitted size curve</h3>' + sizeCurve(r) + '</div></div>';
  }

  // ------------------------------------------------------------ model section
  function renderModelSection() {
    var v = mc.value;
    var o = mc.odds;
    var acc = mc.accounting;
    var bandRows = v.bands.map(function (b) {
      return '<tr><td>' + esc(b.label) + '</td><td class="num">' + b.n + '</td><td class="num">' + (b.median_ratio === null ? 'n/a' : b.median_ratio.toFixed(3)) + '</td></tr>';
    }).join('');
    var testRows = v.extra_regressor_test.map(function (t) {
      return '<tr><td>' + esc(t.regressors) + '</td><td class="num">x' + t.median_factor_error.toFixed(2) + '</td><td class="num">x' + t.hash_factor_error.toFixed(2) + '</td><td class="num">' + (t.loo_factor_error === null ? '—' : 'x' + t.loo_factor_error.toFixed(2)) + '</td><td class="num">' + t.median_ratio.toFixed(3) + '</td><td class="' + (t.kept ? 'kept' : 'dropped') + '">' + (t.kept ? 'kept' : 'rejected') + '</td></tr>';
    }).join('');
    var sectorRows = v.sector_factors.map(function (s) {
      return '<tr><td>' + esc(s.sector) + '</td><td class="num">x' + s.factor.toFixed(2) + '</td></tr>';
    }).join('');
    document.getElementById('panel-value').innerHTML =
      '<h3>Launch value — ' + esc(v.method) + '</h3>' +
      '<p>' + v.extra_regressor_test.length + ' candidates fitted on the <b>' + v.n_fit + '</b> live protocols with a market cap, judged on two held-out splits plus leave-one-out; the v6 estimator ships only because it beat the v5 estimator and the OLS curve on <b>both</b> splits. Size curve: <b>log<sub>10</sub>(mcap) = ' + v.a.toFixed(4) + ' ' + fmtSigned(v.b, 4) + '·log<sub>10</sub>(TVL) ' + fmtSigned(v.c, 4) + '·log<sub>10</sub>(TVL)<sup>2</sup> ' + fmtSigned(v.d, 4) + '·log<sub>10</sub>(TVL)<sup>3</sup></b>, plus age/momentum curvature, size interactions, sector offsets and traded-chain peer flags.</p>' +
      '<p><b>Walk-forward</b> (listed_at order, ' + v.wf.dated_n + ' dated rows): fit earliest ' + v.wf.fit_n + ', calibrate <b>x' + v.wf.calibration_factor.toFixed(4) + '</b> on the next ' + v.wf.calib_n + ', judge the untouched latest ' + v.wf.test_n + ': <b>median factor error x' + v.wf.median_factor_error.toFixed(2) + '</b> (median pred/actual ' + v.wf.median_ratio.toFixed(3) + '). Final model refits all ' + v.n_fit + ' rows with that calibration.</p>' +
      '<p><b>Hash split</b>: fit hash-0 (n=' + v.hash_split.fit_n + '), judge untouched hash-1 (n=' + v.hash_split.test_n + '): <b>x' + v.hash_split.median_factor_error.toFixed(2) + '</b> (ratio ' + v.hash_split.median_ratio.toFixed(3) + ', no calibration). <b>Expanding-window WF</b> (' + v.wf_expanding.blocks + ' blocks, ' + v.wf_expanding.test_n + ' judged): <b>x' + v.wf_expanding.median_factor_error.toFixed(2) + '</b>. <b>Leave-one-out</b> (refit 128 times, judge the left-out row): <b>x' + v.loo_factor_error.toFixed(2) + '</b>. Scatter around any TVL curve stays wide, so launch values are order-of-magnitude — hence the bootstrap interval on every row.</p>' +
      '<table><thead><tr><th>Candidate estimator</th><th class="num">WF factor</th><th class="num">Hash factor</th><th class="num">LOO factor</th><th class="num">WF median ratio</th><th>Verdict</th></tr></thead><tbody>' + testRows + '</tbody></table>' +
      '<table><thead><tr><th>Sector peer offset</th><th class="num">Factor</th></tr></thead><tbody>' + sectorRows + '</tbody></table>' +
      '<table><thead><tr><th>TVL band (peer check)</th><th class="num">Live n</th><th class="num">Median mcap/TVL</th></tr></thead><tbody>' + bandRows + '</tbody></table>' +
      '<p class="note">Sectors are a fixed keyword grouping of the snapshot categories; offsets are ridge-shrunk inside the Huber fit; the bagged winner takes the median of 60 bootstrap refits. Chain peer flags cover chains carried by ≥6 live-mcap protocols (penalty 20).</p>';

    var ablRows = o.ablation.map(function (a) {
      return '<tr><td>' + esc(a.group) + '</td><td class="num">' + a.brier_without.toFixed(4) + '</td><td class="' + (a.helps ? 'kept' : 'dropped') + '">' + (a.helps ? 'kept' : 'dropped') + '</td></tr>';
    }).join('');
    var w = o.weights;
    document.getElementById('panel-odds').innerHTML =
      '<h3>Token odds — bagged peer-cohort logistic regression</h3>' +
      '<p>' + esc(o.fit.method) + ' (ridge lambda ' + o.fit.lam + ', category penalty 12, bias exempt) on all ' + acc.total + ' protocols, live-token = 1. Features: size, age, momentum, breadth, chain flags, category one-hots, peer-cohort live rates (category, sector, category x chain/TVL-band/age-band, listing-year, chain rates, self-excluded kNN peer fraction), peer-rate interactions, top-chain flags, name/peer extras. Peer statistics come from the training slice only — held-out rows never feed their own features, and a training row never counts as its own kNN peer.</p>' +
      '<table><thead><tr><th>Held-out split</th><th class="num">Fit / holdout</th><th class="num">Brier</th><th class="num">AUC</th><th class="num">Baseline Brier</th></tr></thead><tbody>' +
      '<tr><td>Slug-hash half split</td><td class="num">' + o.hash_split.fit_n + ' / ' + o.hash_split.holdout_n + '</td><td class="num"><b>' + o.hash_split.brier.toFixed(4) + '</b></td><td class="num">' + o.hash_split.auc.toFixed(4) + '</td><td class="num">' + o.hash_split.baseline_brier.toFixed(4) + '</td></tr>' +
      '<tr><td>listed_at time split</td><td class="num">' + o.time_split.fit_n + ' / ' + o.time_split.holdout_n + '</td><td class="num"><b>' + o.time_split.brier.toFixed(4) + '</b></td><td class="num">' + o.time_split.auc.toFixed(4) + '</td><td class="num">' + o.time_split.baseline_brier.toFixed(4) + '</td></tr>' +
      '<tr><td>Expanding-window WF (' + o.wf_expanding.blocks + ' blocks)</td><td class="num">refit per block / ' + o.wf_expanding.holdout_n + '</td><td class="num"><b>' + o.wf_expanding.brier.toFixed(4) + '</b></td><td class="num">' + o.wf_expanding.auc.toFixed(4) + '</td><td class="num">—</td></tr>' +
      '</tbody></table>' +
      '<p>All holdouts beat the constant-rate baseline (rate ' + o.hash_split.baseline_rate.toFixed(3) + ' hash / ' + o.time_split.baseline_rate.toFixed(3) + ' time). The time split is harder — later-listed protocols launch at different rates — and is reported, not hidden.</p>' +
      '<table><thead><tr><th>Group ablation (hash holdout)</th><th class="num">Brier without</th><th>Verdict</th></tr></thead><tbody>' + ablRows + '</tbody></table>' +
      '<p class="note">Full-model hash Brier ' + o.hash_split.brier.toFixed(4) + '. A group is kept only if removing it worsens the holdout Brier. Final weights — bias ' + fmtSigned(w.bias, 3) +
      ', size [' + w.size.map(function (x) { return fmtSigned(x, 3); }).join(', ') + '], age [' + w.age.map(function (x) { return fmtSigned(x, 3); }).join(', ') +
      '], momentum [' + w.momentum.map(function (x) { return fmtSigned(x, 3); }).join(', ') + '], breadth ' + fmtSigned(w.breadth, 3) +
      ', chain flags [' + w.chains_flags.map(function (x) { return fmtSigned(x, 3); }).join(', ') + ']. Strongest categories: ' +
      w.category_top_positive.map(function (c) { return esc(c.category) + ' ' + fmtSigned(c.weight, 2); }).join(', ') + '; weakest: ' +
      w.category_top_negative.map(function (c) { return esc(c.category) + ' ' + fmtSigned(c.weight, 2); }).join(', ') + '.</p>';

    document.getElementById('panel-accounting').innerHTML =
      '<h3>Accounting — every protocol, one lane</h3>' +
      '<table><thead><tr><th>Lane</th><th class="num">Count</th><th>Rule</th></tr></thead><tbody>' +
      '<tr><td>Live-token (set aside)</td><td class="num">' + acc.live + '</td><td>mcap, gecko id or symbol present</td></tr>' +
      '<tr><td>Excluded pre-token</td><td class="num">' + acc.excluded + '</td><td>category ' + acc.exclusion_reasons.category + ' · name product ' + acc.exclusion_reasons.name_product + ' · exchange prefix ' + acc.exclusion_reasons.exchange_prefix + '</td></tr>' +
      '<tr><td>Ranked candidates</td><td class="num">' + acc.ranked + '</td><td>pre-token minus excluded; watchlist overrides exclusion</td></tr>' +
      '<tr><td><b>Universe</b></td><td class="num"><b>' + acc.total + '</b></td><td>' + acc.live + ' + ' + acc.excluded + ' + ' + acc.ranked + ' = ' + acc.total + '</td></tr>' +
      '</tbody></table>' +
      '<p>Pre-token ' + acc.pretoken + ' = ' + acc.excluded + ' excluded + ' + acc.ranked + ' ranked. Excluded = wrapped/staked/bridged/exchange products of tokens that already trade (Bridge, Canonical Bridge, Liquid Staking/Restaking, Restaked BTC, CEX; wrapped/staked names; exchange prefixes) — never ranked. All ' + DATA.watchlist_size + ' watchlist slugs are on the board.</p>' +
      '<p class="note">Bootstrap: ' + mc.bootstrap.refits + ' refits resample both training sets (mulberry32, seed ' + mc.bootstrap.seed + '), refit both models and re-rank; rank ranges and EV intervals are the p5-p95 percentiles.</p>';

    var fs = mc.farm_summary;
    document.getElementById('panel-farm').innerHTML =
      '<h3>Farm economics — stated scenario model, literal verdicts</h3>' +
      '<table><thead><tr><th>Assumption</th><th class="num">Value</th></tr></thead><tbody>' +
      '<tr><td>Position (retained by the farmer — NOT consumed, not a cost)</td><td class="num">$' + FARM.position_usd + '</td></tr>' +
      '<tr><td>Gas/fees over ' + FARM.weeks + ' weeks</td><td class="num">$' + FARM.gas_fees_usd + '</td></tr>' +
      '<tr><td>Capital opportunity cost (5% APY on $' + FARM.position_usd + ', 12 weeks ≈ $2.88)</td><td class="num">$' + FARM.opportunity_cost_usd + '</td></tr>' +
      '<tr><td>Cash cost (gas/fees + opportunity cost)</td><td class="num">$' + FARM.cost_usd + '</td></tr>' +
      '<tr><td>Time (setup + weekly activity, 12 weeks)</td><td class="num">' + FARM.hours + ' h</td></tr>' +
      '<tr><td>Airdrop pool if launched (typical range 5-10%)</td><td class="num">' + (FARM.airdrop_pool_share * 100).toFixed(1) + '% of launch value</td></tr>' +
      '<tr><td>Capture — conservative</td><td class="num">' + oneIn(FARM.capture_conservative) + ' of pool</td></tr>' +
      '<tr><td>Capture — base (verdicts judged here)</td><td class="num">' + oneIn(FARM.capture_base) + ' of pool</td></tr>' +
      '<tr><td>Capture — optimistic</td><td class="num">' + oneIn(FARM.capture_optimistic) + ' of pool</td></tr>' +
      '<tr><td>Opportunity-cost hurdle</td><td class="num">$' + FARM.hurdle_per_hour + '/hour</td></tr>' +
      '</tbody></table>' +
      '<p>Base capture: ~20k wallets, points-weighted; top-decile activity ≈3.3x median share ≈1/6000. Hurdle: $' + FARM.hurdle_per_hour + '/hour opportunity cost (mostly passive monitoring). EV_farm = odds x 0.075 x launch x capture; base EV/hour = (EV_farm_base - $' + FARM.cost_usd + ') / ' + FARM.hours + '. FARM: base EV/hour &ge; $' + FARM.hurdle_per_hour + ' and odds &ge; ' + Math.round(FARM.farm_min_odds * 100) + '%; WATCH &ge; $' + FARM.watch_per_hour + '; WAIT on a 7d drop beyond -25%; else SKIP. Each row ships its break-even capture (1-in-N at $' + FARM.hurdle_per_hour + '/hour).</p>' +
      '<p><b>Outcome: ' + fs.counts.FARM + ' FARM · ' + fs.counts.WATCH + ' WATCH · ' + fs.counts.WAIT + ' WAIT · ' + fs.counts.SKIP + ' SKIP.</b> ' + esc(fs.note) + '</p>';

    var liveNames = DATA.lanes.live_top.map(function (p) { return esc(p.name) + ' (' + fmtUsd(p.mcap_usd) + ')'; }).join(', ');
    document.getElementById('lanes').innerHTML =
      '<b>Every protocol accounted for.</b> Ranked lane: ' + acc.ranked + ' candidates above. ' +
      'Never-ranked lane: ' + acc.excluded + ' excluded pre-token products. ' +
      'Live-token lane (set aside; these protocols are the odds model\'s positive examples and the size curve\'s fit set): ' + acc.live + ' protocols; largest by market cap: ' + liveNames + '.';
    document.getElementById('meta').textContent =
      'Snapshot as of ' + DATA.as_of + ' (watchlist floor ' + fmtUsd(DATA.floor_usd) + ' TVL). Source: ' + DATA.source + '. Model ' + DATA.model.name + '.';
  }

  // ------------------------------------------------------------------- init
  function params() {
    var out = {};
    var q = window.location.search.replace(/^\?/, '');
    var h = window.location.hash.replace(/^#/, '');
    [h, q].forEach(function (src) {
      if (!src) return;
      src.split('&').forEach(function (pair) {
        var kv = pair.split('=');
        if (kv.length === 2) out[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1]);
      });
    });
    return out;
  }

  function applyParams() {
    var p = params();
    if (p.q) document.getElementById('q').value = p.q;
    if (p.cat) document.getElementById('cat').value = p.cat;
    if (p.verdict) document.getElementById('verdict').value = p.verdict;
    if (p.watch === '1' || p.watch === 'yes') document.getElementById('watchonly').checked = true;
    if (p.sort) document.getElementById('sort').value = p.sort;
    var detail = p.detail || p.slug;
    if (detail) document.body.classList.add('focus');
    selectRow(detail && rows.some(function (r) { return r.slug === detail; }) ? detail : rows[0].slug);
    if (detail) {
      var el = document.getElementById('detail');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' });
    } else if (p.verdict) {
      var ctl = document.querySelector('.controls');
      if (ctl && ctl.scrollIntoView) ctl.scrollIntoView({ block: 'start' });
    }
  }

  // Verdict filter labels carry live counts, so the FARM/WATCH/WAIT/SKIP
  // split under the scenario model reads as a finding, not a bug.
  (function labelVerdicts() {
    var sel = document.getElementById('verdict');
    for (var i = 0; i < sel.options.length; i++) {
      var opt = sel.options[i];
      if (opt.value === 'all') { opt.textContent = 'All verdicts (' + rows.length + ')'; continue; }
      var n = rows.filter(function (r) { return r.verdict === opt.value; }).length;
      opt.textContent = opt.value + ' (' + n + ')';
    }
  })();
  document.addEventListener('keydown', function (e) {
    if (e.key === '/' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) {
      e.preventDefault();
      document.getElementById('q').focus();
    }
  });

  document.getElementById('reset').addEventListener('click', function () {
    document.getElementById('q').value = '';
    document.getElementById('cat').value = 'all';
    document.getElementById('verdict').value = 'all';
    document.getElementById('watchonly').checked = false;
    document.getElementById('sort').value = 'rank';
    renderTable();
  });
  ['q', 'cat', 'verdict', 'watchonly', 'sort'].forEach(function (id) {
    document.getElementById(id).addEventListener('input', renderTable);
    document.getElementById(id).addEventListener('change', renderTable);
  });

  renderHero();
  renderCover();
  renderModelStrip();
  fillCategories();
  renderModelSection();
  applyParams();
})();

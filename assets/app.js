const REPO_COLORS = [
  '#30ba78', '#4ecdc4', '#8b6ff0', '#f6c453', '#e8698c',
  '#5dade2', '#f39c12', '#73c6b6', '#af7ac5',
];

const BOT_SUFFIXES = ['[bot]', 'dependabot', 'github-actions'];

function isBot(login) {
  return BOT_SUFFIXES.some(s => login.toLowerCase().includes(s));
}

function fmtNum(n) {
  return n.toLocaleString('en-US');
}

function fmtHours(h) {
  if (h == null) return '—';
  if (h < 48) return `${h.toFixed(1)} hrs`;
  return `${(h / 24).toFixed(1)} days`;
}

function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
}

function statCard(value, label) {
  return `<div class="stat-card"><div class="stat-value">${value}</div><div class="stat-label">${label}</div></div>`;
}

function chartDefaults() {
  Chart.defaults.color = '#9aa5b8';
  Chart.defaults.borderColor = '#232a38';
  Chart.defaults.font.family = "'Inter', sans-serif";
}

function buildDatasets(data, field) {
  const repoNames = Object.keys(data.repos);
  return repoNames.map((name, i) => ({
    label: name,
    data: data.months.map(m => data.repos[name][field][m] || 0),
    backgroundColor: REPO_COLORS[i % REPO_COLORS.length],
    borderColor: REPO_COLORS[i % REPO_COLORS.length],
    borderWidth: 1,
  }));
}

function stackedBarChart(canvasId, data, field, yLabel) {
  const ctx = document.getElementById(canvasId);
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: data.months.map(monthLabel),
      datasets: buildDatasets(data, field),
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12, padding: 14 } },
        tooltip: { mode: 'index', intersect: false },
      },
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: { stacked: true, title: { display: true, text: yLabel } },
      },
    },
  });
}

function prsSplitChart(data) {
  const ctx = document.getElementById('prsChart');
  const defaultByMonth = data.months.map(m =>
    Object.values(data.repos).reduce((s, r) => s + (r.prs_default_by_month[m] || 0), 0));
  const backportByMonth = data.months.map(m =>
    Object.values(data.repos).reduce((s, r) => s + (r.prs_backport_by_month[m] || 0), 0));
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: data.months.map(monthLabel),
      datasets: [
        {
          label: 'Merged to default branch',
          data: defaultByMonth,
          backgroundColor: REPO_COLORS[0],
          borderColor: REPO_COLORS[0],
          borderWidth: 1,
        },
        {
          label: 'Backported to release branch',
          data: backportByMonth,
          backgroundColor: REPO_COLORS[4],
          borderColor: REPO_COLORS[4],
          borderWidth: 1,
        },
      ],
    },
    options: {
      responsive: true,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 12, padding: 14 } },
        tooltip: { mode: 'index', intersect: false },
      },
      scales: {
        x: { stacked: true, grid: { display: false } },
        y: { stacked: true, title: { display: true, text: 'PRs merged' } },
      },
    },
  });
}

function mergeTimeChart(data) {
  const ctx = document.getElementById('mergeTimeChart');
  const repoNames = Object.keys(data.repos)
    .filter(n => data.repos[n].avg_merge_hours != null)
    .sort((a, b) => data.repos[a].avg_merge_hours - data.repos[b].avg_merge_hours);
  new Chart(ctx, {
    type: 'bar',
    data: {
      labels: repoNames,
      datasets: [{
        label: 'Avg hours to merge',
        data: repoNames.map(n => +data.repos[n].avg_merge_hours.toFixed(1)),
        backgroundColor: repoNames.map((_, i) => REPO_COLORS[i % REPO_COLORS.length]),
      }],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (ctx) => fmtHours(ctx.raw),
          },
        },
      },
      scales: {
        x: { title: { display: true, text: 'Hours (lower = faster)' }, grid: { color: '#232a38' } },
        y: { grid: { display: false } },
      },
    },
  });
}

function renderLeaderboards(data) {
  const humanTotals = {};
  const botTotals = {};
  for (const repo of Object.values(data.repos)) {
    for (const [login, count] of repo.top_commit_authors) {
      const bucket = isBot(login) ? botTotals : humanTotals;
      bucket[login] = (bucket[login] || 0) + count;
    }
  }
  const renderList = (el, totals, max) => {
    const sorted = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, max);
    el.innerHTML = sorted.map(([login, count], i) => `
      <li>
        <span class="lb-rank">#${i + 1}</span>
        <span class="lb-name">${login}</span>
        <span class="lb-count">${fmtNum(count)}</span>
      </li>
    `).join('');
  };
  renderList(document.getElementById('human-leaderboard'), humanTotals, 8);
  renderList(document.getElementById('bot-leaderboard'), botTotals, 8);
}

function renderFunFacts(data) {
  let fastest = null, slowest = null, totalAdd = 0, totalDel = 0;
  let busiestMonth = null, busiestMonthCount = -1;
  const commitsByMonthAll = {};

  for (const [name, repo] of Object.entries(data.repos)) {
    totalAdd += repo.total_additions || 0;
    totalDel += repo.total_deletions || 0;
    if (repo.fastest_pr && (!fastest || repo.fastest_pr.hours < fastest.hours)) {
      fastest = { ...repo.fastest_pr, repo: name };
    }
    if (repo.slowest_pr && (!slowest || repo.slowest_pr.hours > slowest.hours)) {
      slowest = { ...repo.slowest_pr, repo: name };
    }
    for (const m of data.months) {
      commitsByMonthAll[m] = (commitsByMonthAll[m] || 0) + (repo.commits_by_month[m] || 0);
    }
  }
  for (const [m, c] of Object.entries(commitsByMonthAll)) {
    if (c > busiestMonthCount) { busiestMonthCount = c; busiestMonth = m; }
  }

  const busiestRepo = Object.entries(data.repos).sort((a, b) => b[1].total_commits - a[1].total_commits)[0];

  let totalPRsAll = 0, totalBackports = 0;
  for (const repo of Object.values(data.repos)) {
    totalPRsAll += repo.total_prs_merged;
    totalBackports += repo.total_prs_backport || 0;
  }
  const backportPct = totalPRsAll ? (100 * totalBackports / totalPRsAll) : 0;
  const mostBackported = Object.entries(data.repos)
    .filter(([, r]) => r.total_prs_merged > 0)
    .sort((a, b) => (b[1].total_prs_backport / b[1].total_prs_merged) - (a[1].total_prs_backport / a[1].total_prs_merged))[0];

  const facts = [];
  if (fastest) {
    facts.push([`⚡ Fastest merge`, `<code>${fastest.repo}#${fastest.number}</code> merged in ${fmtHours(fastest.hours)} — "${escapeHtml(fastest.title)}"`]);
  }
  if (slowest) {
    facts.push([`🐢 Longest-simmering merge`, `<code>${slowest.repo}#${slowest.number}</code> took ${fmtHours(slowest.hours)} — "${escapeHtml(slowest.title)}"`]);
  }
  facts.push([`📈 Busiest month`, `${new Date(busiestMonth + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })} with ${fmtNum(busiestMonthCount)} commits ecosystem-wide`]);
  if (busiestRepo) {
    facts.push([`🏗️ Most active repo`, `<code>${busiestRepo[0]}</code> with ${fmtNum(busiestRepo[1].total_commits)} commits`]);
  }
  facts.push([`➕➖ Lines changed in merged PRs`, `+${fmtNum(totalAdd)} / −${fmtNum(totalDel)} across the ecosystem`]);
  facts.push([`🔁 Backport rate`, `${backportPct.toFixed(0)}% of all merged PRs (${fmtNum(totalBackports)} of ${fmtNum(totalPRsAll)}) were backports into release branches, not merges to the default branch`]);
  if (mostBackported) {
    const [repoName, repoStats] = mostBackported;
    const pct = 100 * repoStats.total_prs_backport / repoStats.total_prs_merged;
    facts.push([`🍒 Most cherry-picked`, `<code>${repoName}</code> backported ${pct.toFixed(0)}% of its merged PRs (${fmtNum(repoStats.total_prs_backport)} of ${fmtNum(repoStats.total_prs_merged)}) into release branches`]);
  }

  document.getElementById('fun-facts-grid').innerHTML = facts
    .map(([label, value]) => `<div class="stat-card"><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div>`)
    .join('');
}

function escapeHtml(s) {
  const div = document.createElement('div');
  div.textContent = s;
  return div.innerHTML;
}

function renderTable(data) {
  const tbody = document.querySelector('#repo-table tbody');
  const rows = Object.entries(data.repos).sort((a, b) => b[1].total_commits - a[1].total_commits);
  tbody.innerHTML = rows.map(([name, repo]) => {
    const top = repo.top_commit_authors.find(([login]) => !isBot(login)) || repo.top_commit_authors[0];
    const backportPct = repo.total_prs_merged ? (100 * repo.total_prs_backport / repo.total_prs_merged) : 0;
    return `
      <tr>
        <td class="repo-name"><a href="https://github.com/${name}" target="_blank" rel="noopener">${name}</a></td>
        <td>${fmtNum(repo.total_commits)}</td>
        <td>${fmtNum(repo.total_prs_merged)}</td>
        <td>${fmtNum(repo.total_prs_backport)} (${backportPct.toFixed(0)}%)</td>
        <td>${fmtHours(repo.avg_merge_hours)}</td>
        <td>${fmtNum(repo.total_issues_closed)}</td>
        <td>${top ? `${top[0]} (${top[1]})` : '—'}</td>
      </tr>
    `;
  }).join('');
}

async function main() {
  chartDefaults();
  const res = await fetch('data/stats.json');
  const data = await res.json();

  const repoCount = Object.keys(data.repos).length;
  const periodStart = new Date(data.period_start);
  const periodEnd = new Date(data.period_end);
  document.getElementById('hero-sub').textContent =
    `Tracking ${repoCount} repos across the k3s and RKE2 ecosystems, ` +
    `${periodStart.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })} ` +
    `through ${periodEnd.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })}.`;

  const totalCommits = Object.values(data.repos).reduce((s, r) => s + r.total_commits, 0);
  const totalPRs = Object.values(data.repos).reduce((s, r) => s + r.total_prs_merged, 0);
  const totalIssues = Object.values(data.repos).reduce((s, r) => s + r.total_issues_closed, 0);
  const allMergeHours = [];
  for (const r of Object.values(data.repos)) {
    if (r.avg_merge_hours != null) allMergeHours.push([r.avg_merge_hours, r.total_prs_merged]);
  }
  const weightedAvg = allMergeHours.reduce((s, [h, w]) => s + h * w, 0) /
    (allMergeHours.reduce((s, [, w]) => s + w, 0) || 1);

  document.getElementById('totals-sub').textContent =
    `Year-to-date across all ${repoCount} tracked repositories.`;
  document.getElementById('totals-grid').innerHTML = [
    statCard(fmtNum(totalCommits), 'Commits'),
    statCard(fmtNum(totalPRs), 'PRs merged'),
    statCard(fmtNum(totalIssues), 'Issues closed'),
    statCard(fmtHours(weightedAvg), 'Avg time to merge'),
  ].join('');

  stackedBarChart('commitsChart', data, 'commits_by_month', 'Commits');
  prsSplitChart(data);
  stackedBarChart('issuesChart', data, 'issues_closed_by_month', 'Issues closed');
  mergeTimeChart(data);
  renderLeaderboards(data);
  renderFunFacts(data);
  renderTable(data);

  document.getElementById('generated-at').textContent =
    new Date(data.generated_at).toLocaleString('en-US', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';
}

main().catch(err => {
  console.error(err);
  document.getElementById('hero-sub').textContent = 'Failed to load stats data.';
});

const chalk = require('chalk');
const storage = require('./storage');

function groupByDomain(requests) {
  const groups = {};
  for (const req of requests) {
    let domain = 'unknown';
    try {
      domain = new URL(req.url).hostname;
    } catch {}
    if (!groups[domain]) {
      groups[domain] = { count: 0, totalDuration: 0, errors: 0 };
    }
    groups[domain].count++;
    groups[domain].totalDuration += req.duration || 0;
    if (req.statusCode >= 400) groups[domain].errors++;
  }
  return Object.entries(groups).map(([domain, data]) => ({
    domain,
    count: data.count,
    avgDuration: Math.round(data.totalDuration / data.count),
    errorRate: ((data.errors / data.count) * 100).toFixed(1) + '%'
  })).sort((a, b) => b.count - a.count);
}

function getSlowRequests(requests, topN = 10) {
  return [...requests]
    .sort((a, b) => (b.duration || 0) - (a.duration || 0))
    .slice(0, topN);
}

function getSizeHistogram(requests) {
  const buckets = [
    { label: '< 1KB', min: 0, max: 1024, count: 0 },
    { label: '1KB-10KB', min: 1024, max: 10 * 1024, count: 0 },
    { label: '10KB-100KB', min: 10 * 1024, max: 100 * 1024, count: 0 },
    { label: '100KB-1MB', min: 100 * 1024, max: 1024 * 1024, count: 0 },
    { label: '> 1MB', min: 1024 * 1024, max: Infinity, count: 0 }
  ];
  for (const req of requests) {
    const size = (req.requestSize || 0) + (req.responseSize || 0);
    for (const bucket of buckets) {
      if (size >= bucket.min && size < bucket.max) {
        bucket.count++;
        break;
      }
    }
  }
  return buckets;
}

function getRequestsPerMinute(requests) {
  const perMinute = {};
  for (const req of requests) {
    const minute = Math.floor(req.timestamp / 60000) * 60000;
    perMinute[minute] = (perMinute[minute] || 0) + 1;
  }
  return Object.entries(perMinute)
    .map(([ts, count]) => ({
      time: new Date(parseInt(ts)).toLocaleString(),
      timestamp: parseInt(ts),
      count
    }))
    .sort((a, b) => a.timestamp - b.timestamp);
}

function drawBar(label, value, max, width = 30) {
  const barLen = Math.round((value / max) * width);
  const bar = '█'.repeat(barLen) + '░'.repeat(width - barLen);
  return `${label.padEnd(12)} ${bar} ${value}`;
}

function printStats(filter) {
  const requests = storage.filterRequests(filter || {});
  if (requests.length === 0) {
    console.log(chalk.yellow('暂无请求数据可分析'));
    return;
  }

  console.log(chalk.bold.blue('\n========================================'));
  console.log(chalk.bold.blue('         NetSpy 流量分析报告'));
  console.log(chalk.bold.blue('========================================\n'));

  console.log(chalk.bold(`总请求数: ${chalk.cyan(requests.length)}`));
  const totalDuration = requests.reduce((sum, r) => sum + (r.duration || 0), 0);
  console.log(chalk.bold(`平均耗时: ${chalk.magenta(Math.round(totalDuration / requests.length))}ms`));
  const errorCount = requests.filter(r => r.statusCode >= 400).length;
  console.log(chalk.bold(`错误率: ${chalk.red(((errorCount / requests.length) * 100).toFixed(1))}%`));
  console.log();

  console.log(chalk.bold.yellow('【按域名分组统计】'));
  console.log(chalk.gray('-'.repeat(80)));
  const byDomain = groupByDomain(requests);
  console.log(chalk.white('域名'.padEnd(30) + '请求数'.padStart(10) + '平均耗时'.padStart(12) + '错误率'.padStart(10)));
  console.log(chalk.gray('-'.repeat(80)));
  for (const d of byDomain) {
    const errColor = parseFloat(d.errorRate) > 0 ? chalk.red : chalk.green;
    console.log(
      d.domain.padEnd(30) +
      String(d.count).padStart(10) +
      String(d.avgDuration + 'ms').padStart(12) +
      errColor(String(d.errorRate).padStart(10))
    );
  }
  console.log();

  console.log(chalk.bold.yellow('【慢请求 TOP 10】'));
  console.log(chalk.gray('-'.repeat(100)));
  const slow = getSlowRequests(requests);
  slow.forEach((req, i) => {
    const urlStr = req.url.length > 60 ? req.url.substring(0, 57) + '...' : req.url;
    console.log(
      chalk.cyan(String(i + 1).padStart(2) + '.') +
      chalk.magenta(String(req.duration + 'ms').padStart(8)) +
      ' ' +
      chalk.cyan(req.method.padEnd(6)) +
      ' ' +
      urlStr +
      ' ' +
      chalk.white(`[${req.statusCode}]`)
    );
  });
  console.log();

  console.log(chalk.bold.yellow('【请求大小分布直方图】'));
  console.log(chalk.gray('-'.repeat(60)));
  const histogram = getSizeHistogram(requests);
  const maxCount = Math.max(...histogram.map(b => b.count), 1);
  for (const bucket of histogram) {
    console.log(drawBar(bucket.label, bucket.count, maxCount));
  }
  console.log();

  console.log(chalk.bold.yellow('【每分钟请求数趋势】'));
  console.log(chalk.gray('-'.repeat(80)));
  const rpm = getRequestsPerMinute(requests);
  if (rpm.length > 0) {
    const maxRpm = Math.max(...rpm.map(r => r.count), 1);
    for (const r of rpm) {
      console.log(drawBar(r.time, r.count, maxRpm, 40));
    }
  } else {
    console.log(chalk.gray('暂无数据'));
  }
  console.log();
}

module.exports = {
  printStats,
  groupByDomain,
  getSlowRequests,
  getSizeHistogram,
  getRequestsPerMinute
};

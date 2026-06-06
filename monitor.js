const chalk = require('chalk');
const storage = require('./storage');

function getStatusColor(statusCode) {
  if (statusCode >= 200 && statusCode < 300) return chalk.green;
  if (statusCode >= 300 && statusCode < 400) return chalk.yellow;
  if (statusCode >= 400 && statusCode < 500) return chalk.hex('#FF8C00');
  if (statusCode >= 500) return chalk.red;
  return chalk.white;
}

function printRequestSummary(req) {
  const statusColor = getStatusColor(req.statusCode);
  const methodStr = chalk.cyan(req.method.padEnd(7));
  const urlStr = chalk.white(req.url.length > 80 ? req.url.substring(0, 77) + '...' : req.url.padEnd(80));
  const statusStr = statusColor(String(req.statusCode).padStart(3));
  const durationStr = chalk.magenta(`${req.duration}ms`.padStart(8));
  const mockStr = req.mocked ? chalk.bgBlue.white(' MOCK ') : '';
  console.log(`${methodStr} ${urlStr} ${statusStr} ${durationStr} ${mockStr}`);
}

function matchesFilter(req, filter) {
  if (!filter) return true;
  if (filter.domain) {
    try {
      const url = new URL(req.url);
      if (!new RegExp(filter.domain, 'i').test(url.hostname)) return false;
    } catch { return false; }
  }
  if (filter.path) {
    try {
      const url = new URL(req.url);
      if (!new RegExp(filter.path, 'i').test(url.pathname)) return false;
    } catch { return false; }
  }
  if (filter.method) {
    if (req.method.toUpperCase() !== filter.method.toUpperCase()) return false;
  }
  return true;
}

function startMonitor(proxy, filter) {
  console.log(chalk.bold.blue('\n=== NetSpy 实时监控模式 ==='));
  console.log(chalk.gray(`过滤条件: domain=${filter?.domain || '无'}, path=${filter?.path || '无'}, method=${filter?.method || '无'}`));
  console.log(chalk.gray('按 Ctrl+C 退出\n'));

  proxy.on('request', (req) => {
    if (matchesFilter(req, filter)) {
      printRequestSummary(req);
    }
  });
}

function printHistory(filter, limit = 50) {
  const requests = storage.filterRequests(filter || {}).slice(-limit);
  if (requests.length === 0) {
    console.log(chalk.yellow('暂无请求记录'));
    return;
  }
  console.log(chalk.bold.blue(`\n=== 最近 ${requests.length} 条请求记录 ===\n`));
  requests.forEach(req => printRequestSummary(req));
}

module.exports = {
  startMonitor,
  printHistory,
  printRequestSummary,
  getStatusColor,
  matchesFilter
};

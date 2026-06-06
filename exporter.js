const fs = require('fs');
const path = require('path');
const storage = require('./storage');
const { requestToCurl } = require('./replay');
const { groupByDomain, getSlowRequests, getSizeHistogram, getRequestsPerMinute } = require('./stats');

function toHAR(requests) {
  const har = {
    log: {
      version: '1.2',
      creator: {
        name: 'NetSpy',
        version: '1.0.0'
      },
      entries: requests.map(req => ({
        startedDateTime: new Date(req.timestamp).toISOString(),
        time: req.duration,
        request: {
          method: req.method,
          url: req.url,
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: Object.entries(req.requestHeaders || {}).map(([name, value]) => ({ name, value: String(value) })),
          queryString: [],
          headersSize: -1,
          bodySize: req.requestSize || 0,
          postData: req.requestBody ? {
            mimeType: req.requestHeaders?.['content-type'] || 'text/plain',
            text: req.requestBody
          } : undefined
        },
        response: {
          status: req.statusCode,
          statusText: String(req.statusCode),
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: Object.entries(req.responseHeaders || {}).map(([name, value]) => ({ name, value: String(value) })),
          content: {
            size: req.responseSize || 0,
            mimeType: req.responseHeaders?.['content-type'] || 'text/plain',
            text: req.responseBody || ''
          },
          redirectURL: '',
          headersSize: -1,
          bodySize: req.responseSize || 0
        },
        cache: {},
        timings: {
          blocked: 0,
          dns: 0,
          connect: 0,
          send: 0,
          wait: req.duration,
          receive: 0,
          ssl: -1
        }
      }))
    }
  };
  return JSON.stringify(har, null, 2);
}

function toCurlList(requests) {
  return requests.map(req => requestToCurl(req)).join('\n\n');
}

function generateHtmlReport(requests, outputPath) {
  const byDomain = groupByDomain(requests);
  const slow = getSlowRequests(requests);
  const histogram = getSizeHistogram(requests);
  const rpm = getRequestsPerMinute(requests);
  const totalDuration = requests.reduce((s, r) => s + (r.duration || 0), 0);
  const avgDuration = requests.length ? Math.round(totalDuration / requests.length) : 0;
  const errorCount = requests.filter(r => r.statusCode >= 400).length;
  const errorRate = requests.length ? ((errorCount / requests.length) * 100).toFixed(1) : 0;

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<title>NetSpy 流量分析报告</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 1200px; margin: 0 auto; padding: 20px; background: #f5f5f5; }
  h1 { color: #333; border-bottom: 3px solid #4a90d9; padding-bottom: 10px; }
  h2 { color: #4a90d9; margin-top: 30px; }
  .summary { display: flex; gap: 20px; margin: 20px 0; }
  .card { background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); flex: 1; text-align: center; }
  .card .num { font-size: 32px; font-weight: bold; color: #4a90d9; }
  .card .label { color: #666; margin-top: 5px; }
  table { width: 100%; border-collapse: collapse; background: white; border-radius: 8px; overflow: hidden; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
  th, td { padding: 12px; text-align: left; border-bottom: 1px solid #eee; }
  th { background: #4a90d9; color: white; }
  tr:hover { background: #f9f9f9; }
  .bar { background: #4a90d9; height: 20px; border-radius: 3px; }
  .bar-container { background: #eee; border-radius: 3px; width: 200px; display: inline-block; }
  .error { color: #e74c3c; font-weight: bold; }
  .chart-container { background: white; padding: 20px; border-radius: 8px; box-shadow: 0 2px 4px rgba(0,0,0,0.1); margin: 20px 0; }
  .bar-chart { display: flex; align-items: flex-end; height: 200px; gap: 4px; padding: 20px 0; }
  .bar-item { flex: 1; background: linear-gradient(to top, #4a90d9, #7ab3e8); border-radius: 3px 3px 0 0; position: relative; min-width: 10px; }
  .bar-label { position: absolute; bottom: -25px; font-size: 10px; transform: rotate(-45deg); white-space: nowrap; transform-origin: left bottom; left: 0; }
  .bar-value { position: absolute; top: -20px; font-size: 11px; color: #333; width: 100%; text-align: center; }
</style>
</head>
<body>
<h1>🔍 NetSpy 流量分析报告</h1>
<p>生成时间: ${new Date().toLocaleString()}</p>

<div class="summary">
  <div class="card"><div class="num">${requests.length}</div><div class="label">总请求数</div></div>
  <div class="card"><div class="num">${avgDuration}ms</div><div class="label">平均耗时</div></div>
  <div class="card"><div class="num ${errorRate > 0 ? 'error' : ''}">${errorRate}%</div><div class="label">错误率</div></div>
  <div class="card"><div class="num">${errorCount}</div><div class="label">错误请求</div></div>
</div>

<h2>📊 按域名分组统计</h2>
<table>
  <tr><th>域名</th><th>请求数</th><th>平均耗时</th><th>错误率</th></tr>
  ${byDomain.map(d => `<tr><td>${d.domain}</td><td>${d.count}</td><td>${d.avgDuration}ms</td><td class="${parseFloat(d.errorRate) > 0 ? 'error' : ''}">${d.errorRate}</td></tr>`).join('')}
</table>

<h2>🐢 慢请求 TOP 10</h2>
<table>
  <tr><th>排名</th><th>耗时</th><th>方法</th><th>URL</th><th>状态码</th></tr>
  ${slow.map((r, i) => `<tr><td>${i + 1}</td><td class="error">${r.duration}ms</td><td>${r.method}</td><td style="max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${r.url}</td><td>${r.statusCode}</td></tr>`).join('')}
</table>

<h2>📦 请求大小分布</h2>
<div class="chart-container">
  ${histogram.map(b => {
    const max = Math.max(...histogram.map(x => x.count), 1);
    const pct = (b.count / max * 100).toFixed(0);
    return `<div style="margin:10px 0;">
      <span style="display:inline-block;width:100px;">${b.label}</span>
      <div class="bar-container"><div class="bar" style="width:${pct}%"></div></div>
      <span style="margin-left:10px;">${b.count}</span>
    </div>`;
  }).join('')}
</div>

<h2>📈 每分钟请求数趋势</h2>
<div class="chart-container">
  ${rpm.length > 0 ? `<div class="bar-chart" style="height:200px;position:relative;padding-bottom:50px;">
    ${(() => {
      const max = Math.max(...rpm.map(r => r.count), 1);
      return rpm.map(r => {
        const h = (r.count / max * 180).toFixed(0);
        return `<div class="bar-item" style="height:${h}px;"><div class="bar-value">${r.count}</div><div class="bar-label">${r.time.split(' ')[1] || r.time}</div></div>`;
      }).join('');
    })()}
  </div>` : '<p>暂无数据</p>'}
</div>

<h2>📝 所有请求记录</h2>
<table>
  <tr><th>时间</th><th>方法</th><th>URL</th><th>状态码</th><th>耗时</th><th>Mock</th></tr>
  ${requests.map(r => `<tr>
    <td>${new Date(r.timestamp).toLocaleTimeString()}</td>
    <td>${r.method}</td>
    <td style="max-width:400px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${r.url}</td>
    <td class="${r.statusCode >= 400 ? 'error' : ''}">${r.statusCode}</td>
    <td>${r.duration}ms</td>
    <td>${r.mocked ? '✓ ' + (r.mockRule || '') : '-'}</td>
  </tr>`).join('')}
</table>

</body>
</html>`;
  return html;
}

function exportHAR(filter, outputPath) {
  const requests = storage.filterRequests(filter || {});
  if (requests.length === 0) {
    console.log('没有可导出的请求');
    return;
  }
  const har = toHAR(requests);
  const outPath = outputPath || `netspy_${Date.now()}.har`;
  fs.writeFileSync(outPath, har, 'utf-8');
  console.log(`✅ 已导出 ${requests.length} 条请求到 ${outPath}`);
  console.log('💡 可在 Chrome DevTools → Network → 右键 → Import HAR 导入');
}

function exportCurl(filter, outputPath) {
  const requests = storage.filterRequests(filter || {});
  if (requests.length === 0) {
    console.log('没有可导出的请求');
    return;
  }
  const curl = toCurlList(requests);
  const outPath = outputPath || `netspy_curl_${Date.now()}.sh`;
  fs.writeFileSync(outPath, curl, 'utf-8');
  console.log(`✅ 已导出 ${requests.length} 条cURL命令到 ${outPath}`);
}

function exportHtml(filter, outputPath) {
  const requests = storage.filterRequests(filter || {});
  if (requests.length === 0) {
    console.log('没有可导出的请求');
    return;
  }
  const html = generateHtmlReport(requests);
  const outPath = outputPath || `netspy_report_${Date.now()}.html`;
  fs.writeFileSync(outPath, html, 'utf-8');
  console.log(`✅ 已导出HTML报告到 ${outPath}`);
}

module.exports = {
  exportHAR,
  exportCurl,
  exportHtml,
  toHAR,
  toCurlList,
  generateHtmlReport
};

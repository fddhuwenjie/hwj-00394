const fs = require('fs');
const path = require('path');

function loadMockRules(filePath) {
  const fullPath = path.resolve(filePath);
  if (!fs.existsSync(fullPath)) {
    console.log(`Mock规则文件不存在: ${fullPath}`);
    return [];
  }
  try {
    const content = fs.readFileSync(fullPath, 'utf-8');
    const rules = JSON.parse(content);
    if (!Array.isArray(rules)) {
      console.error('Mock规则格式错误: 必须是数组');
      return [];
    }
    return rules.map(rule => normalizeRule(rule));
  } catch (e) {
    console.error('加载Mock规则失败:', e.message);
    return [];
  }
}

function normalizeRule(rule) {
  const normalized = { ...rule };
  if (!normalized.urlPattern) {
    normalized.urlPattern = '*';
  }
  if (typeof normalized.urlPattern === 'string' && normalized.urlPattern.startsWith('regex:')) {
    try {
      normalized.urlPattern = new RegExp(normalized.urlPattern.slice(6), 'i');
    } catch (e) {
      console.warn(`正则表达式无效: ${normalized.urlPattern}`);
      normalized.urlPattern = '*';
    }
  }
  if (!normalized.response) {
    normalized.response = { status: 200, headers: {}, body: '' };
  }
  if (!normalized.response.status) normalized.response.status = 200;
  if (!normalized.response.headers) normalized.response.headers = {};
  if (!normalized.delay) normalized.delay = 0;
  return normalized;
}

function printRules(rules) {
  if (rules.length === 0) {
    console.log('当前没有Mock规则');
    return;
  }
  console.log(`\n已加载 ${rules.length} 条Mock规则:\n`);
  rules.forEach((rule, i) => {
    console.log(`${i + 1}. [${rule.name || '未命名'}]`);
    console.log(`   URL: ${rule.urlPattern instanceof RegExp ? 'regex:' + rule.urlPattern.source : rule.urlPattern}`);
    if (rule.method) console.log(`   方法: ${rule.method}`);
    if (rule.delay) console.log(`   延迟: ${rule.delay}ms`);
    console.log(`   响应状态: ${rule.response.status}`);
    console.log();
  });
}

module.exports = {
  loadMockRules,
  normalizeRule,
  printRules
};

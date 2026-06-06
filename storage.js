const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '.netspy');
const REQUESTS_FILE = path.join(DATA_DIR, 'requests.json');

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadRequests() {
  ensureDataDir();
  if (!fs.existsSync(REQUESTS_FILE)) {
    return [];
  }
  try {
    const data = fs.readFileSync(REQUESTS_FILE, 'utf-8');
    return JSON.parse(data);
  } catch (e) {
    console.error('加载请求记录失败:', e.message);
    return [];
  }
}

function saveRequests(requests) {
  ensureDataDir();
  fs.writeFileSync(REQUESTS_FILE, JSON.stringify(requests, null, 2), 'utf-8');
}

function addRequest(req) {
  const requests = loadRequests();
  req.id = Date.now() + '_' + Math.random().toString(36).substr(2, 6);
  req.timestamp = Date.now();
  requests.push(req);
  saveRequests(requests);
  return req;
}

function getRequestById(id) {
  const requests = loadRequests();
  return requests.find(r => r.id === id);
}

function filterRequests(options = {}) {
  let requests = loadRequests();
  const { domain, path: pathFilter, method, fromTime, toTime } = options;

  if (domain) {
    const domainRegex = new RegExp(domain, 'i');
    requests = requests.filter(r => {
      try {
        const url = new URL(r.url);
        return domainRegex.test(url.hostname);
      } catch { return false; }
    });
  }

  if (pathFilter) {
    const pathRegex = new RegExp(pathFilter, 'i');
    requests = requests.filter(r => {
      try {
        const url = new URL(r.url);
        return pathRegex.test(url.pathname);
      } catch { return false; }
    });
  }

  if (method) {
    requests = requests.filter(r => r.method.toUpperCase() === method.toUpperCase());
  }

  if (fromTime) {
    requests = requests.filter(r => r.timestamp >= fromTime);
  }

  if (toTime) {
    requests = requests.filter(r => r.timestamp <= toTime);
  }

  return requests;
}

function clearRequests() {
  saveRequests([]);
}

module.exports = {
  loadRequests,
  saveRequests,
  addRequest,
  getRequestById,
  filterRequests,
  clearRequests,
  DATA_DIR
};

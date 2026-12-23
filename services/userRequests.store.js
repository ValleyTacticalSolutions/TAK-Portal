const pgCache = require("./pgCache");


function load() {
  return Array.isArray(pgCache.caches.userRequests) ? pgCache.caches.userRequests : [];
}

function save(items) {
  pgCache.replaceUserRequests(Array.isArray(items) ? items : []);
}

module.exports = { load, save };

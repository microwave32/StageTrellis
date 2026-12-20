'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('./server');

// Electron localStorage is scoped to the exact origin, including the port.
async function startDesktop(dir, options) {
  const file = path.join(dir, 'stage-port');
  let port = 0;
  try {
    port = Number(fs.readFileSync(file, 'utf8'));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid StageTrellis port in ' + file);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const service = createApp({ ...options, lan:false, host:'127.0.0.1', port });
  const info = await service.start();
  try {
    if (!port) fs.writeFileSync(file, String(info.port), { flag:'wx', mode:0o600 });
  } catch (err) {
    await service.close();
    throw err;
  }
  return service;
}
module.exports = { startDesktop };

'use strict';

// Source launchers can check a complete install offline, without loading
// camera drivers or executing package code. Only status 2 requests npm repair.
const fs = require('node:fs');
const path = require('node:path');

function checkRuntime(root) {
  const read = file => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
  const manifest = read('package.json');
  const { packages } = read('package-lock.json');
  if (!packages || !packages[''] || !manifest.dependencies) throw Error('Missing dependency list.');
  const direct = Object.entries(manifest.dependencies);
  for (const [name, range] of direct) {
    if (packages[''].dependencies?.[name] !== range || !packages['node_modules/' + name]?.version)
      throw Error('The package files disagree about ' + name + '.');
  }
  for (const [location, item] of Object.entries(packages)) {
    if (!location || item.dev || item.optional || item.devOptional) continue;
    if (!location.startsWith('node_modules/') || location.includes('..') || !item.version)
      throw Error('Invalid runtime package entry.');
    try {
      if (read(path.join(location, 'package.json')).version !== item.version) return location;
    } catch { return location; }
  }
  for (const [name] of direct) {
    try { require.resolve(name, { paths: [root] }); }
    catch { return name; }
  }
  return null;
}

if (require.main === module) {
  try {
    if (Number(process.versions.node.split('.')[0]) < 18)
      throw Error('Install Node.js 18 or later before starting StageTrellis.');
    const missing = checkRuntime(path.join(__dirname, '..'));
    if (missing) {
      console.log('Missing or outdated runtime package: ' + missing);
      process.exitCode = 2;
    }
  } catch (err) {
    console.error('Cannot check StageTrellis installation. ' + err.message);
    process.exitCode = 1;
  }
}

module.exports = { checkRuntime };

const { createHash } = require('node:crypto');
const { realpathSync } = require('node:fs');

module.exports = (root, projectID) => {
  const id = createHash('sha256').update(JSON.stringify([String(projectID ?? ''), realpathSync.native(root).toLowerCase()])).digest('hex').slice(0, 24);
  return id;
};

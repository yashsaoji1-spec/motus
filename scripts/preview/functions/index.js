// Local preview only. Runs the real functions/index.js unchanged, with one
// difference: signed video links need a Google key the emulator doesn't have, so
// links point at the local storage emulator instead. The access check still runs.
if (process.env.FUNCTIONS_EMULATOR !== 'true') throw new Error('Preview functions run in the emulator only.');

const { File } = require('../../../functions/node_modules/@google-cloud/storage');

File.prototype.getSignedUrl = async function () {
  const [meta] = await this.getMetadata();
  const token = ((meta.metadata && meta.metadata.firebaseStorageDownloadTokens) || '').split(',')[0];
  return [`http://127.0.0.1:9199/v0/b/${this.bucket.name}/o/${encodeURIComponent(this.name)}?alt=media&token=${token}`];
};

module.exports = require('../../../functions/index.js');

const fs = require('fs-extra');
const path = require('path');
const { spawn } = require('child_process');
const { PassThrough } = require('stream');

const { AZURE_STORAGE_ACCOUNT, AZURE_STORAGE_KEY } = require('../constants');

const cwd = process.cwd();

const pdfOutputDir = path.join(cwd, 'output');
const concatOutputDir = path.join(pdfOutputDir, 'concatenated');

fs.ensureDirSync(concatOutputDir);

const pdfPath = id => path.join(pdfOutputDir, `${id}.pdf`);

async function removeFiles(ids) {
  if (!AZURE_STORAGE_ACCOUNT || !AZURE_STORAGE_KEY) {
    console.log('Azure credentials not set. Not removing files.');
    return;
  }
  const filenames = ids.map(id => pdfPath(id));
  const removePromises = [];

  filenames.forEach(filename => {
    const createPromise = async () => {
      try {
        await fs.remove(filename);
      } catch (err) {
        console.log(`Pdf ${filename} removal unsuccessful.`);
        console.error(err);
      }
    };

    removePromises.push(createPromise());
  });

  await Promise.all(removePromises);
}

/**
 * Concatenates posters to a multi-page PDF with qpdf and streams the result.
 * qpdf reads pages from the files on disk and writes the result to stdout as it goes,
 * so neither the posters nor the merged PDF are ever held in memory or written to disk
 * as a whole, and the client starts receiving data within seconds.
 * The poster files are removed once qpdf has finished.
 * @param {string[]} ids - Ids of posters in output/, in page order
 * @returns {Promise<Readable>} - The merged PDF. Resolves once qpdf has produced output,
 * and rejects if qpdf fails before that.
 */
async function concatenate(ids) {
  await fs.ensureDir(concatOutputDir);

  const unique = `${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`;
  // The file list goes in an @file so large builds don't hit the argument length limit.
  const listPath = path.join(concatOutputDir, `${unique}.txt`);
  await fs.writeFile(listPath, ids.map(id => pdfPath(id)).join('\n'));

  const qpdf = spawn('qpdf', ['--empty', '--pages', `@${listPath}`, '--', '-'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  qpdf.stderr.on('data', chunk => {
    if (stderr.length < 64 * 1024) stderr += chunk;
  });

  const exited = new Promise(resolve => {
    qpdf.on('error', err => resolve({ code: null, err }));
    qpdf.on('close', code => resolve({ code }));
  });

  // The output is ended only after qpdf has exited, so a failure halfway through
  // aborts the response instead of sending a truncated PDF that looks complete.
  const output = new PassThrough();
  let handedOut = false;
  qpdf.stdout.pipe(output, { end: false });

  // If the client goes away, stop qpdf instead of leaving it blocked on a full pipe.
  output.on('close', () => {
    if (qpdf.exitCode === null) qpdf.kill();
  });

  const qpdfError = ({ code, err }) =>
    new Error(`qpdf failed: ${err ? err.message : `exit code ${code}`} ${stderr}`.trim());

  exited.then(async result => {
    // Exit code 3 means qpdf wrote the output but warned about a damaged input.
    if (result.code === 0 || result.code === 3) {
      if (result.code === 3) console.warn(`qpdf warnings: ${stderr}`);
      output.end();
    } else if (!output.destroyed) {
      // Only pass the error on if a caller holds the stream. Before that, the
      // rejection below reports it, and an unhandled stream error would crash the process.
      output.destroy(handedOut ? qpdfError(result) : undefined);
    }
    await fs.remove(listPath);
    await removeFiles(ids);
  });

  const started = new Promise(resolve => {
    qpdf.stdout.once('data', () => resolve());
  });
  const first = await Promise.race([started.then(() => null), exited]);
  if (first && first.code !== 0 && first.code !== 3) {
    throw qpdfError(first);
  }

  handedOut = true;
  return output;
}

module.exports = {
  concatenate,
  removeFiles,
};

const fs = require('fs-extra');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');

const { AZURE_STORAGE_ACCOUNT, AZURE_STORAGE_KEY } = require('../constants');

const execFileAsync = promisify(execFile);

const cwd = process.cwd();

const pdfOutputDir = path.join(cwd, 'output');
const concatOutputDir = path.join(pdfOutputDir, 'concatenated');

fs.ensureDirSync(concatOutputDir);

const pdfPath = id => path.join(pdfOutputDir, `${id}.pdf`);

/**
 * Concatenates posters to a multi-page PDF with qpdf.
 * qpdf copies page objects from disk instead of holding every poster in memory,
 * so memory stays low even for builds with hundreds of posters.
 * @param {string[]} ids - Ids of posters in output/, in page order
 * @param {string} title - Base name of the resulting file
 * @returns {Promise<string>} - Path of the concatenated PDF
 */
async function concatenate(ids, title) {
  await fs.ensureDir(concatOutputDir);

  const parsedTitle = title.replace(/\//g, '');
  // Unique per request, so concurrent downloads of the same build don't share a file.
  const unique = `${process.pid}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2)}`;
  const filepath = path.join(concatOutputDir, `${parsedTitle}-${unique}.pdf`);
  const tmpPath = `${filepath}.part`;
  // The file list goes in an @file so large builds don't hit the argument length limit.
  const listPath = path.join(concatOutputDir, `${unique}.txt`);

  try {
    await fs.writeFile(listPath, ids.map(id => pdfPath(id)).join('\n'));
    try {
      await execFileAsync('qpdf', ['--empty', '--pages', `@${listPath}`, '--', tmpPath], {
        maxBuffer: 10 * 1024 * 1024,
      });
    } catch (err) {
      // Exit code 3 means qpdf wrote the output but warned about a damaged input.
      if (err.code !== 3) {
        throw new Error(`qpdf failed: ${err.stderr || err.message}`);
      }
      console.warn(`qpdf warnings: ${err.stderr}`);
    }
    await fs.move(tmpPath, filepath);
  } finally {
    await fs.remove(listPath);
    await fs.remove(tmpPath);
  }

  return filepath;
}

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

module.exports = {
  concatenate,
  removeFiles,
};

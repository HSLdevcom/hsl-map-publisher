const {
  Aborter,
  BlockBlobURL,
  ContainerURL,
  ServiceURL,
  SharedKeyCredential,
  StorageURL,
  uploadStreamToBlockBlob,
} = require('@azure/storage-blob');
const path = require('path');
const fs = require('fs-extra');
const {
  AZURE_STORAGE_ACCOUNT,
  AZURE_STORAGE_KEY,
  AZURE_UPLOAD_CONTAINER,
} = require('../constants');
const { pipeline: streamPipeline } = require('stream/promises');
const pMap = require('p-map');

const pdfOutputDir = path.join(__dirname, '..', 'output');
const pdfPath = id => path.join(pdfOutputDir, `${id}.pdf`);
const csvPath = id => path.join(pdfOutputDir, `${id}.csv`);

async function uploadStream(containerURL, filePath, aborter) {
  const fp = path.resolve(filePath);

  const fileName = path.basename(fp).replace('.md', '-stream.md');

  const blockBlobURL = BlockBlobURL.fromContainerURL(containerURL, fileName);

  const stream = fs.createReadStream(fp);

  const uploadOptions = {
    bufferSize: 4000000,
    maxBuffers: 10,
  };

  return uploadStreamToBlockBlob(
    aborter,
    stream,
    blockBlobURL,
    uploadOptions.bufferSize,
    uploadOptions.maxBuffers,
  );
}

async function uploadPosterToCloud(filePath) {
  const account = AZURE_STORAGE_ACCOUNT;
  const accountKey = AZURE_STORAGE_KEY;
  const containerName = AZURE_UPLOAD_CONTAINER;

  if (!account || !accountKey) {
    console.log(
      'Azure credentials not set. Set the AZURE_STORAGE_ACCOUNT and AZURE_STORAGE_KEY env variables. Upload canceled and poster will not be removed locally.',
    );
    return false;
  }

  const fileExists = await fs.pathExists(filePath);

  if (!fileExists) {
    console.log('No file to upload. Exiting.');
    return false;
  }

  console.log(`Uploading poster ${filePath} to Azure.`);

  const credentials = new SharedKeyCredential(account, accountKey);
  const pipeline = StorageURL.newPipeline(credentials);
  const serviceURL = new ServiceURL(`https://${account}.blob.core.windows.net`, pipeline);
  const aborter = Aborter.timeout(5 * 60000);

  const containerURL = ContainerURL.fromServiceURL(serviceURL, containerName);

  try {
    await uploadStream(containerURL, filePath, aborter);
  } catch (err) {
    console.log('File upload unsuccessful.');
    console.error(err);
    return false;
  }
  console.log('File upload successful.');

  try {
    await fs.remove(filePath);
  } catch (err) {
    console.log(`File ${filePath} removal unsuccessful.`);
    console.error(err);
  }

  return true;
}

// Each download streams to disk, so this only bounds open connections and file handles.
const DOWNLOAD_CONCURRENCY = 20;

// Streams a blob straight to disk. The file is written under a temporary name and
// renamed when complete, so an interrupted download never looks like a finished one.
async function downloadBlobToFile(containerURL, blobName, filePath, aborter) {
  const blockBlobURL = BlockBlobURL.fromContainerURL(containerURL, blobName);
  const downloadResponse = await blockBlobURL.download(aborter, 0);
  const tmpPath = `${filePath}.${process.pid}-${Date.now()}.part`;
  try {
    await fs.ensureDir(path.dirname(filePath));
    await streamPipeline(downloadResponse.readableStreamBody, fs.createWriteStream(tmpPath));
    await fs.move(tmpPath, filePath, { overwrite: true });
  } catch (err) {
    await fs.remove(tmpPath);
    throw err;
  }
}

async function downloadPostersFromCloud(posterIds, spreadSheetIds = []) {
  const account = AZURE_STORAGE_ACCOUNT;
  const accountKey = AZURE_STORAGE_KEY;
  const containerName = AZURE_UPLOAD_CONTAINER;

  const credentials = new SharedKeyCredential(account, accountKey);
  const pipeline = StorageURL.newPipeline(credentials);
  const serviceURL = new ServiceURL(`https://${account}.blob.core.windows.net`, pipeline);
  const aborter = Aborter.timeout(5 * 60000);

  const containerURL = ContainerURL.fromServiceURL(serviceURL, containerName);

  const files = [
    ...posterIds.map(id => ({ id, filePath: pdfPath(id), blobName: `${id}.pdf` })),
    ...spreadSheetIds.map(id => ({ id, filePath: csvPath(id), blobName: `${id}.csv` })),
  ];

  // Results keep the input order. Failed downloads are null and filtered out.
  const results = await pMap(
    files,
    async ({ id, filePath, blobName }) => {
      if (await fs.pathExists(filePath)) {
        console.log(`Poster "${id}" already exists locally. Skipping download.`);
        return id;
      }
      try {
        await downloadBlobToFile(containerURL, blobName, filePath, aborter);
        return id;
      } catch (err) {
        console.log(`Something went wrong downloading blob ${blobName}.`);
        console.error(err);
        return null;
      }
    },
    { concurrency: DOWNLOAD_CONCURRENCY },
  );

  const downloadedPosterIds = results.filter(id => id !== null);
  console.log(`Posters downloaded: ${downloadedPosterIds.length}.`);

  return downloadedPosterIds;
}

module.exports = {
  uploadPosterToCloud,
  downloadPostersFromCloud,
};

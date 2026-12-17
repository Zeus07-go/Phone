// TUS offsets and upload URLs stay inside the encrypted device vault.
export function sendFile({
  Upload,
  blob,
  path,
  bucket,
  origin,
  token,
  apikey,
  resume,
  remember,
  report,
  signal,
}) {
  const endpoint = origin + '/storage/v1/upload/resumable';
  const allowed = (url) => {
    const u = new URL(url);
    return u.origin === origin && u.pathname.startsWith('/storage/v1/upload/resumable');
  };
  return new Promise((resolve, reject) => {
    let stopped = false;
    const done = (err) => {
      if (stopped) return;
      stopped = true;
      signal?.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve();
    };
    const abort = () => {
      void transfer.abort(false).catch(() => {});
      done(Object.assign(Error('Upload paused'), { permanent: true }));
    };
    const transfer = new Upload(blob, {
      endpoint,
      uploadUrl: resume && allowed(resume) ? resume : null,
      chunkSize: 6 * 1024 * 1024,
      uploadDataDuringCreation: true,
      storeFingerprintForResuming: false,
      retryDelays: [0, 1000, 3000, 6000],
      metadata: {
        bucketName: bucket,
        objectName: path,
        contentType: 'application/octet-stream',
        cacheControl: '3600',
      },
      onBeforeRequest(req) {
        if (!allowed(req.getURL())) throw Error('Unexpected upload origin');
        req.setHeader('Authorization', 'Bearer ' + token);
        req.setHeader('apikey', apikey);
      },
      onUploadUrlAvailable: () => {
        if (transfer.url && allowed(transfer.url)) remember(transfer.url);
      },
      onProgress: (n, total) => {
        if (!stopped) report(n, total);
      },
      onSuccess: () => done(),
      onError: (err) =>
        done(
          Object.assign(Error('Upload interrupted'), {
            status: err.originalResponse?.getStatus(),
            permanent: navigator.onLine,
          }),
        ),
    });
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    transfer.start();
  });
}

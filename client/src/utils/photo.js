// Profile photos are shrunk in the browser to a small square JPEG before upload, so a
// phone camera picture (several MB) becomes ~10 KB that the server can store per driver.

const SIZE_PX = 160;
const QUALITY = 0.8;

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file is not a picture we can read.'));
    };
    img.src = url;
  });
}

/** A centre-cropped square JPEG data URL from an image File. */
export async function photoFileToDataUrl(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('Choose a photo (JPEG or PNG).');
  const img = await loadImage(file);
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const canvas = document.createElement('canvas');
  canvas.width = SIZE_PX;
  canvas.height = SIZE_PX;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(
    img,
    (img.naturalWidth - side) / 2,
    (img.naturalHeight - side) / 2,
    side,
    side,
    0,
    0,
    SIZE_PX,
    SIZE_PX
  );
  return canvas.toDataURL('image/jpeg', QUALITY);
}

const CHAT_MAX_SIDE_PX = 1024;
const CHAT_MAX_BYTES = 330 * 1024; // the server takes up to 350 KB

/**
 * A chat photo: the whole picture (not cropped), long side at most 1024 px, as a JPEG data
 * URL small enough to send. A phone camera shot of several MB ends up around 100 KB.
 */
export async function photoFileToChatImage(file) {
  if (!file?.type?.startsWith('image/')) throw new Error('Choose a photo (JPEG or PNG).');
  const img = await loadImage(file);
  let side = CHAT_MAX_SIDE_PX;
  for (let attempt = 0; attempt < 4; attempt++) {
    const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    // base64 is 4/3 the size of the bytes it carries
    if ((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75 <= CHAT_MAX_BYTES) return dataUrl;
    side = Math.round(side * 0.75);
  }
  throw new Error('That photo is too large to send.');
}

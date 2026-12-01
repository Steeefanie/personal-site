export const isHeifFile = (file: File) =>
  /\.(?:heic|heif)$/i.test(file.name)
  || ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(file.type);

export const visibleContentSize = (
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
) => {
  const maxAnalysisEdge = 1600;
  const scale = Math.min(1, maxAnalysisEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.floor(sourceWidth * scale));
  const height = Math.max(1, Math.floor(sourceHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    canvas.width = 0;
    canvas.height = 0;
    return { width: sourceWidth, height: sourceHeight };
  }

  context.drawImage(source, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  canvas.width = 0;
  canvas.height = 0;

  let minY = -1;
  for (let y = 0; y < height && minY < 0; y += 1) {
    const rowStart = y * width * 4 + 3;
    const rowEnd = rowStart + width * 4;
    for (let index = rowStart; index < rowEnd; index += 4) {
      if (pixels[index] > 1) { minY = y; break; }
    }
  }
  if (minY < 0) return { width: sourceWidth, height: sourceHeight };

  let maxY = minY;
  for (let y = height - 1; y > minY; y -= 1) {
    const rowStart = y * width * 4 + 3;
    const rowEnd = rowStart + width * 4;
    let found = false;
    for (let index = rowStart; index < rowEnd; index += 4) {
      if (pixels[index] > 1) { found = true; break; }
    }
    if (found) { maxY = y; break; }
  }

  const rowStride = width * 4;
  let minX = -1;
  for (let x = 0; x < width && minX < 0; x += 1) {
    const colStart = minY * rowStride + x * 4 + 3;
    const colEnd = maxY * rowStride + x * 4 + 3;
    for (let index = colStart; index <= colEnd; index += rowStride) {
      if (pixels[index] > 1) { minX = x; break; }
    }
  }
  if (minX < 0) return { width: sourceWidth, height: sourceHeight };

  let maxX = minX;
  for (let x = width - 1; x > minX; x -= 1) {
    const colStart = minY * rowStride + x * 4 + 3;
    const colEnd = maxY * rowStride + x * 4 + 3;
    let found = false;
    for (let index = colStart; index <= colEnd; index += rowStride) {
      if (pixels[index] > 1) { found = true; break; }
    }
    if (found) { maxX = x; break; }
  }

  if (minX === 0 && maxX === width - 1 && minY === 0 && maxY === height - 1) {
    return { width: sourceWidth, height: sourceHeight };
  }
  return { width: maxX - minX + 1, height: maxY - minY + 1 };
};

import Modules from 'modules'

// Poco only blits bitmaps in its compiled display format. CoreS3 uses RGB565BE;
// passing an RGB565LE bitmap to that display is silently ignored by the native renderer.
export function bitmapTarget(Bitmap) {
  const config = Modules.importNow('mc/config')
  const format = Bitmap[String(config?.format ?? 'RGB565LE')]
  if (format === undefined || (format !== Bitmap.RGB565LE && format !== Bitmap.RGB565BE))
    throw new Error('Display requires an unsupported bitmap format')
  return { format, bigEndian: format === Bitmap.RGB565BE }
}

export function copyRGB565(destination, source, sourceBigEndian, target) {
  if (destination.length !== source.length || source.length % 2)
    throw new RangeError('Invalid RGB565 pixel buffer')
  if (Boolean(sourceBigEndian) === target.bigEndian) destination.set(source)
  else {
    for (let i = 0; i < source.length; i += 2) {
      const first = source[i], second = source[i + 1]
      destination[i] = second
      destination[i + 1] = first
    }
  }
}

// QR pixels and compressed artwork palettes are stored in little-endian order.
export function prepareRGB565LE(bytes, target) {
  if (target.bigEndian) copyRGB565(bytes, bytes, false, target)
  return bytes
}

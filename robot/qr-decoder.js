import { scanFrame, scanFrameSteps } from './vendor/cam2qr.js'
export default class Cam2QRDecoder {
  input(frame) {
    const { width, height, imageType, buffer } = frame
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 80 || height < 80 || width > 320 || height > 240 || width % 2 || height % 2)
      throw new RangeError('QR frame exceeds the configured size limit')
    if (!['rgb565le', 'rgb565be'].includes(imageType)) throw new TypeError('QR frame must be RGB565')
    if (!buffer || buffer.byteLength !== width * height * 2) throw new RangeError('Invalid RGB565 byte length')
    return { data: new Uint8Array(buffer), width, height, bigEndian: imageType === 'rgb565be' }
  }
  decode(frame) {
    return this.result(scanFrame(this.input(frame), { tryInverted: false, parseContent: false }))
  }
  async decodeAsync(frame, { yield: yieldControl = async () => {} } = {}) {
    // Keep all camera pixels: reducing resolution loses the smaller/distant personal QR codes.
    // The caller injects a real Timer yield; a microtask-only await cannot service Piu/touch.
    const steps = scanFrameSteps(this.input(frame), { tryInverted: false, parseContent: false })
    try {
      while (true) {
        const step = steps.next()
        if (step.done) return this.result(step.value)
        await yieldControl(step.value)
      }
    } finally { steps.return() }
  }
  result({ results, detections }) {
    const result = results[0]
    const payload = result && /^SC1:[A-Za-z0-9_-]{10}$/.test(result.text) ? result.text : undefined
    // A finder pattern is not proof of a decoded claim. The hints distinguish these steps honestly.
    this.observation = payload ? 'read' : result ? 'wrong' : detections.length ? 'detected' : 'searching'
    return payload
  }
  close() {}
}

// Twill's character: what he says, the little tunes he chirps, and noticing movement in the camera image.
// Balloon text is capped at 28 characters (see mod.js).
export const LINES = ['Got a QR? Show me!', "Hi, I'm Twill!", 'Text me a link, get a card!', 'I write links to NFC cards!',
  'Psst... free NFC cards here!', 'Hello, human!', 'Beep boop. Hi there!', 'I can read QR codes!', 'Come say hi!',
  'Hold up your QR code!', 'I love a good link.', 'Ask me about NFC!', 'Link in, card out!', 'Look at me, I read QRs!',
  'Is anybody out there?', 'Tap, scan, done!']
export const CHEERS = ['Boom! Nailed it!', 'Link secured!', 'Go tap it on your phone!', 'Another one! Woohoo!',
  "That's a wrap! Enjoy!", 'Look at you, a card!', 'High five! (I have no hands)']
export const GREETINGS = ['Hey you!', 'Oh, hello!', 'Well hi there!', 'I see you!', 'Hi, human!', 'Over here!', 'Psst... hey!']
export const WAITING_FACES = ['Yaaawn...', 'Wait... what?', 'Hmm... *looks around*', 'La la la...', 'Beep boop!']

// [hertz, milliseconds] notes.
export const CHIRPS = {
  hello: [[880, 70], [1320, 90]],
  done: [[1047, 80], [1319, 80], [1568, 80], [2093, 200]],
  sad: [[660, 120], [494, 120], [392, 220]],
  yawn: [[523, 140], [440, 160], [330, 260]],
  random: [
    [[1568, 60], [1568, 60], [2093, 120]],
    [[1200, 50], [900, 50], [1200, 50], [900, 50]],
    [[784, 80], [988, 80], [1175, 80], [1568, 140]],
    [[2093, 50], [1568, 50], [1047, 100]],
    [[600, 60], [1200, 120]],
  ],
}
export const COLORS = [[0xef, 0x22, 0x3a], [0xff, 0xff, 0xff], [0xef, 0x22, 0x3a], [0xff, 0x90, 0x00], [0x00, 0xb0, 0xff]]

export const pick = list => list[Math.floor(Math.random() * list.length)]
// A random entry that is not the one just used.
export function pickOther(list, last) {
  if (list.length < 2) return list[0]
  let next
  do next = pick(list); while (next === last)
  return next
}
export async function play(audio, notes, volume) {
  for (const [hz, ms] of notes) await audio.tone(hz, ms, volume)
}

const COLUMNS = 20, ROWS = 15, CHANGED = 24, STREAK = 2
// Someone walking by, from the same camera frames used to look for QRs: a sparse grid of the green channel is
// compared with the last frame, and a lot of it changing for two frames in a row counts as movement. While the head
// moves itself the whole picture shifts, so callers `mute()` for a moment around every movement of their own.
export class MotionSense {
  constructor({ fraction = 0.1, cooldown = 15000 } = {}) {
    Object.assign(this, { fraction, cooldown })
    this.previous = undefined
    this.streak = 0
    this.mutedUntil = 0
    this.nextAllowed = 0
  }
  mute(until) { this.mutedUntil = Math.max(this.mutedUntil, until); this.previous = undefined; this.streak = 0 }
  see(frame, now) {
    if (now < this.mutedUntil) return false
    const { width, height, buffer } = frame
    const bytes = new Uint8Array(buffer), grid = new Uint8Array(COLUMNS * ROWS)
    for (let row = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) {
      const at = (Math.floor(row * height / ROWS) * width + Math.floor(column * width / COLUMNS)) * 2
      grid[row * COLUMNS + column] = (((bytes[at] | bytes[at + 1] << 8) >> 5) & 63) << 2
    }
    const previous = this.previous
    this.previous = grid
    if (!previous) return false
    let changed = 0
    for (let i = 0; i < grid.length; i++) if (Math.abs(grid[i] - previous[i]) > CHANGED) changed++
    this.streak = changed >= grid.length * this.fraction ? this.streak + 1 : 0
    if (this.streak < STREAK || now < this.nextAllowed) return false
    this.streak = 0
    this.nextAllowed = now + this.cooldown
    return true
  }
}

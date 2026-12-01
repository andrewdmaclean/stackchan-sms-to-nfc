import 'piu/MC'

const COLORS = { blue: '#006DFF', red: '#B10F23', green: '#006B4B', yellow: '#FFD600' }
export const identityLines = (name, width = 13) => {
  let text = String(name || 'Twill').trim().slice(0, 24)
  const lines = []
  while (text.length > width) {
    const space = text.lastIndexOf(' ', width)
    const at = space > 3 ? space : width
    lines.push(text.slice(0, at)); text = text.slice(at).trim()
  }
  if (text) lines.push(text)
  return lines
}
export default function createIdentityScreen({ name, color = 'none' } = {}) {
  const fill = COLORS[color] || '#000D25'
  const foreground = color === 'yellow' ? '#000D25' : '#ffffff'
  const label = (text, top, size = 24) => new Label(null, { left: 8, right: 8, top, height: 32,
    style: new Style({ font: `${size}px Open Sans`, color: foreground }), string: text })
  const lines = identityLines(name)
  return new Container(null, { left: 0, right: 0, top: 0, bottom: 0, skin: new Skin({ fill }), contents: [
    label('This is', 8, 20),
    ...lines.map((line, index) => label(line, 58 + index * 32)),
    ...(COLORS[color] ? [label(color[0].toUpperCase() + color.slice(1), 164, 20)] : []),
    label('Back to start shortly.', 205, 16),
  ] })
}

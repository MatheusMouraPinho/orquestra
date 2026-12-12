// Gera o ícone do app (o mesmo círculo em degradê Claude → GPT do logo da barra lateral).
// Saída: build/icon.ico (exe, instalador e janela) e build/icon.png (512 px). Uso: npm run gen:icon
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'build')

// mesmas cores de --color-claude e --color-gpt (src/renderer/src/index.css)
const FROM = [0xd9, 0x77, 0x57]
const TO = [0x19, 0xa6, 0x7f]
const SS = 4 // amostras por eixo em cada pixel (borda suave)

// degradê em OKLab, como o Tailwind 4 faz (em RGB o meio fica acinzentado)
const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const gam = (v) => Math.round(255 * Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)))
function toLab([r, g, b]) {
  ;[r, g, b] = [lin(r), lin(g), lin(b)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
function fromLab([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  return [gam(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), gam(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), gam(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)]
}
const LAB_FROM = toLab(FROM)
const LAB_TO = toLab(TO)
const mix = (t) => fromLab(LAB_FROM.map((v, k) => v + (LAB_TO[k] - v) * t))

function render(size) {
  const px = Buffer.alloc(size * size * 4)
  const margin = size <= 32 ? 0.5 : size * 0.03 // nos pequenos o círculo ocupa tudo, para não sumir na barra
  const r = size / 2 - margin
  const c = size / 2
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let hit = 0
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const dx = x + (sx + 0.5) / SS - c
          const dy = y + (sy + 0.5) / SS - c
          if (dx * dx + dy * dy <= r * r) hit++
        }
      const a = hit / (SS * SS)
      // degradê na diagonal (de cima à esquerda para baixo à direita, como o bg-gradient-to-br),
      // de ponta a ponta do círculo, para as duas cores aparecerem puras nas bordas
      const proj = (x + 0.5 - c + (y + 0.5 - c)) / Math.SQRT2
      const t = Math.min(1, Math.max(0, (proj + r) / (2 * r)))
      const [R, G, B] = mix(t)
      const i = (y * size + x) * 4
      px[i] = R
      px[i + 1] = G
      px[i + 2] = B
      px[i + 3] = Math.round(a * 255)
    }
  }
  return px
}

const CRC = new Int32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c
})
function crc32(buf) {
  let c = -1
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
function png(size) {
  const rgba = render(size)
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // 8 bits por canal
  ihdr[9] = 6 // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

// Imagem BMP de ICO (32 bits com alfa + máscara AND): os tamanhos pequenos ficam assim porque nem tudo
// no Windows lê PNG dentro do ICO abaixo de 256 px
function bmp(size) {
  const rgba = render(size)
  const maskRow = Math.ceil(size / 32) * 4
  const head = Buffer.alloc(40)
  head.writeUInt32LE(40, 0)
  head.writeInt32LE(size, 4)
  head.writeInt32LE(size * 2, 8) // altura dobrada: cor + máscara
  head.writeUInt16LE(1, 12)
  head.writeUInt16LE(32, 14)
  head.writeUInt32LE(size * size * 4 + maskRow * size, 20)
  const color = Buffer.alloc(size * size * 4)
  const mask = Buffer.alloc(maskRow * size)
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y // BMP guarda de baixo para cima
    for (let x = 0; x < size; x++) {
      const s = (y * size + x) * 4
      const d = (row * size + x) * 4
      color[d] = rgba[s + 2]
      color[d + 1] = rgba[s + 1]
      color[d + 2] = rgba[s]
      color[d + 3] = rgba[s + 3]
      if (rgba[s + 3] === 0) mask[row * maskRow + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return Buffer.concat([head, color, mask])
}

function ico(sizes) {
  const imgs = sizes.map((s) => (s >= 256 ? png(s) : bmp(s)))
  const head = Buffer.alloc(6 + 16 * sizes.length)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(sizes.length, 4)
  let offset = head.length
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i
    head[e] = s >= 256 ? 0 : s
    head[e + 1] = s >= 256 ? 0 : s
    head.writeUInt16LE(1, e + 4) // planos
    head.writeUInt16LE(32, e + 6) // bits por pixel
    head.writeUInt32LE(imgs[i].length, e + 8)
    head.writeUInt32LE(offset, e + 12)
    offset += imgs[i].length
  })
  return Buffer.concat([head, ...imgs])
}

mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'icon.ico'), ico([16, 20, 24, 32, 40, 48, 64, 128, 256]))
writeFileSync(join(out, 'icon.png'), png(512))
console.log('ícone gerado em', out)

import { PNG } from 'pngjs'
import { writeFileSync } from 'node:fs'

// Draw the worlds on a common pixel grid. Scene exports omit the cover characters.
const w = 480,
  h = 216
let seed = 42
function rand(n: number) {
  seed = (seed * 16807) % 2147483647
  return Math.floor((n * seed) / 2147483647)
}
let img: PNG
function rect(x: number, y: number, a: number, b: number, c: string) {
  const v = parseInt(c, 16)
  for (let j = Math.max(0, Math.floor(y)); j < Math.min(h, Math.floor(y + b)); j++)
    for (let i = Math.max(0, Math.floor(x)); i < Math.min(w, Math.floor(x + a)); i++)
      img.data.writeUInt32BE(v * 256 + 255, (j * w + i) * 4)
}
function oval(x: number, y: number, a: number, b: number, c: string) {
  for (let i = -b; i <= b; i++) {
    const n = Math.round(a * Math.sqrt(1 - (i / b) ** 2))
    rect(x - n, y + i, 2 * n + 1, 1, c)
  }
}
function line(x: number, y: number, u: number, v: number, c: string, s = 1) {
  const n = Math.max(1, Math.abs(u - x), Math.abs(v - y))
  for (let i = 0; i <= n; i++) rect(x + ((u - x) * i) / n, y + ((v - y) * i) / n, s, s, c)
}
function mix(a: string, b: string, t: number) {
  return [0, 2, 4]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
}
function shine(x: number, y: number, s: number, c = 'fff5ca') {
  rect(x - s, y, 2 * s + 1, 1, c)
  rect(x, y - s, 1, 2 * s + 1, c)
}
function cloud(x: number, y: number, a: number, c: string) {
  for (let k = 0; k < 12; k++) oval(x + rand(a * 2) - a, y - rand(7), 4 + rand(a), 2 + rand(6), c)
}
function hill(y: number, color: string, amp: number) {
  let d = 0
  for (let x = 0; x < w; x++) {
    d = d * 0.96 + rand(5) - 2
    const top = y + amp * (Math.sin(x / 41) + Math.cos(x / 17) * 0.48) + d
    rect(x, top, 1, h, color)
  }
}
function tree(x: number, y: number, size: number, color: string) {
  rect(x, y - size, 3, size, color)
  for (let i = 0; i < 5; i++) {
    for (let k = 0; k < size * 0.26; k++) {
      const a = Math.floor(k * 0.45 + i * 0.7)
      rect(x - a, y - size + i * size * 0.15 + k, 2 * a + 2, 1, color)
    }
  }
}
const skies = [
  ['171653', '7760c7', 'ff929d', '38245a', '211841', '110f2c'],
  ['126785', '64cfa6', 'ffe7a0', '378979', '145455', '092e37'],
  ['230e52', '9731bd', 'ff6b97', '5d286c', '311655', '130f35'],
  ['0957b5', '30b9ee', 'ffe6b2', '29a1ce', '1158a0', '102d73'],
  ['812c74', 'f56b68', 'ffcd6b', 'ce5052', '972951', '471942'],
  ['100d39', '46237f', 'f078c4', '62309e', '361765', '180e3a'],
]
function tower(x: number, y: number, n: number, s: number) {
  for (let j = 0; j < n; j++) {
    const width = (14 - j * 1.4) * s
    rect(x - width / 2, y - 15 * s, width, 16 * s, '24173f')
    for (let k = -2; k <= 2; k++)
      rect(x + k * 2 * s, y - 10 * s, s, 4 * s, rand(3) ? 'ff9778' : 'ae5079')
    for (let i = -width; i <= width; i++) {
      const top = y - 21 * s + Math.sqrt(Math.abs(i / width)) * 9 * s
      rect(x + i, top, 1, Math.max(1, y - 10 * s - top), '24173f')
      rect(x + i, top, 1, 1, 'b471a0')
    }
    for (const side of [-1, 1])
      line(x + side * width * 0.72, y - 13 * s, x + side * width, y - 16 * s, '24173f', 2)
    y -= 14 * s
  }
  rect(x - 1, y - 17 * s, 2, 15 * s, '24173f')
  oval(x, y - 17 * s, 1, 2, 'ffcd90')
}
function blossom(x: number, y: number, s: number) {
  for (let i = 0; i < 90; i++) {
    const a = x + rand(s * 2) - s,
      b = y + rand(s) - s / 2
    oval(a, b, rand(8) + 2, rand(4) + 2, ['83285c', 'bd3971', 'ee5581', 'ff88a0'][Math.floor(i / 23)])
  }
}
function scene(index: number) {
  const [a, b, c, d, e, f] = skies[index]
  for (let y = 0; y < h; y++)
    rect(0, y, w, 1, y < 95 ? mix(a, b, y / 95) : mix(b, c, Math.min(1, (y - 95) / 55)))
  for (let i = 0; i < 160; i++)
    shine(rand(w), rand(125), i % 17 === 0 ? 2 : 0, i % 3 ? 'ffebce' : 'a69dea')
  const mx = index === 0 ? 335 : 293
  for (let r = 60; r > 40; r -= 2) oval(mx, 74, r, r, mix(b, 'ffc0b0', (60 - r) / 21))
  oval(mx, 74, 41, 41, 'fff3ce')
  if (index === 5) {
    oval(mx + 6, 67, 38, 38, 'ee70af')
    for (let i = 0; i < 5; i++) line(212, 112 + i, 380, 44 + i, 'ffd5af', 2)
  }
  if (index === 2) for (let i = 0; i < 9; i++) rect(mx - 42, 72 + i * 5, 85, 1 + i / 3, b)
  for (let i = 0; i < 18; i++) {
    const x = rand(w),
      y = 70 + rand(69)
    cloud(x, y, 18, mix(b, c, y / 175))
    rect(x - 37, y, 74, 1, 'ffccd4')
  }
  hill(143, d, 11)
  hill(160, e, 13)
  if (index === 0) {
    tower(211, 154, 4, 1.1)
    tower(415, 160, 6, 1.4)
    tower(137, 164, 3, 1)
    for (let x = 0; x < w; x += 12) {
      const y = 154 + rand(19)
      rect(x, y, 15, 40, e)
      rect(x + 3, y + 4, 2, 3, 'ffca85')
      line(x - 4, y, x + 8, y - 5, e, 3)
      line(x + 8, y - 5, x + 17, y, e, 3)
    }
    for (let i = 0; i < 11; i++) {
      const x = rand(w),
        y = 55 + rand(66)
      rect(x, y, 6, 8, 'fc6559')
      rect(x + 1, y + 1, 4, 5, 'ffb762')
      rect(x + 1, y - 1, 4, 1, f)
    }
    for (const side of [1, -1]) {
      const x = side === 1 ? 0 : 479
      line(x, 107, x + side * 33, 32, f, 7)
      line(x + side * 33, 32, x + side * 94, 8, f, 5)
      for (let k = 0; k < 9; k++) blossom(x + side * rand(93), rand(39) - 5, 19)
    }
    for (let i = 0; i < 125; i++) rect(rand(w), rand(h), rand(4) + 1, 2, 'ff85a4')
  } else if (index === 1) {
    for (let j = 0; j < 3; j++)
      for (let i = 0; i < 32; i++) tree(rand(w), 172 + j * 13, 28 + rand(45), [d, e, f][j])
    for (const x of [28, 102, 388, 458]) {
      rect(x - 9, 0, 20, 200, f)
      for (let i = 0; i < 20; i++)
        oval(x + rand(90) - 45, rand(45), 16 + rand(20), 11 + rand(19), rand(2) ? e : f)
    }
    for (let i = 0; i < 75; i++) shine(rand(w), rand(190), 1, 'eeff95')
  } else if (index === 2) {
    for (let j = 0; j < 2; j++)
      for (let x = 0; x < w; x += 18 + rand(16)) {
        const y = 65 + rand(73) + j * 28
        rect(x, y, 25, 140, [e, f][j])
        rect(x + 4, y - 6, 14, 8, e)
        rect(x + 9, y - 22, 1, 20, e)
        for (let k = 0; k < 14; k++)
          rect(x + rand(6) * 4, y + 3 + rand(17) * 4, 3, 2, rand(2) ? '56d9ff' : 'ff4b99')
        rect(x, y, 1, 45, '8e35cd')
      }
    for (let y = 165; y < h; y++) rect(0, y, w, 1, mix('df54bd', f, (y - 165) / 50))
    for (let i = -20; i <= 20; i++) line(255, 164, 255 + i * 41, 216, 'f985dd')
  } else if (index === 3) {
    for (let y = 133; y < h; y++) rect(0, y, w, 1, mix('72fff2', f, (y - 133) / 85))
    for (let i = 0; i < 330; i++)
      rect(rand(w), 136 + rand(79), rand(16) + 1, 1, rand(2) ? '9af7fd' : '4f9fea')
    for (const x of [60, 110, 429]) {
      line(x, 196, x + 20, 70, f, 7)
      for (let i = -5; i <= 5; i++) line(x + 20, 70, x + 20 + 11 * i, 40 + Math.abs(i) * 8, e, 6)
    }
  } else if (index === 4) {
    for (const x of [31, 81, 137, 368, 410]) {
      const y = 73 + rand(56)
      rect(x, y, 41, 100, d)
      rect(x + 5, y, 9, 62, 'f68250')
      rect(x - 3, y, 49, 6, e)
    }
    hill(166, e, 10)
    for (let i = 0; i < 14; i++) {
      const x = rand(w)
      rect(x, 141, 5, 58, f)
      rect(x - 6, 164, 16, 4, f)
      rect(x - 7, 153, 3, 13, f)
    }
  } else {
    for (let i = 0; i < 23; i++) {
      const x = rand(w),
        y = rand(150)
      line(x, y, x + rand(32), y - 10, 'ff78b8')
      shine(x, y, 2)
    }
  }
  if (index !== 2 && index !== 3) hill(190, f, 5)
  if (index === 0) {
    for (let i = 0; i < 7; i++) {
      rect(0, 180 + i * 6, 480, 5, '322353')
      for (let x = 0; x < 480; x += 10) line(x, 180 + i * 6, x - 3, 183 + i * 6, '67477e', 2)
    }
  }
}
function character(index: number) {
  const x = index === 0 ? 326 : 259
  const y = index === 0 ? 139 : 136
  const dark = '100e27'
  if (index === 2) {
    rect(153, 139, 195, 33, dark)
    rect(170, 129, 161, 22, '7331ad')
    rect(197, 110, 105, 29, dark)
    rect(204, 114, 90, 16, '36cee6')
    rect(161, 140, 179, 6, 'fc549d')
    rect(180, 149, 135, 13, '2a174d')
    for (const k of [165, 298]) {
      rect(k, 148, 35, 8, 'ff235a')
      rect(k, 148, 35, 3, 'ffd4bf')
      rect(k, 165, 25, 13, dark)
    }
    rect(233, 156, 32, 7, '62ebff')
    for (let i = 0; i < 10; i++) rect(140 + rand(200), 176 + rand(20), rand(55), 2, 'f34488')
    return
  }
  if (index === 5) {
    for (let k = 0; k < 120; k++) {
      const u = rand(110)
      rect(x - 16 - u, y + 11 + u * 0.31 + rand(13), rand(12) + 1, 2, rand(2) ? '54eaff' : 'fb9cff')
    }
    for (let i = 0; i < 64; i++) {
      const v = x - 31 + i,
        t = y + 11 - i * 0.32
      const a = i < 15 ? i * 0.8 : Math.min(11, (64 - i) * 0.5)
      rect(v, t - a, 1, a * 2, 'b6b3f4')
      rect(v, t - a, 1, a, 'fffbea')
      if (i < 28) rect(v, t - a - 13 + i * 0.44, 1, 14 - i * 0.43, 'ff596e')
      rect(v, t + a, 1, 3, '342e71')
    }
    oval(x + 4, y - 3, 9, 9, '443477')
    oval(x + 5, y - 4, 6, 6, '45daff')
    rect(x + 3, y - 8, 5, 3, 'e7feff')
    for (let k = 0; k < 8; k++) shine(170 + rand(200), 95 + rand(90), rand(4) + 1)
    return
  }
  if (index === 3) {
    for (let i = 0; i < 3; i++) {
      const left = 189 + i * 54,
        top = 144 - Math.sin(i * 2) * 16
      for (let j = 0; j < 8; j++) oval(left + j, top, 12, 16, 'bd581f')
      oval(left, top, 12, 16, 'ffed86')
      oval(left, top, 9, 13, 'ffad24')
      rect(left - 2, top - 7, 5, 15, 'fff2a3')
      shine(left - 8, top - 12, 5)
    }
    return
  }
  if (index === 4) {
    for (let i = 0; i < 110; i++) {
      const u = rand(128)
      rect(x - 5 - u, y + 28 - rand(4 + u / 6), rand(14) + 1, 2, rand(2) ? 'ffcb64' : 'ff8149')
    }
    for (const k of [-33, 32]) {
      oval(x + k, y + 24, 17, 17, dark)
      oval(x + k, y + 24, 11, 11, 'ac4851')
      oval(x + k, y + 24, 6, 6, 'ffe2a6')
    }
    line(x - 35, y + 21, x + 25, y - 4, dark, 6)
    line(x + 21, y - 5, x + 32, y + 23, dark, 5)
    rect(x - 29, y + 2, 46, 10, 'ee493b')
    rect(x - 23, y, 41, 5, 'ffd982')
    line(x - 6, y - 13, x + 23, y - 7, dark, 5)
    line(x - 19, y + 3, x - 9, y - 16, dark, 12)
    oval(x - 4, y - 21, 13, 13, 'fff0ac')
    rect(x - 3, y - 26, 13, 8, dark)
    return
  }
  const accent = ['fa314f', 'ff9851', '', 'ff5e45', 'ef4d40', '67e5ff'][index]
  for (let i = 0; i < 84; i++) {
    const yy = y - 1 - Math.floor(Math.sin(i / 10) * 6 + i / 6)
    rect(x - 8 - i, yy, 1, 9 - i / 13, accent)
    rect(x - 8 - i, yy, 1, 2, 'ff9b79')
    if (i > 40) rect(x - 8 - i, yy + 14 - i / 12, 1, 3, 'de2450')
  }
  line(x - 2, y + 12, x - 25, y + 31, dark, 10)
  line(x + 3, y + 12, x + 23, y + 31, dark, 10)
  rect(x - 30, y + 34, 15, 7, dark)
  rect(x + 21, y + 34, 19, 7, dark)
  rect(x - 11, y, 28, 24, dark)
  rect(x - 10, y + 13, 25, 4, '5b4883')
  line(x + 9, y + 8, x + 27, y - 4, dark, 8)
  line(x - 6, y + 7, x - 26, y + 14, dark, 8)
  oval(x + 6, y - 14, 21, 20, dark)
  for (let i = 0; i < 16; i++) {
    rect(x - 14, y - 45 + i, i, 1, dark)
    rect(x + 26 - i, y - 45 + i, i, 1, dark)
  }
  rect(x - 6, y - 19, 31, 10, '483567')
  rect(x + 2, y - 17, 4, 5, 'ffefb2')
  rect(x + 18, y - 17, 4, 5, 'ffefb2')
  rect(x - 13, y - 3, 32, 7, accent)
  rect(x + 1, y - 3, 16, 2, 'ffd776')
  if (index === 1) {
    for (let i = 0; i < 8; i++) {
      const a = rand(230) + 160,
        b = rand(98) + 34
      oval(a, b, 6, 8, '22c990')
      rect(a - 3, b - 5, 5, 5, 'fffcb2')
      shine(a + 4, b - 6, 2)
    }
  }
}
for (const [i, name] of ['moon', 'forest', 'neon', 'sea', 'desert', 'space'].entries()) {
  img = new PNG({ width: w, height: h })
  scene(i)
  writeFileSync('web/art/' + name + '-bg.png', PNG.sync.write(img))
  character(i)
  writeFileSync('web/art/' + name + '.png', PNG.sync.write(img))
}

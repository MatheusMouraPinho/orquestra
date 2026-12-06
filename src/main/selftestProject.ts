import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Projeto pequeno com bugs de propósito, para o autoteste "ultracode-real":
 * três módulos independentes (bom para o ultracode dividir entre agentes) e um README
 * que diz o comportamento certo. Cada módulo tem 3 bugs.
 */
export function writeBuggyProject(dir: string): void {
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'teste-ultra', version: '1.0.0', private: true, scripts: { test: 'node --test' } }, null, 2) + '\n'
  )
  writeFileSync(
    join(dir, 'README.md'),
    `# teste-ultra

Utilitários pequenos (CommonJS, sem dependências). Comportamento esperado:

## src/calc.js
- \`sum(list)\`: soma todos os números da lista. Lista vazia = 0.
- \`average(list)\`: média dos números. Lista vazia = \`null\`.
- \`round(x, n = 2)\`: arredonda para \`n\` casas decimais (arredondamento comum: 1.005 com n=2 pode virar 1 ou 1.01, mas 2.675 → 2.68 e 1.239 → 1.24).

## src/strings.js
- \`slugify(s)\`: "Olá Mundo  Novo!" → "ola-mundo-novo". Sem acentos, minúsculas, tudo que não é letra/número vira "-", sem "-" repetido nem nas pontas.
- \`titleCase(s)\`: "olá   MUNDO" → "Olá   Mundo" (primeira letra de cada palavra maiúscula, o resto minúsculo; espaços preservados; string vazia → "").
- \`truncate(s, n)\`: se \`s\` tiver mais de \`n\` caracteres, corta e termina com "…" de forma que o resultado tenha exatamente \`n\` caracteres; senão devolve \`s\`.

## src/dates.js
- \`daysBetween(a, b)\`: dias inteiros entre duas datas ISO "AAAA-MM-DD", sempre positivo (a ordem não importa).
- \`isLeap(y)\`: ano bissexto pelo calendário gregoriano (2000 é, 1900 não é, 2024 é, 2023 não é).
- \`formatBR(iso)\`: "2026-12-06" → "06/12/2026".

Testes: \`node --test\` (pasta \`test/\`).
`
  )
  writeFileSync(
    join(dir, 'src', 'calc.js'),
    `function sum(list) {
  let t = 0
  for (let i = 1; i < list.length; i++) t += list[i]
  return t
}

function average(list) {
  return sum(list) / list.length
}

function round(x, n = 2) {
  const f = 10 ** n
  return Math.floor(x * f) / f
}

module.exports = { sum, average, round }
`
  )
  writeFileSync(
    join(dir, 'src', 'strings.js'),
    `function slugify(s) {
  return s.toLowerCase().replace(' ', '-')
}

function titleCase(s) {
  return s
    .split(' ')
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n) + '…' : s
}

module.exports = { slugify, titleCase, truncate }
`
  )
  writeFileSync(
    join(dir, 'src', 'dates.js'),
    `function daysBetween(a, b) {
  return (new Date(b) - new Date(a)) / 86400000
}

function isLeap(y) {
  return y % 4 === 0 && y % 100 !== 0
}

function formatBR(iso) {
  const [y, m, d] = iso.split('-')
  return \`\${m}/\${d}/\${y}\`
}

module.exports = { daysBetween, isLeap, formatBR }
`
  )
}

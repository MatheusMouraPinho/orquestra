import { readFileSync } from 'node:fs'

/** Lê JSON tolerando BOM (arquivos salvos pelo Bloco de Notas/PowerShell). */
export function readJson<T>(file: string): T {
  const text = readFileSync(file, 'utf8').replace(/^﻿/, '')
  return JSON.parse(text) as T
}

import { stripVTControlCharacters } from 'node:util'

export function displayPath(value: string) {
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}]/gu, '')
}

export function displaySize(bytes: number) {
  return bytes < 1024 ? bytes + ' 字节' : bytes < 1048576
    ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1048576).toFixed(1) + ' MiB'
}

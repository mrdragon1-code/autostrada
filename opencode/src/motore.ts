// Il minimo del motore di Claude Code che serve a `mod/hooks/brain.ts`, sopra il file system vero.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { EngineInterface } from 'claude-code'

export const motore = {
  fs: {
    exists: async (path: string) => existsSync(path),
    read: async (path: string) => readFileSync(path, 'utf8'),
    write: async (path: string, text: string) => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, text)
    },
    remove: async (path: string) => rmSync(path, { force: true }),
    list: async (dir: string) =>
      readdirSync(dir, { withFileTypes: true }).map(entry => ({
        name: entry.name,
        kind: entry.isDirectory() ? ('dir' as const) : ('file' as const),
        mtimeMs: statSync(`${dir}/${entry.name}`).mtimeMs,
      })),
  },
} as unknown as EngineInterface

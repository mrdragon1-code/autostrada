import { expect, test } from 'claude-code/testing'

import { cleanPath } from './paths'

test('cleanPath pulisce un percorso come lo legge Windows', () => {
  expect(cleanPath('\\\\?\\C:\\A\\..\\B')).toBe('c:/b')
  expect(cleanPath('c:/a//b')).toBe('c:/a/b')
  expect(cleanPath('c:/a/store./x')).toBe('c:/a/store/x')
  expect(cleanPath('c:/a/store /x')).toBe('c:/a/store/x')
  expect(cleanPath('c:/a/./b/')).toBe('c:/a/b')
  expect(cleanPath('c:/..')).toBe('c:')
  expect(cleanPath('/home/x/../y')).toBe('/home/y')
})

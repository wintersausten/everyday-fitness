/// <reference types="node" />
// node:crypto is the reference implementation the pure SHA-256 is checked against.
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { canonicalEqual, canonicalJson, sha256Hex } from '../src/backup/canonical.ts'

describe('canonicalJson', () => {
  it('sorts keys recursively and drops whitespace', () => {
    const value = { b: 1, a: { d: [3, { z: true, y: null }], c: 'x' } }
    expect(canonicalJson(value)).toBe('{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}')
  })

  it('treats key order and indentation as irrelevant', () => {
    const a = JSON.parse('{\n  "weightKg": 82.3,\n  "date": "2026-07-12"\n}')
    const b = { date: '2026-07-12', weightKg: 82.3 }
    expect(canonicalEqual(a, b)).toBe(true)
    expect(canonicalEqual(a, { ...b, weightKg: 82.4 })).toBe(false)
  })

  it('drops undefined members the way JSON.stringify does', () => {
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}')
    expect(canonicalJson([undefined, 1])).toBe('[null,1]')
  })

  it('writes numbers exactly as JSON.stringify (shortest round-trip form)', () => {
    const kg = 181.6 * 0.45359237
    expect(canonicalJson({ kg })).toBe(`{"kg":${JSON.stringify(kg)}}`)
    expect(JSON.parse(canonicalJson({ kg })).kg).toBe(kg)
  })
})

describe('sha256Hex', () => {
  it('matches the FIPS 180-4 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
  })

  it('agrees with node:crypto across block boundaries and non-ASCII text', () => {
    const node = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
    // Lengths around the 55/56/64-byte padding boundaries, plus multi-block inputs.
    for (const n of [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000]) {
      const s = 'x'.repeat(n)
      expect(sha256Hex(s)).toBe(node(s))
    }
    for (const s of ['Cut ‘2026’ — ongoing', 'Ünïcødé 体重 🏋️', '\u0000�']) {
      expect(sha256Hex(s)).toBe(node(s))
    }
    let seed = 7
    for (let i = 0; i < 50; i++) {
      seed = (seed * 1103515245 + 12345) % 2 ** 31
      const s = JSON.stringify({ i, v: seed / 7, t: String.fromCharCode(32 + (seed % 2000)) })
      expect(sha256Hex(s)).toBe(node(s))
    }
  })
})

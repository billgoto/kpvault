import { describe, expect, it } from 'vitest'
import { PASSWORD_MAX, PASSWORD_MIN, generatePassword } from './password'

const ALLOWED = /^[A-Za-z0-9!@#$%^&*\-_=+]+$/

describe('generatePassword', () => {
  it('长度按选项给足，且只用允许的字符', () => {
    const p = generatePassword({ length: 24 })
    expect(p).toHaveLength(24)
    expect(p).toMatch(ALLOWED)
  })

  it('四类字符各至少一个（是强制保证，不是概率）', () => {
    // 生成器先给每类放一个再洗牌，所以这条断言是确定的 —— 不会像纯均匀抽样那样偶发红
    for (let i = 0; i < 20; i += 1) {
      const p = generatePassword({ length: 12 })
      expect(p).toMatch(/[a-z]/)
      expect(p).toMatch(/[A-Z]/)
      expect(p).toMatch(/[0-9]/)
      expect(p).toMatch(/[!@#$%^&*\-_=+]/)
    }
  })

  it('不含易混淆字符 I l 1 O 0', () => {
    const many = Array.from({ length: 100 }, () => generatePassword({ length: 32 })).join('')
    expect(many).not.toMatch(/[Il1O0]/)
  })

  it('symbols:false 时没有符号', () => {
    const p = generatePassword({ length: 20, symbols: false })
    expect(p).toHaveLength(20)
    expect(p).toMatch(/^[A-Za-z0-9]+$/)
  })

  it('只留小写也能生成（调用方四类全关时的兜底）', () => {
    const p = generatePassword({ length: 10, upper: false, digits: false, symbols: false })
    expect(p).toMatch(/^[a-z]+$/)
    expect(p).toHaveLength(10)
  })

  it('长度夹在 8..64', () => {
    expect(generatePassword({ length: 1 })).toHaveLength(PASSWORD_MIN)
    expect(generatePassword({ length: 999 })).toHaveLength(PASSWORD_MAX)
    expect(generatePassword({ length: -5 })).toHaveLength(PASSWORD_MIN)
    // 非数字（表单里 type=number 被清空时会拿到 NaN）落回默认 20
    expect(generatePassword({ length: Number.NaN })).toHaveLength(20)
  })

  it('两次生成不相同', () => {
    expect(generatePassword()).not.toBe(generatePassword())
  })

  it('默认 20 位、含四类字符', () => {
    const p = generatePassword()
    expect(p).toHaveLength(20)
    expect(p).toMatch(/[a-z]/)
    expect(p).toMatch(/[!@#$%^&*\-_=+]/)
  })
})

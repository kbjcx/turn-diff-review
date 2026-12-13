import { assert, describe, test } from 'orca/testing'
import { getUiText, resolveUiLang, STATUS_LABELS_BY_LANG, TAG_LABELS_BY_LANG, UI_TEXT } from '../core/i18n'

describe('i18n', () => {
  test('resolves zh* locales to Chinese and all other locales to English', () => {
    assert.equal(resolveUiLang('zh'), 'zh')
    assert.equal(resolveUiLang('zh-CN'), 'zh')
    assert.equal(resolveUiLang('zh-TW'), 'zh')
    assert.equal(resolveUiLang('ZH-Hans'), 'zh')
    assert.equal(resolveUiLang('en'), 'en')
    assert.equal(resolveUiLang('en-US'), 'en')
    assert.equal(resolveUiLang('ja-JP'), 'en')
    assert.equal(resolveUiLang('de-DE'), 'en')
    assert.equal(resolveUiLang(''), 'en')
    assert.equal(resolveUiLang(undefined), 'en')
  })

  test('zh and en dictionaries have identical key sets', () => {
    const zhKeys = Object.keys(UI_TEXT.zh).sort()
    const enKeys = Object.keys(UI_TEXT.en).sort()
    assert.deepEqual(zhKeys, enKeys)
    assert.deepEqual(Object.keys(TAG_LABELS_BY_LANG.zh).sort(), Object.keys(TAG_LABELS_BY_LANG.en).sort())
    assert.deepEqual(
      Object.keys(STATUS_LABELS_BY_LANG.zh).sort(),
      Object.keys(STATUS_LABELS_BY_LANG.en).sort()
    )
    assert.equal(getUiText('en').footerApprove, 'Approve')
    assert.equal(getUiText('zh').footerApprove, '本轮通过')
  })
})

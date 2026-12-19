import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import test from 'node:test'
import { AVATAR_GROUPS, AVATARS, isAvatarId, normalizeAvatar } from '../src/lib/avatars.ts'

test('avatar catalog has unique IDs, valid groups, and preserves all original avatars', () => {
  const ids = AVATARS.map((avatar) => avatar.id)
  assert.equal(new Set(ids).size, ids.length)

  for (const avatar of AVATARS) {
    assert.ok(AVATAR_GROUPS.includes(avatar.group))
    assert.ok(avatar.label.trim().length > 0)
    assert.equal(isAvatarId(avatar.id), true)
    assert.equal(normalizeAvatar(avatar.id), avatar.id)
  }

  for (const group of AVATAR_GROUPS) {
    assert.ok(AVATARS.some((avatar) => avatar.group === group), `Expected avatars in group ${group}`)
  }

  for (const originalId of [
    'initial', 'cat', 'fox', 'panda', 'frog',
    'robot', 'ninja', 'astronaut', 'ghost', 'gamepad',
    'yin-yang', 'lotus', 'star',
  ]) {
    assert.equal(isAvatarId(originalId), true)
  }

  // Theme coverage: seasons/atmospheres, zen, cosmic, and studio themes
  for (const themedId of [
    'raincloud', 'maple', 'snowflake', 'snowman', 'sakura', 'koi',
    'bonsai', 'lantern', 'crane', 'teacup',
    'moon', 'planet', 'comet', 'rocket', 'galaxy',
    'owl', 'penguin', 'wizard',
    'diamond', 'sun', 'prism', 'terminal', 'headphones', 'shield',
  ]) {
    assert.equal(isAvatarId(themedId), true)
  }

  assert.equal(isAvatarId('unknown-avatar'), false)
  assert.equal(normalizeAvatar('unknown-avatar'), 'initial')
  assert.equal(normalizeAvatar(null), 'initial')
})

test('Avatar.tsx defines artwork for every non-initial avatar without SVG ID collisions', () => {
  const avatarTsx = readFileSync(resolve(process.cwd(), 'src/components/Avatar.tsx'), 'utf8')
  const pickerTsx = readFileSync(resolve(process.cwd(), 'src/components/settings/AvatarPicker.tsx'), 'utf8')

  for (const avatar of AVATARS) {
    if (avatar.id === 'initial') continue
    const keyPattern = new RegExp(`(?:^|\\s)['"]?${avatar.id}['"]?:\\s*<>`, 'm')
    assert.match(avatarTsx, keyPattern, `Expected artwork entry for ${avatar.id}`)
  }

  assert.equal(avatarTsx.includes('<defs'), false)
  assert.equal(/\sid=/.test(avatarTsx), false)
  assert.ok(pickerTsx.includes('AVATAR_GROUPS'))
  assert.ok(pickerTsx.includes('type="button"'))
})

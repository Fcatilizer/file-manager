/** Stable IDs shared by the picker and server allowlist. Artwork is bundled locally. */
export const AVATAR_GROUPS = [
  'Default',
  'Characters',
  'Seasons',
  'Zen',
  'Cosmic',
  'Gaming',
  'Studio',
] as const
export type AvatarGroup = typeof AVATAR_GROUPS[number]

export const AVATARS = [
  { id: 'initial', label: 'Your initial', group: 'Default' },
  // Characters
  { id: 'cat', label: 'Cosmic cat', group: 'Characters' },
  { id: 'fox', label: 'Forest fox', group: 'Characters' },
  { id: 'panda', label: 'Sleepy panda', group: 'Characters' },
  { id: 'frog', label: 'Happy frog', group: 'Characters' },
  { id: 'owl', label: 'Night owl', group: 'Characters' },
  { id: 'penguin', label: 'Frost penguin', group: 'Characters' },
  // Seasons & Atmospheres (Rain, Autumn/Leaves, Snow, Water Ripple)
  { id: 'raincloud', label: 'Rain cloud', group: 'Seasons' },
  { id: 'maple', label: 'Maple leaf', group: 'Seasons' },
  { id: 'snowflake', label: 'Snowflake', group: 'Seasons' },
  { id: 'snowman', label: 'Snowman', group: 'Seasons' },
  { id: 'sakura', label: 'Blossom', group: 'Seasons' },
  { id: 'koi', label: 'Koi fish', group: 'Seasons' },
  // Zen & Cozy (Zen Garden)
  { id: 'yin-yang', label: 'Yin-yang', group: 'Zen' },
  { id: 'lotus', label: 'Lotus', group: 'Zen' },
  { id: 'bonsai', label: 'Bonsai', group: 'Zen' },
  { id: 'lantern', label: 'Stone lantern', group: 'Zen' },
  { id: 'crane', label: 'Paper crane', group: 'Zen' },
  { id: 'teacup', label: 'Matcha cup', group: 'Zen' },
  // Cosmic & Night (Starfield, Dark mode)
  { id: 'star', label: 'Lucky star', group: 'Cosmic' },
  { id: 'moon', label: 'Crescent moon', group: 'Cosmic' },
  { id: 'planet', label: 'Ringed planet', group: 'Cosmic' },
  { id: 'comet', label: 'Shooting star', group: 'Cosmic' },
  { id: 'rocket', label: 'Starship', group: 'Cosmic' },
  { id: 'galaxy', label: 'Nebula', group: 'Cosmic' },
  // Gaming
  { id: 'robot', label: 'Little robot', group: 'Gaming' },
  { id: 'ninja', label: 'Night ninja', group: 'Gaming' },
  { id: 'astronaut', label: 'Space explorer', group: 'Gaming' },
  { id: 'ghost', label: 'Friendly ghost', group: 'Gaming' },
  { id: 'gamepad', label: 'Player one', group: 'Gaming' },
  { id: 'wizard', label: 'Arcane mage', group: 'Gaming' },
  // Studio & Themes (Light/Dark/Accents/Vault)
  { id: 'diamond', label: 'Vault gem', group: 'Studio' },
  { id: 'sun', label: 'Daylight', group: 'Studio' },
  { id: 'prism', label: 'Color prism', group: 'Studio' },
  { id: 'terminal', label: 'Code craft', group: 'Studio' },
  { id: 'headphones', label: 'Lo-fi beats', group: 'Studio' },
  { id: 'shield', label: 'Vault guard', group: 'Studio' },
] as const
export type AvatarId = typeof AVATARS[number]['id']
export function isAvatarId(value: unknown): value is AvatarId {
  return typeof value === 'string' && AVATARS.some(avatar => avatar.id === value)
}
export function normalizeAvatar(value: unknown): AvatarId { return isAvatarId(value) ? value : 'initial' }

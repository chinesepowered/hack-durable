const ADJECTIVES = [
  'Swift', 'Soggy', 'Sleepy', 'Fluffy', 'Mighty', 'Zen', 'Spicy', 'Brave', 'Chill', 'Bouncy',
  'Cozy', 'Sneaky', 'Jolly', 'Steamy', 'Toasty', 'Wobbly', 'Plucky', 'Dapper', 'Sunny', 'Bubbly',
  'Damp', 'Snoozy', 'Noble', 'Zesty', 'Chonky', 'Serene', 'Cheeky', 'Fuzzy',
]

const KEY = 'npt.capybara-nickname'

export function randomNickname(): string {
  return `${ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]} Capybara`
}

export function getNickname(): string {
  try {
    const saved = localStorage.getItem(KEY)
    if (saved) return saved
    const name = randomNickname()
    localStorage.setItem(KEY, name)
    return name
  } catch {
    return randomNickname()
  }
}

export function rerollNickname(): string {
  const name = randomNickname()
  try {
    localStorage.setItem(KEY, name)
  } catch {
    /* private mode: fine */
  }
  return name
}

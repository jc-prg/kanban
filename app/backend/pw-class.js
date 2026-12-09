'use strict'
// Failed-login password classification for the security log (SecEvent v1, 02-event-schema.md,
// "Zusatzfelder für auth.failed"). The attempted password itself is NEVER logged — only:
//   pw_class   'near_miss' (≤ 2 edits from the real password → most likely the owner's typo),
//              'common'    (in the public list below → wordlist / brute force),
//              'other', or 'empty' (missing / blank / not a string)
//   pw_len     length of the attempt (left out for near_miss — it would hint at the real length)
//   pw_common  the list entry (lower case) — only for 'common': public words are no secret
// Pure; unit SL-7 / SL-8.

// Frequent passwords from public leak lists (SecLists / NordPass / HPI top lists), lower case,
// plus defaults of common web apps and German favourites. Matching is case-insensitive.
const COMMON = new Set(`
123456 123456789 12345678 12345 1234567 1234567890 123123 1234 111111 000000 123321 654321
666666 121212 112233 7777777 888888 999999 555555 987654321 11111111 00000000 1q2w3e4r
1q2w3e 1qaz2wsx qwerty qwertz qwerty123 qwertz123 qwertyuiop asdfgh asdfghjkl asdf1234
zxcvbnm azerty abc123 abcd1234 a1b2c3 aa123456 password password1 password123 passwort
passwort1 passwort123 pass pass123 pass1234 p@ssw0rd p@ssword passw0rd admin admin1 admin123
admin1234 administrator root toor test test1 test123 test1234 tester guest gast user user1
demo default changeme letmein welcome welcome1 willkommen willkommen1 hallo hallo123 hallo1234
login master secret geheim iloveyou ichliebedich sunshine princess dragon monkey football
fussball baseball superman batman shadow michael daniel thomas nicole jennifer jessica
charlie killer trustno1 starwars whatever freedom computer internet schalke04 bayern borussia
hamburg berlin deutschland schatz schatzi lol123 qazwsx 159753 147258369 1111 0000 2000 abcdef
abcdefg abcdefgh 123abc 12qwaszx q1w2e3r4 q1w2e3r4t5 zaq12wsx summer2024 sommer2024
winter2024 summer2025 sommer2025 winter2025 summer2026 sommer2026 winter2026 kanban
kanban123 nextcloud nextcloud123 raspberry ubuntu pi oracle postgres mysql changeit
`.trim().split(/\s+/))

/** Levenshtein distance, stopping early once it exceeds max (returns max + 1 then). */
function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (cur[j] < rowMin) rowMin = cur[j]
    }
    if (rowMin > max) return max + 1
    prev = cur
  }
  return prev[b.length]
}

/**
 * @param {unknown} attempt  the password that was entered (wrong)
 * @param {string}  real     the correct password (only compared, never returned)
 * @returns {{ pw_class: string, pw_len?: number, pw_common?: string }}
 */
function classifyPassword(attempt, real) {
  if (typeof attempt !== 'string' || !attempt.trim()) return { pw_class: 'empty' }
  if (attempt.length > 256) return { pw_class: 'other', pw_len: attempt.length }
  if (typeof real === 'string' && real && editDistance(attempt, real) <= 2) return { pw_class: 'near_miss' }
  const lower = attempt.toLowerCase()
  if (COMMON.has(lower)) return { pw_class: 'common', pw_len: attempt.length, pw_common: lower }
  return { pw_class: 'other', pw_len: attempt.length }
}

module.exports = { classifyPassword, editDistance, COMMON }

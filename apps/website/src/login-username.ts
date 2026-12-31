const storageKey = 'kloud-login-username'

export function rememberLoginUsername(username: string) {
  try {
    localStorage.setItem(storageKey, username)
  } catch {
    /* Enrollment still works when browser storage is unavailable. */
  }
}

export function savedLoginUsername() {
  try {
    return localStorage.getItem(storageKey) ?? ''
  } catch {
    return ''
  }
}

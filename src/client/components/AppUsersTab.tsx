import { type ReactNode, useCallback, useEffect, useState } from 'react'
import { apiFetch } from '../lib/api.ts'
import { formatDateTime } from '../lib/formatDate.ts'

interface AppSession {
  token_id: string
  app_user_id: string | null
  last_used_at: number
  username: string | null
  display_name: string | null
  role: string | null
  instance_url: string
  is_self: boolean
  app_role: string
}

interface AppUserGroup {
  app_user_id: string | null
  is_self: boolean
  accounts: AppSession[]
}

interface BlockedUser {
  id: string
  username: string
  instance_url: string
  display_name: string | null
  created_at: number
}

const PAGE_SIZE = 10

export default function AppUsersTab({ myAppRole, children }: { myAppRole: 'owner' | 'admin' | 'user'; children?: ReactNode }) {
  const [sessions, setSessions] = useState<AppSession[]>([])
  const [hasOwner, setHasOwner] = useState(true)
  const [canClaimOwner, setCanClaimOwner] = useState(false)
  const [blocked, setBlocked] = useState<BlockedUser[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [acting, setActing] = useState<string | null>(null)
  const [page, setPage] = useState(0)
  const [totalGroups, setTotalGroups] = useState(0)
  const [filterInput, setFilterInput] = useState('')
  const [filterQuery, setFilterQuery] = useState('')
  const isOwner = myAppRole === 'owner'

  useEffect(() => {
    const t = setTimeout(() => {
      setFilterQuery(filterInput)
      setPage(0)
    }, 300)
    return () => clearTimeout(t)
  }, [filterInput])

  const fetchAll = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) })
      if (filterQuery) params.set('q', filterQuery)
      const [sRes, bRes] = await Promise.all([
        fetch(`/api/app/sessions?${params}`),
        fetch('/api/app/blocked'),
      ])
      if (!sRes.ok) throw new Error(await sRes.text())
      if (!bRes.ok) throw new Error(await bRes.text())
      const sData = await sRes.json()
      setSessions(sData.sessions)
      setHasOwner(sData.has_owner)
      setCanClaimOwner(sData.can_claim_owner === true)
      setTotalGroups(sData.total_groups ?? 0)
      setBlocked(await bRes.json())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [page, filterQuery])

  useEffect(() => { fetchAll() }, [fetchAll])

  const revoke = async (tokenId: string, username: string | null) => {
    if (!confirm(`Revoke session for ${username ?? 'this user'}? They will be signed out.`)) return
    setActing(String(tokenId))
    try {
      const res = await apiFetch(`/api/app/sessions/${tokenId}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await res.text())
      await fetchAll()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to revoke session')
    } finally {
      setActing(null)
    }
  }

  const clearAuth = async (tokenId: string, username: string | null) => {
    if (!confirm(`Force re-auth for ${username ?? 'this user'}? Their token and sessions will be cleared. They must sign in again via OAuth.`)) return
    setActing(String(tokenId))
    try {
      const res = await apiFetch(`/api/app/tokens/${tokenId}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await res.text())
      await fetchAll()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to clear auth token')
    } finally {
      setActing(null)
    }
  }

  const block = async (s: AppSession) => {
    if (!s.username) return
    if (!confirm(`Block ${s.username}? Their session will be revoked and they won't be able to sign in again.`)) return
    setActing(String(s.token_id))
    try {
      const res = await apiFetch('/api/app/blocked', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: s.username, display_name: s.display_name }),
      })
      if (!res.ok) throw new Error(await res.text())
      await fetchAll()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to block user')
    } finally {
      setActing(null)
    }
  }

  const changeRole = async (s: AppSession, newRole: 'owner' | 'admin' | 'user') => {
    if (!s.app_user_id) return
    setActing(String(s.token_id))
    try {
      const res = await apiFetch('/api/app/roles', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_user_id: s.app_user_id, role: newRole }),
      })
      if (!res.ok) throw new Error(await res.text())
      await fetchAll()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to change role')
    } finally {
      setActing(null)
    }
  }

  const unblock = async (b: BlockedUser) => {
    if (!confirm(`Unblock ${b.username}? They will be able to sign in again.`)) return
    setActing(String(b.id))
    try {
      const res = await apiFetch(`/api/app/blocked/${b.id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(await res.text())
      await fetchAll()
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to unblock user')
    } finally {
      setActing(null)
    }
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-gray-500">
        <strong>Revoke</strong> signs a user out immediately.{' '}
        <strong>Force re-auth</strong> clears their token and sessions so they must re-authenticate via OAuth
        (useful after credential changes).{' '}
        <strong>Block</strong> signs them out and prevents them from signing in again.
      </p>
      {/* Active sessions */}
      <div>
        <div className="flex items-center gap-3 mb-4 flex-wrap">
          <h2 className="text-xl font-bold text-gray-900">App Users</h2>
          <input
            type="search"
            placeholder="Filter by username or instance…"
            value={filterInput}
            onChange={e => setFilterInput(e.target.value)}
            className="flex-1 min-w-48 text-sm border border-gray-200 rounded-lg px-3 py-1.5 focus:outline-none focus:border-indigo-400"
          />
        </div>

        {!loading && !hasOwner && (
          <div className="bg-yellow-50 border border-yellow-200 rounded-xl px-4 py-3 flex items-center justify-between mb-4">
            <p className="text-sm text-yellow-800">
              {canClaimOwner
                ? 'No owner has been assigned. Claim ownership to manage app roles.'
                : 'No owner has been assigned. Only the first user of this app can claim ownership; set a role directly in the database to recover.'}
            </p>
            {canClaimOwner && (
              <button
                onClick={async () => {
                  const res = await apiFetch('/api/app/claim-owner', { method: 'POST' })
                  if (res.ok) { window.location.reload() } else { alert(await res.text()) }
                }}
                className="ml-4 px-3 py-1.5 bg-yellow-600 text-white text-sm rounded-lg hover:bg-yellow-700 shrink-0"
              >
                Claim ownership
              </button>
            )}
          </div>
        )}

        {loading && <div className="text-center py-8 text-gray-400">Loading...</div>}
        {error && <div className="bg-red-50 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>}

        {!loading && !error && sessions.length === 0 && (
          <div className="text-center py-8 text-gray-400">
            {filterQuery ? `No users matching "${filterQuery}"` : 'No active sessions'}
          </div>
        )}

        {!loading && sessions.length > 0 && (() => {
          const groups: AppUserGroup[] = []
          const byAppUserId = new Map<string, AppUserGroup>()
          for (const s of sessions) {
            if (s.app_user_id !== null) {
              let g = byAppUserId.get(s.app_user_id)
              if (!g) {
                g = { app_user_id: s.app_user_id, is_self: false, accounts: [] }
                byAppUserId.set(s.app_user_id, g)
                groups.push(g)
              }
              if (s.is_self) g.is_self = true
              g.accounts.push(s)
            } else {
              groups.push({ app_user_id: null, is_self: s.is_self, accounts: [s] })
            }
          }

          return (
            <div className="space-y-2">
              {groups.map((g) => {
                const primary = g.accounts.find(a => a.display_name) ?? g.accounts[0]
                const appRole = g.accounts[0]?.app_role ?? 'user'
                return (
                  <div key={g.app_user_id ?? `anon-${g.accounts[0].token_id}`} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                    {/* Group header: identity + app role */}
                    <div className="px-4 py-3 flex items-center gap-3 border-b border-gray-100">
                      <div className="flex-1 min-w-0 flex items-center gap-2">
                        <span className="font-semibold text-sm text-gray-900">
                          {primary?.display_name || primary?.username || 'Unknown'}
                        </span>
                        {g.app_user_id !== null && (
                          <span className="text-xs text-gray-400">{g.app_user_id}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {g.is_self && (
                          <span className="text-xs text-gray-400 px-2.5 py-1">You</span>
                        )}
                        <span className={`text-xs font-medium ${
                          appRole === 'owner' ? 'text-yellow-600' :
                          appRole === 'admin' ? 'text-blue-600' :
                          'text-gray-400'
                        }`}>{appRole}</span>
                        {!g.is_self && isOwner && (
                              appRole === 'owner' ? (
                                <button
                                  onClick={() => changeRole(primary, 'admin')}
                                  disabled={acting !== null}
                                  className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50 transition-colors"
                                >
                                  Remove owner
                                </button>
                              ) : appRole === 'admin' ? (
                                <>
                                  <button
                                    onClick={() => changeRole(primary, 'owner')}
                                    disabled={acting !== null}
                                    className="px-2.5 py-1 bg-yellow-50 text-yellow-700 text-xs rounded-lg hover:bg-yellow-100 disabled:opacity-50 transition-colors"
                                  >
                                    Make owner
                                  </button>
                                  <button
                                    onClick={() => changeRole(primary, 'user')}
                                    disabled={acting !== null}
                                    className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-gray-200 disabled:opacity-50 transition-colors"
                                  >
                                    Remove admin
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    onClick={() => changeRole(primary, 'owner')}
                                    disabled={acting !== null}
                                    className="px-2.5 py-1 bg-yellow-50 text-yellow-700 text-xs rounded-lg hover:bg-yellow-100 disabled:opacity-50 transition-colors"
                                  >
                                    Make owner
                                  </button>
                                  <button
                                    onClick={() => changeRole(primary, 'admin')}
                                    disabled={acting !== null}
                                    className="px-2.5 py-1 bg-blue-50 text-blue-700 text-xs rounded-lg hover:bg-blue-100 disabled:opacity-50 transition-colors"
                                  >
                                    Make admin
                                  </button>
                                </>
                              )
                            )}
                      </div>
                    </div>
                    {/* Per-account rows: instance identity + mastodon role + session actions */}
                    {g.accounts.map((s) => {
                      const host = new URL(s.instance_url).hostname
                      return (
                        <div key={s.token_id} className="px-4 py-2.5 flex items-center gap-4 border-t border-gray-50">
                          <div className="flex-1 min-w-0 flex items-center gap-2 flex-wrap">
                            {s.username ? (
                              <a
                                href={`${s.instance_url}/@${s.username}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-gray-500 text-xs hover:text-indigo-600 transition-colors"
                              >
                                @{s.username}@{host}
                              </a>
                            ) : (
                              <span className="text-gray-400 text-xs">{host}</span>
                            )}
                            {s.role && (
                              <span className="bg-purple-100 text-purple-700 text-xs px-2 py-0.5 rounded-full">
                                {s.role}
                              </span>
                            )}
                            <span className="text-xs text-gray-300">·</span>
                            <span className="text-xs text-gray-400">
                              Last active {formatDateTime(new Date(s.last_used_at * 1000))}
                            </span>
                          </div>
                          {!s.is_self && (
                            <div className="flex items-center gap-1 shrink-0">
                              {s.username && (
                                <button
                                  onClick={() => block(s)}
                                  disabled={acting !== null}
                                  className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-red-50 hover:text-red-700 disabled:opacity-50 transition-colors"
                                >
                                  Block
                                </button>
                              )}
                              <button
                                onClick={() => clearAuth(s.token_id, s.username)}
                                disabled={acting !== null}
                                title="Clear token and sessions — user must re-authenticate via OAuth"
                                className="px-2.5 py-1 bg-gray-100 text-gray-700 text-xs rounded-lg hover:bg-orange-50 hover:text-orange-700 disabled:opacity-50 transition-colors"
                              >
                                Force re-auth
                              </button>
                              <button
                                onClick={() => revoke(s.token_id, s.username)}
                                disabled={acting !== null}
                                title="Sign this user out immediately — their token stays so they can log in again"
                                className="px-2.5 py-1 bg-red-50 text-red-700 text-xs rounded-lg hover:bg-red-100 disabled:opacity-50"
                              >
                                Revoke
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              })}
              {totalGroups > PAGE_SIZE && (
                <div className="flex items-center justify-between pt-2">
                  <div className="flex gap-2">
                    {page > 0 && (
                      <button onClick={() => setPage(0)} className="text-sm text-gray-500 hover:text-gray-800">« First</button>
                    )}
                    <button
                      onClick={() => setPage(p => p - 1)}
                      disabled={page === 0}
                      className="text-sm text-gray-500 hover:text-gray-800 disabled:opacity-30"
                    >
                      ← Prev
                    </button>
                  </div>
                  <span className="text-xs text-gray-400">
                    {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, totalGroups)} of {totalGroups}
                  </span>
                  <button
                    onClick={() => setPage(p => p + 1)}
                    disabled={(page + 1) * PAGE_SIZE >= totalGroups}
                    className="text-sm text-gray-500 hover:text-gray-800 disabled:opacity-30"
                  >
                    Next →
                  </button>
                </div>
              )}
            </div>
          )
        })()}
      </div>

      {/* Blocked users */}
      {!loading && blocked.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold text-gray-700 mb-2">Blocked</h3>
          <div className="space-y-2">
            {blocked.map((b) => {
              const host = new URL(b.instance_url).hostname
              return (
                <div key={b.id} className="bg-red-50 border border-red-100 rounded-xl px-4 py-3 flex items-center gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm text-gray-700">
                        {b.display_name || b.username}
                      </span>
                      <a
                        href={`${b.instance_url}/@${b.username}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-gray-400 text-xs hover:text-indigo-600 transition-colors"
                      >
                        @{b.username}@{host}
                      </a>
                      <span className="bg-red-100 text-red-600 text-xs px-2 py-0.5 rounded-full">Blocked</span>
                    </div>
                    <p className="text-xs text-gray-400 mt-0.5">
                      Blocked {formatDateTime(new Date(b.created_at * 1000))}
                    </p>
                  </div>
                  <button
                    onClick={() => unblock(b)}
                    disabled={acting !== null}
                    className="px-2.5 py-1 bg-white border border-gray-200 text-gray-700 text-xs rounded-lg hover:bg-gray-50 disabled:opacity-50 shrink-0"
                  >
                    Unblock
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {children}
    </div>
  )
}

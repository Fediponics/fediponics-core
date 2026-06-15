export interface LinkedInstance {
  token_id: number
  instance_url: string
  username: string | null
  display_name: string | null
  color: string | null
}

export interface AuthStatus {
  authenticated: boolean
  instance_url?: string
  username?: string
  scope?: string
  app_role?: 'owner' | 'admin' | 'user'
  linked_instances?: LinkedInstance[]
}

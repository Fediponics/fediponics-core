export interface MediaAttachment {
  id: string
  type: 'image' | 'video' | 'gifv' | 'audio' | 'unknown'
  url: string
  preview_url: string
  description: string | null
}

export interface Status {
  id: string
  content: string
  created_at: string
  url: string
  sensitive: boolean
  spoiler_text: string
  media_attachments: MediaAttachment[]
}

export interface AccountDetail {
  id: string
  username: string
  domain: string | null
  created_at: string
  email?: string
  ip?: string | null
  ips?: { ip: string; used_at: string }[]
  confirmed?: boolean
  suspended: boolean
  silenced: boolean
  disabled: boolean
  approved?: boolean
  invite_request?: string | null
  role?: { id: string; name: string; color: string; highlighted: boolean } | null
  account: {
    display_name: string
    locked: boolean
    bot: boolean
    created_at: string
    note: string
    url: string
    avatar: string
    avatar_static: string
    header: string
    header_static: string
    followers_count: number
    following_count: number
    statuses_count: number
    last_status_at: string | null
    fields: { name: string; value: string; verified_at: string | null }[]
  }
  strikes_count?: number
}

export interface ImageSettings {
  grayscale: boolean
}

export interface AdminReport {
  id: string
  action_taken: boolean
  action_taken_at: string | null
  category: string
  comment: string
  forwarded: boolean
  created_at: string
  status_ids?: string[] | null
  statuses?: Status[] | null
  rule_ids?: string[] | null
  rules?: { id: string; text: string }[] | null
  target_account: {
    id: string
    username: string
    domain: string | null
    strikes_count?: number
    account: {
      display_name: string
      avatar: string
    }
  }
  assigned_account: null | { username: string }
  account: {
    id: string
    username: string
    domain: string | null
  }
}

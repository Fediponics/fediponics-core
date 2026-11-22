import { describe, it, expect } from 'vitest'
import { assertAllowedMastodonMutation, ForbiddenMastodonActionError } from './mastodon-guards.js'

describe('assertAllowedMastodonMutation', () => {
  describe('GET', () => {
    it('passes any path through without checking', () => {
      expect(() => assertAllowedMastodonMutation('GET', '/api/v1/admin/accounts')).not.toThrow()
      expect(() => assertAllowedMastodonMutation('GET', '/api/v1/accounts/verify_credentials')).not.toThrow()
      expect(() => assertAllowedMastodonMutation('GET', '/api/v1/some/unlisted/endpoint')).not.toThrow()
    })
  })

  describe('unknown methods', () => {
    it('blocks PATCH', () => {
      expect(() => assertAllowedMastodonMutation('PATCH', '/api/v1/admin/accounts/1/action'))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks PUT', () => {
      expect(() => assertAllowedMastodonMutation('PUT', '/api/v1/admin/accounts/1'))
        .toThrow(ForbiddenMastodonActionError)
    })
  })

  describe('POST allowlist', () => {
    it.each([
      ['/api/v1/admin/accounts/123/approve', undefined],
      ['/api/v1/admin/accounts/123/reject', undefined],
      ['/api/v1/admin/accounts/123/unsuspend', undefined],
      ['/api/v1/admin/accounts/123/unsilence', undefined],
      ['/api/v1/admin/reports/456/resolve', undefined],
      ['/api/v1/admin/reports/456/reopen', undefined],
      ['/api/v1/admin/domain_blocks', undefined],
      ['/api/v1/admin/domain_allows', undefined],
      ['/api/v1/admin/email_domain_blocks', undefined],
      ['/api/v1/admin/ip_blocks', undefined],
      ['/api/v1/admin/measures', undefined],
      ['/api/v1/admin/accounts/123/action', { type: 'suspend' }],
      ['/api/v1/statuses', { status: 'welcome' }],
      ['/api/v1/reports', { account_id: '1', category: 'spam' }],
    ] as [string, unknown][])('allows POST %s', (path, body) => {
      expect(() => assertAllowedMastodonMutation('POST', path, body)).not.toThrow()
    })

    it('blocks a report without an allowed category', () => {
      expect(() => assertAllowedMastodonMutation('POST', '/api/v1/reports', { account_id: '1', category: 'legal' }))
        .toThrow(ForbiddenMastodonActionError)
      expect(() => assertAllowedMastodonMutation('POST', '/api/v1/reports', { account_id: '1' }))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks POST to an unlisted path', () => {
      expect(() => assertAllowedMastodonMutation('POST', '/api/v1/apps'))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks POST to a status sub-path (only the bare statuses endpoint is allowed)', () => {
      expect(() => assertAllowedMastodonMutation('POST', '/api/v1/statuses/123/reblog'))
        .toThrow(ForbiddenMastodonActionError)
    })
  })

  describe('DELETE allowlist', () => {
    it.each([
      '/api/v1/admin/domain_blocks/789',
      '/api/v1/admin/domain_allows/789',
      '/api/v1/admin/email_domain_blocks/789',
      '/api/v1/admin/ip_blocks/789',
    ])('allows DELETE %s', (path) => {
      expect(() => assertAllowedMastodonMutation('DELETE', path)).not.toThrow()
    })

    it('blocks DELETE /api/v1/accounts/:id (permanent account deletion)', () => {
      expect(() => assertAllowedMastodonMutation('DELETE', '/api/v1/accounts/123'))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('allows DELETE /api/v1/statuses/:id', () => {
      expect(() => assertAllowedMastodonMutation('DELETE', '/api/v1/statuses/123')).not.toThrow()
    })

    it('blocks DELETE /api/v1/statuses (bare collection)', () => {
      expect(() => assertAllowedMastodonMutation('DELETE', '/api/v1/statuses'))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks DELETE on a collection path (missing ID)', () => {
      expect(() => assertAllowedMastodonMutation('DELETE', '/api/v1/admin/domain_blocks'))
        .toThrow(ForbiddenMastodonActionError)
    })
  })

  describe('account action type restriction', () => {
    const path = '/api/v1/admin/accounts/123/action'

    it.each(['none', 'disable', 'silence', 'sensitive', 'suspend'])('allows type "%s"', (type) => {
      expect(() => assertAllowedMastodonMutation('POST', path, { type })).not.toThrow()
    })

    it('blocks type "delete"', () => {
      expect(() => assertAllowedMastodonMutation('POST', path, { type: 'delete' }))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks an unrecognised type', () => {
      expect(() => assertAllowedMastodonMutation('POST', path, { type: 'nuke' }))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks a missing type field', () => {
      expect(() => assertAllowedMastodonMutation('POST', path, {}))
        .toThrow(ForbiddenMastodonActionError)
    })
  })

  describe('PUT allowlist', () => {
    it.each([
      '/api/v1/admin/reports/123',
      '/api/v1/admin/reports/456',
    ])('allows PUT %s', (path) => {
      expect(() => assertAllowedMastodonMutation('PUT', path, {})).not.toThrow()
    })

    it('blocks PUT to an unlisted path', () => {
      expect(() => assertAllowedMastodonMutation('PUT', '/api/v1/accounts/123'))
        .toThrow(ForbiddenMastodonActionError)
    })
  })

  describe('report PUT body restriction', () => {
    const path = '/api/v1/admin/reports/123'

    it.each(['spam', 'violation', 'other'])('allows category "%s"', (category) => {
      expect(() => assertAllowedMastodonMutation('PUT', path, { category })).not.toThrow()
    })

    it('blocks an unrecognised category', () => {
      expect(() => assertAllowedMastodonMutation('PUT', path, { category: 'nuke' }))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('allows rule_ids alongside category', () => {
      expect(() => assertAllowedMastodonMutation('PUT', path, { category: 'violation', rule_ids: ['1', '2'] }))
        .not.toThrow()
    })

    it('blocks unknown fields like assigned_account_id', () => {
      expect(() => assertAllowedMastodonMutation('PUT', path, { assigned_account_id: '5' }))
        .toThrow(ForbiddenMastodonActionError)
    })

    it('blocks forwarded field (not allowed for category-update endpoint)', () => {
      expect(() => assertAllowedMastodonMutation('PUT', path, { forwarded: true }))
        .toThrow(ForbiddenMastodonActionError)
    })
  })

  describe('method case-insensitivity', () => {
    it('treats lowercase methods the same as uppercase', () => {
      expect(() => assertAllowedMastodonMutation('post', '/api/v1/admin/domain_blocks')).not.toThrow()
      expect(() => assertAllowedMastodonMutation('delete', '/api/v1/admin/domain_blocks/1')).not.toThrow()
      expect(() => assertAllowedMastodonMutation('put', '/api/v1/admin/reports/1')).not.toThrow()
    })
  })
})

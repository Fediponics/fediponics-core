// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import userEvent from '@testing-library/user-event'
import OnboardingTab from './OnboardingTab.tsx'

afterEach(() => vi.unstubAllGlobals())

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) }
}

function post(overrides: Record<string, unknown> = {}) {
  return {
    id: 1, instance_id: '1', enabled: true, post_type: 'status', template: 'Welcome, @{{username}}!',
    visibility: 'unlisted', delay_minutes: 0, quote_status_url: null,
    has_media: false, media_mime: null, media_alt_text: null,
    condition_match: 'all', conditions: [], target_locale: null, excluded_locales: [],
    created_at: 0, updated_at: 0,
    ...overrides,
  }
}

function config(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false, current_token_id: '1', preferred_token_id: null, username: 'alice',
    available: [{ id: 1, username: 'alice', display_name: null, created_at: 0, scope: 'admin:read write:statuses' }],
    last_send_warning: null,
    last_budget_warning: null,
    ...overrides,
  }
}

function defaultFetch(handlers: Record<string, () => unknown> = {}) {
  return vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${(init?.method ?? 'GET').toUpperCase()} ${url}`
    if (handlers[key]) return handlers[key]()
    if (handlers[url]) return handlers[url]()
    if (url === '/api/onboarding/posts') return jsonResponse({ posts: [] })
    if (url === '/api/onboarding/config') return jsonResponse(config())
    return jsonResponse({}, false)
  })
}

describe('OnboardingTab — loading & empty state', () => {
  it('shows a loading state before posts resolve', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows an empty state when there are no posts', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText(/No onboarding posts yet/)).toBeInTheDocument()
  })
})

describe('OnboardingTab — listing posts', () => {
  it('renders a post with its delay and visibility badges', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ delay_minutes: 4320, visibility: 'direct' })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText('Welcome, @{{username}}!')).toBeInTheDocument()
    expect(screen.getByText('3 days after joining')).toBeInTheDocument()
    expect(screen.getByText('direct')).toBeInTheDocument()
  })

  it('shows "disabled" for a disabled post', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ enabled: false })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('disabled')).toBeInTheDocument()
  })
})

describe('OnboardingTab — master toggle', () => {
  it('shows "Onboarding off" by default and toggling posts { enabled: true }', async () => {
    const postConfig = vi.fn(() => jsonResponse(config({ enabled: true })))
    vi.stubGlobal('fetch', defaultFetch({ 'POST /api/onboarding/config': postConfig }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText('Onboarding off')).toBeInTheDocument()

    const toggles = screen.getAllByRole('button').filter(b => b.className.includes('rounded-full'))
    await userEvent.click(toggles[0])

    await waitFor(() => expect(screen.getByText('Onboarding on')).toBeInTheDocument())
    expect(postConfig).toHaveBeenCalled()
  })

  it('shows a warning banner when the server reports a send failure', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/config': () => jsonResponse(config({ last_send_warning: 'Onboarding posts are not sending: the selected account lacks permission to post statuses.' })),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText(/Onboarding posts are not sending/)).toBeInTheDocument()
  })

  it('shows a warning banner when the server reports a budget/throttling issue', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/config': () => jsonResponse(config({ last_budget_warning: 'Onboarding is catching up: 2 of 5 due accounts were processed this cycle to stay within the sending token\'s API budget.' })),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText(/Onboarding is catching up/)).toBeInTheDocument()
  })

  it('shows no warning banner when there is nothing to warn about', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Onboarding off')
    expect(screen.queryByText(/not sending/)).not.toBeInTheDocument()
    expect(screen.queryByText(/catching up/)).not.toBeInTheDocument()
  })

  it('does not block on a read-only session — a post can still be created regardless of scope', async () => {
    const postCreate = vi.fn(() => jsonResponse({ post: post() }))
    vi.stubGlobal('fetch', defaultFetch({
      'POST /api/onboarding/posts': postCreate,
      'GET /api/onboarding/config': () => jsonResponse(config({
        available: [{ id: 1, username: 'alice', display_name: null, created_at: 0, scope: 'read admin:read' }],
      })),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' })) // new posts start as a draft — turn it off to publish
    await userEvent.type(screen.getByPlaceholderText(/Welcome to the server/), 'Hi there')
    await userEvent.click(screen.getByRole('button', { name: 'Add post' }))

    await waitFor(() => expect(postCreate).toHaveBeenCalled())
    expect(screen.queryByText(/elevation_required/)).not.toBeInTheDocument()
  })
})

describe('OnboardingTab — account picker', () => {
  it('shows the OnboardingKeySection once config has loaded', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText('@alice')).toBeInTheDocument()
  })

  it("says what the instance's token storage means for welcome posts, pointing to the API in Ephemeral mode", async () => {
    vi.stubGlobal('fetch', defaultFetch())
    const { unmount } = render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByTestId('token-storage-note')).toHaveTextContent('sent automatically when due')
    unmount()

    vi.stubGlobal('fetch', defaultFetch({ 'GET /api/onboarding/config': () => jsonResponse(config({ instance_ephemeral: true })) }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText(/aren.t sent automatically/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'POST /onboarding/send' })).toHaveAttribute('href', '/bot-scanner-api#welcome-posts')
  })

  it('reloads the sending account after a test send, which can choose it', async () => {
    let chosen = false
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/config': () => jsonResponse(chosen ? config() : config({ current_token_id: null, username: null })),
      'POST /api/onboarding/test-send': () => { chosen = true; return jsonResponse({ ok: true }) },
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText('none chosen')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.type(screen.getByPlaceholderText(/Welcome to the server/), 'Hi')
    await userEvent.click(screen.getByRole('button', { name: 'Send test to me' }))
    expect(await screen.findByText('@alice')).toBeInTheDocument()
  })
})

describe('OnboardingTab — add / edit / delete', () => {
  it('validates that a message is required before submitting', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' })) // new posts start as a draft — turn it off to require a message
    await userEvent.click(screen.getByRole('button', { name: 'Add post' }))
    expect(await screen.findByText('Message is required')).toBeInTheDocument()
  })

  it('rejects a delay beyond the 6-month cap, even for a draft', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.selectOptions(screen.getByLabelText('Delay unit'), 'days')
    await userEvent.clear(screen.getByLabelText('Delay value'))
    await userEvent.type(screen.getByLabelText('Delay value'), '200')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByText('Send delay can be at most 6 months after joining')).toBeInTheDocument()
  })

  it('edits a post template', async () => {
    let stored = post()
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [stored] }),
      'PATCH /api/onboarding/posts/1': () => {
        stored = { ...stored, template: 'Updated!' }
        return jsonResponse({ post: stored })
      },
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const textarea = screen.getByPlaceholderText(/Welcome to the server/)
    await userEvent.clear(textarea)
    await userEvent.type(textarea, 'Updated!')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(screen.getByText('Updated!')).toBeInTheDocument())
  })

  it('deletes a post after confirming', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true))
    const del = vi.fn(() => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post()] }),
      'DELETE /api/onboarding/posts/1': del,
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(del).toHaveBeenCalled())
  })
})

describe('OnboardingTab — post cap', () => {
  it('shows the add button when under the cap', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({
        posts: Array.from({ length: 19 }, (_, i) => post({ id: i + 1, template: `Post ${i}` })),
      }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByRole('button', { name: '+ Add onboarding post' })).toBeInTheDocument()
  })

  it('hides the add button and shows a limit message at 20 posts', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({
        posts: Array.from({ length: 20 }, (_, i) => post({ id: i + 1, template: `Post ${i}` })),
      }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Post 0')
    expect(screen.queryByRole('button', { name: '+ Add onboarding post' })).not.toBeInTheDocument()
    expect(screen.getByText(/reached the limit of 20/)).toBeInTheDocument()
  })
})

describe('OnboardingTab — drafts', () => {
  it('defaults new posts to draft, saving without requiring a message and sending is_draft: true', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ template: '', is_draft: true, enabled: false }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.is_draft).toBe(true)
      expect(sentBody.enabled).toBe(false)
    })
    expect(screen.queryByText('Message is required')).not.toBeInTheDocument()
  })

  it('shows a Draft badge and disables the enable toggle for a draft post', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ is_draft: true, enabled: false })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('Draft')).toBeInTheDocument()
    expect(screen.queryByText('disabled')).not.toBeInTheDocument()

    // toggles[0] is the master on/off switch; toggles[1] is this post's own enable toggle.
    const toggles = screen.getAllByRole('button').filter(b => b.className.includes('rounded-full'))
    expect(toggles[1]).toBeDisabled()
  })

  it('publishing a draft via Edit → Save sends is_draft: false and enabled: true', async () => {
    const fetchMock = defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ is_draft: true, enabled: false, template: '' })] }),
      'PATCH /api/onboarding/posts/1': () => jsonResponse({ post: post({ is_draft: false }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Edit')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.type(screen.getByPlaceholderText(/Welcome to the server/), 'Now finished')
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' })) // toggle off, since the post started as a draft
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts/1' && c[1]?.method === 'PATCH')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.is_draft).toBe(false)
      expect(sentBody.enabled).toBe(true)
    })
  })

  it('re-drafting a published post via Edit sends is_draft: true and enabled: false', async () => {
    const fetchMock = defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ is_draft: false, enabled: true })] }),
      'PATCH /api/onboarding/posts/1': () => jsonResponse({ post: post({ is_draft: true, enabled: false }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Edit')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts/1' && c[1]?.method === 'PATCH')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.is_draft).toBe(true)
      expect(sentBody.enabled).toBe(false)
    })
  })

  it('editing an already-published post without touching draft status leaves enabled untouched (preserves a manual pause)', async () => {
    const fetchMock = defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ is_draft: false, enabled: false })] }),
      'PATCH /api/onboarding/posts/1': () => jsonResponse({ post: post({ is_draft: false, enabled: false, template: 'Updated!' }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Edit')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const textarea = screen.getByPlaceholderText(/Welcome to the server/)
    await userEvent.clear(textarea)
    await userEvent.type(textarea, 'Updated!')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts/1' && c[1]?.method === 'PATCH')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.is_draft).toBe(false)
      expect(sentBody.enabled).toBeUndefined()
    })
  })
})

describe('OnboardingTab — conditions', () => {
  it('adds a numeric condition and sends it with the create request', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ is_draft: true, enabled: false }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add condition' }))
    await userEvent.clear(screen.getByLabelText('Condition value'))
    await userEvent.type(screen.getByLabelText('Condition value'), '5')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.conditions).toEqual([{ field: 'followers_count', operator: '>', value: 5 }])
      expect(sentBody.condition_match).toBe('all')
    })
  })

  it('rounds a decimal condition value to the nearest integer before sending', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ is_draft: true, enabled: false }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add condition' }))
    await userEvent.clear(screen.getByLabelText('Condition value'))
    await userEvent.type(screen.getByLabelText('Condition value'), '5.7')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.conditions).toEqual([{ field: 'followers_count', operator: '>', value: 6 }])
    })
  })

  it('switches to a Yes/No control for a boolean field', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add condition' }))
    await userEvent.selectOptions(screen.getByLabelText('Condition field'), 'has_avatar')

    expect(screen.queryByRole('combobox', { name: 'Condition operator' })).not.toBeInTheDocument()
    const valueSelect = screen.getByLabelText('Condition value') as HTMLSelectElement
    expect(valueSelect.tagName).toBe('SELECT')
    expect(screen.getByRole('option', { name: 'Yes' })).toBeInTheDocument()
  })

  it('removes a condition, and the match selector disappears once only one remains', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add condition' }))
    await userEvent.click(screen.getByRole('button', { name: '+ Add condition' }))
    expect(screen.getAllByLabelText('Condition field')).toHaveLength(2)
    expect(screen.getByText('Match all')).toBeInTheDocument()

    await userEvent.click(screen.getAllByRole('button', { name: 'Remove condition' })[0])
    expect(screen.getAllByLabelText('Condition field')).toHaveLength(1)
    expect(screen.queryByText('Match all')).not.toBeInTheDocument()
  })

  it('shows the condition detail on a post with conditions, not just a count', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({
        posts: [post({ conditions: [{ field: 'followers_count', operator: '>', value: 5 }] })],
      }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('🔎 Followers > 5')).toBeInTheDocument()
  })

  it('joins multiple conditions with the condition_match operator', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({
        posts: [post({
          condition_match: 'any',
          conditions: [
            { field: 'followers_count', operator: '>', value: 5 },
            { field: 'has_avatar', operator: '=', value: 1 },
          ],
        })],
      }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('🔎 Followers > 5 OR Has avatar: Yes')).toBeInTheDocument()
  })
})

describe('OnboardingTab — target language', () => {
  it('sends target_locale with the create request', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ target_locale: 'de' }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.type(screen.getByPlaceholderText('Any language'), 'de')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.target_locale).toBe('de')
    })
  })

  it('sends target_locale: null when left blank', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post() }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.target_locale).toBeNull()
    })
  })

  it('shows a language badge on a post with a target_locale', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ target_locale: 'ja' })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('🌐 ja')).toBeInTheDocument()
  })

  it('pre-fills the language field when editing a language-targeted post', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ target_locale: 'fr' })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByDisplayValue('fr')).toBeInTheDocument()
  })
})

describe('OnboardingTab — exclude languages (fallback posts)', () => {
  it('shows the exclude-languages field only when no target_locale is set', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    expect(screen.getByPlaceholderText('fr, de, ja')).toBeInTheDocument()

    await userEvent.type(screen.getByPlaceholderText('Any language'), 'en')
    expect(screen.queryByPlaceholderText('fr, de, ja')).not.toBeInTheDocument()
  })

  it('parses a comma-separated list into excluded_locales on create', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ excluded_locales: ['fr', 'de'] }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.type(screen.getByPlaceholderText('fr, de, ja'), 'fr,  de ,')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.excluded_locales).toEqual(['fr', 'de'])
    })
  })

  it('shows an "excludes" badge on a fallback post with excluded_locales', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ excluded_locales: ['fr', 'de'] })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('🌐 excludes: fr, de')).toBeInTheDocument()
  })

  it('pre-fills the exclude-languages field when editing a fallback post', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ excluded_locales: ['fr', 'de'] })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByDisplayValue('fr, de')).toBeInTheDocument()
  })

  it('regression: converting a fallback post to a language-targeted post clears its stale excluded_locales', async () => {
    const fetchMock = defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ excluded_locales: ['fr', 'de'] })] }),
      'PATCH /api/onboarding/posts/1': () => jsonResponse({ post: post({ target_locale: 'de', excluded_locales: [] }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    expect(screen.getByDisplayValue('fr, de')).toBeInTheDocument()

    await userEvent.type(screen.getByPlaceholderText('Any language'), 'de')
    // The exclude-languages field disappears once a language is picked...
    expect(screen.queryByPlaceholderText('fr, de, ja')).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts/1' && c[1]?.method === 'PATCH')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      // ...and its stale value is never sent, even though it wasn't touched directly.
      expect(sentBody.target_locale).toBe('de')
      expect(sentBody.excluded_locales).toEqual([])
    })
  })
})

describe('OnboardingTab — quote posts', () => {
  it('creates a quote-type post with its own message and the pasted status URL', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ post_type: 'quote', template: 'Check this out', quote_status_url: 'https://x.social/@a/1' }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' })) // new posts start as a draft — turn it off to publish
    await userEvent.click(screen.getByRole('button', { name: 'Quote a post' }))
    await userEvent.type(screen.getByPlaceholderText(/your\.instance/), 'https://x.social/@a/1')
    await userEvent.type(screen.getByPlaceholderText(/Welcome to the server/), 'Check this out')
    await userEvent.click(screen.getByRole('button', { name: 'Add post' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentBody = JSON.parse(call![1]!.body as string)
      expect(sentBody.post_type).toBe('quote')
      expect(sentBody.template).toBe('Check this out')
      expect(sentBody.quote_status_url).toBe('https://x.social/@a/1')
    })
  })

  it('requires a status URL when adding a quote-type post', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' })) // new posts start as a draft — turn it off to require a URL
    await userEvent.click(screen.getByRole('button', { name: 'Quote a post' }))
    await userEvent.type(screen.getByPlaceholderText(/Welcome to the server/), 'Check this out')
    await userEvent.click(screen.getByRole('button', { name: 'Add post' }))
    expect(await screen.findByText('Status URL is required')).toBeInTheDocument()
  })

  it('renders a quote-type post with its message, target URL, and a quote badge', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ post_type: 'quote', template: 'Check this out', quote_status_url: 'https://x.social/@a/1' })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    expect(await screen.findByText('🔁 quote')).toBeInTheDocument()
    expect(screen.getByText('Check this out')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'https://x.social/@a/1' })).toBeInTheDocument()
  })

  it('still offers "Direct message" as a visibility option for a quote-type post', async () => {
    vi.stubGlobal('fetch', defaultFetch())
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)
    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Quote a post' }))
    expect(screen.getByRole('option', { name: 'Direct message' })).toBeInTheDocument()
  })
})

describe('OnboardingTab — images', () => {
  it('uploads the selected image right after creating the post', async () => {
    const fetchMock = defaultFetch({
      'POST /api/onboarding/posts': () => jsonResponse({ post: post({ id: 7 }) }),
      'POST /api/onboarding/posts/7/media': () => jsonResponse({ post: post({ id: 7, has_media: true }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText(/No onboarding posts yet/)

    await userEvent.click(screen.getByRole('button', { name: '+ Add onboarding post' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save as draft' })) // new posts start as a draft — turn it off to publish
    await userEvent.type(screen.getByPlaceholderText(/Welcome to the server/), 'Hi')
    const file = new File(['fake'], 'photo.png', { type: 'image/png' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await userEvent.upload(fileInput, file)
    await userEvent.click(screen.getByRole('button', { name: 'Add post' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts/7/media')
      expect(call).toBeTruthy()
      expect(call![1]?.body).toBeInstanceOf(FormData)
    })
  })

  it('shows a thumbnail for a post with an attached image', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ has_media: true, media_alt_text: 'A cat' })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByAltText('A cat')).toHaveAttribute('src', '/api/onboarding/posts/1/media')
  })

  it('shows the alt text as a caption under the thumbnail when one is set', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ has_media: true, media_alt_text: 'A cat' })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('A cat')).toBeInTheDocument()
    expect(screen.queryByText('⚠️ no alt')).not.toBeInTheDocument()
  })

  it('warns when an attached image has no alt text', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ has_media: true, media_alt_text: null })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.getByText('⚠️ no alt')).toBeInTheDocument()
  })

  it('shows no alt-text indicator at all for a post without an image', async () => {
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ has_media: false, media_alt_text: null })] }),
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')
    expect(screen.queryByText('⚠️ no alt')).not.toBeInTheDocument()
  })

  it('removing an existing image calls DELETE on the media endpoint', async () => {
    const del = vi.fn(() => jsonResponse({ ok: true }))
    vi.stubGlobal('fetch', defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ has_media: true, media_alt_text: 'A cat' })] }),
      'DELETE /api/onboarding/posts/1/media': del,
    }))
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByRole('button', { name: 'Remove image' }))
    await waitFor(() => expect(del).toHaveBeenCalled())
  })

  it('clearing the alt text of an existing image (without touching the image itself) sends an empty alt_text update', async () => {
    const fetchMock = defaultFetch({
      'GET /api/onboarding/posts': () => jsonResponse({ posts: [post({ has_media: true, media_alt_text: 'A cat' })] }),
      'PATCH /api/onboarding/posts/1': () => jsonResponse({ post: post({ has_media: true, media_alt_text: null }) }),
      'POST /api/onboarding/posts/1/media': () => jsonResponse({ post: post({ has_media: true, media_alt_text: null }) }),
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><OnboardingTab /></MemoryRouter>)
    await screen.findByText('Welcome, @{{username}}!')

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const altTextInput = screen.getByPlaceholderText(/Alt text/)
    await userEvent.clear(altTextInput)
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      const call = fetchMock.mock.calls.find((c) => c[0] === '/api/onboarding/posts/1/media' && c[1]?.method === 'POST')
      expect(call).toBeTruthy()
      const sentFormData = call![1]!.body as FormData
      expect(sentFormData.get('alt_text')).toBe('')
    })
  })
})

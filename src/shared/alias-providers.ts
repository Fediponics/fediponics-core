export interface AliasProviderGroup {
  name: string
  domains: string[]
}

// Personal email alias / forwarding services — distinct from public shared-inbox
// disposables. These generate private forwarding addresses tied to a real account
// (Apple ID, Firefox account, etc.). Used by the server to build the lookup set
// and by the UI to display the domain list.
export const ALIAS_PROVIDER_GROUPS: AliasProviderGroup[] = [
  {
    name: 'Firefox Relay',
    // mozmail.com covers *.mozmail.com premium subdomains via parent-domain matching
    domains: ['mozmail.com'],
  },
  {
    name: 'Apple Hide My Email',
    domains: ['privaterelay.appleid.com'],
  },
  {
    name: 'SimpleLogin (Proton)',
    domains: ['simplelogin.co', 'simplelogin.fr', 'simplelogin.io', 'slmail.me', 'smail.pro', '8alias.com', 'aleeas.com'],
  },
  {
    name: 'addy.io',
    domains: ['addy.io', 'anonaddy.com', 'anonaddy.me', 'anonaddy.co.uk'],
  },
  {
    name: 'DuckDuckGo Email Protection',
    domains: ['duck.com'],
  },
]

export const ALIAS_PROVIDER_DOMAINS: string[] = ALIAS_PROVIDER_GROUPS.flatMap((g) => g.domains)

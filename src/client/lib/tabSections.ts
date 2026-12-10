// The section of a tab (DashboardTabDef.sections) a URL segment names, or the
// first for a missing or unknown one.
export function resolveSection<S extends { id: string }>(sections: readonly S[], segment: string | undefined): S['id'] {
  return (sections.find(s => s.id === segment) ?? sections[0]).id
}

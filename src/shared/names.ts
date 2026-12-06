// Nomes curtos para exibir contas (o e-mail inteiro fica só na dica ao passar o mouse).

/** "fulano@empresa.com" → "fulano". */
export function shortEmail(email: string | null | undefined): string | null {
  if (!email) return null
  const at = email.indexOf('@')
  return at > 0 ? email.slice(0, at) : email
}

const PLANS: Record<string, string> = {
  team: 'Business',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Edu',
  plus: 'Plus',
  pro: 'Pro',
  prolite: 'Pro Lite',
  go: 'Go',
  free: 'Free',
  max: 'Max'
}

/** Nome do plano como aparece no site ("team" virou "Business"). */
export function planLabel(plan: string | null | undefined): string | null {
  if (!plan || plan === 'unknown') return null
  return PLANS[plan.toLowerCase()] ?? plan
}

/** Plano pessoal (fora de um espaço de trabalho da empresa). */
export function isPersonalPlan(plan: string | null | undefined): boolean {
  return !!plan && ['free', 'go', 'plus', 'pro', 'prolite', 'max'].includes(plan.toLowerCase())
}

// ------------------------------------------------------------------ Business ↔ pessoal

interface AccountLike {
  id: string
  email: string | null
  planType: string | null
  workspaceName: string | null
  standby: boolean
  pairFor?: string | null
}

/**
 * Contas que aparecem nas listas: um card por e-mail (o outro plano fica guardado)
 * e sem o login do outro plano em andamento (ele aparece dentro do card do e-mail).
 */
export function visibleAccounts<T extends AccountLike>(list: T[]): T[] {
  return list.filter((a) => !a.standby && !a.pairFor)
}

/** Login do outro plano deste e-mail em andamento, se houver. */
export function pendingPlanFor<T extends AccountLike>(list: T[], a: T): T | null {
  return (a.email && list.find((b) => b.pairFor === a.email)) || null
}

/** Planos guardados do mesmo e-mail desta conta. */
export function alternatesOf<T extends AccountLike>(list: T[], a: T): T[] {
  return a.email ? list.filter((b) => b.id !== a.id && b.standby && b.email === a.email) : []
}

/** Todos os planos do e-mail (Business primeiro), para o seletor de alternar. */
export function planOptions<T extends AccountLike>(list: T[], a: T): T[] {
  const all = [a, ...alternatesOf(list, a)]
  return all.sort((x, y) => Number(isPersonalPlan(x.planType)) - Number(isPersonalPlan(y.planType)))
}

/** Rótulo de um plano no seletor: "Business" ou "Pessoal · Plus". */
export function planOptionLabel(a: AccountLike): string {
  const plan = planLabel(a.planType) ?? '?'
  return isPersonalPlan(a.planType) ? `Pessoal · ${plan}` : a.workspaceName ? `${plan} · ${a.workspaceName}` : plan
}

/** Se o id é de um plano guardado, devolve o plano ativo do mesmo e-mail. */
export function activeIdFor<T extends AccountLike>(list: T[], id: string | null | undefined): string | null {
  if (!id) return null
  const a = list.find((x) => x.id === id)
  if (!a || !a.standby) return id
  return list.find((b) => !b.standby && b.email === a.email)?.id ?? id
}

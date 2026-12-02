export const GATE_CORRELATION_FIELDS = [
  'sessionId', 'turnId', 'agentId', 'objectUid', 'snapshotIdentity', 'reviewContentIdentity',
] as const

export type GateCorrelationField = (typeof GATE_CORRELATION_FIELDS)[number]
export type GateCorrelation = { field: GateCorrelationField; value: string }
export type GateCorrelationFields = Partial<Record<GateCorrelationField | 'parentSessionId', string>>

export function isGateCorrelationField(value: unknown): value is GateCorrelationField {
  return GATE_CORRELATION_FIELDS.some((field) => field === value)
}

export function matchesGateCorrelation(event: GateCorrelationFields, filter: GateCorrelation): boolean {
  return event[filter.field] === filter.value
    || (filter.field === 'sessionId' && event.parentSessionId === filter.value)
}
